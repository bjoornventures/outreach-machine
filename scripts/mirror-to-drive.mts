// Mirror a local folder tree into a client's Drive (29 Oct 2026, the reel-kit backup — Adam: "uploaded to Google Drive
// so that we could continue even if my hard drive would disappear"). Symlinks are followed, so a staging tree of links
// (scripts/resolve/retention/reel_kit.py stage) uploads the real files.
//
//   npx tsx scripts/mirror-to-drive.mts --account "Adam Bjöörn" --from ~/Library/Caches/bjoorn-reelkit/adam-bjoorn --to "01 Brand/Reel kit" --link "Reel kit"
//   … --dry      list what would go up        … --parallel 4   uploads at a time (default 4)
//
// `--to` is a path under the client's Drive root (levels recorded in drive_folders, plus the first level below it).
// Idempotent: a file already on Drive with the same name and size is skipped, a changed one is replaced in place
// (same Drive id, so links keep working). Nothing on Drive is deleted. `--link <label>` puts the folder on the
// account's Brand kit tab (brand_kits.outputs.links).
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { driveConfigured, ensureFolder, getDrive } = await import("../lib/onboarding/google-drive");
const { getBrandKit, upsertBrandKit } = await import("../lib/brand-kit");

const arg = (k: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined; };
const account = arg("--account"); const from = arg("--from"); const to = arg("--to"); const label = arg("--link");
const dry = process.argv.includes("--dry");
if (!account || !from || !to) { console.error('usage: --account <name|uuid> --from DIR --to "01 Brand/<name>" [--link <label>] [--dry]'); process.exit(2); }
if (!driveConfigured()) { console.error("Google Drive is not configured on this host"); process.exit(2); }
const root = path.resolve(from.replace(/^~(?=\/)/, process.env.HOME ?? "~"));
if (!fs.existsSync(root)) { console.error("no such folder:", root); process.exit(2); }

const isUuid = /^[0-9a-f-]{36}$/i.test(account);
const q = db.from("accounts").select("id, name, drive_folder_id");
const { data: acct } = isUuid ? await q.eq("id", account).maybeSingle() : await q.ilike("name", account).maybeSingle();
if (!acct?.drive_folder_id) { console.error("account not found or has no Drive folder:", account); process.exit(2); }
const drive = getDrive();

const MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".heic": "image/heic",
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".opus": "audio/ogg",
  ".pdf": "application/pdf", ".json": "application/json", ".txt": "text/plain", ".md": "text/markdown", ".html": "text/html",
  ".gz": "application/gzip", ".zip": "application/zip",
};
const mime = (f: string) => MIME[path.extname(f).toLowerCase()] ?? "application/octet-stream";

// the --to path, level by level, registered like deliver-to-drive does
const folders = new Map<string, string>();   // rel path under --to ("" = --to itself) → Drive folder id
async function register(name: string, id: string) {
  await db.from("drive_folders").upsert({ account_id: acct!.id, name, folder_id: id, folder_url: `https://drive.google.com/drive/folders/${id}` }, { onConflict: "account_id,name" });
}
{
  let parent = acct.drive_folder_id as string; const parts = to.split("/").map((s) => s.trim()).filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const name = parts.slice(0, i + 1).join("/");
    const { data: known } = await db.from("drive_folders").select("folder_id").eq("account_id", acct.id).eq("name", name).maybeSingle();
    if (known?.folder_id) { parent = known.folder_id; continue; }
    if (dry) { console.log(`  + folder ${name}`); parent = "dry"; continue; }
    parent = (await ensureFolder(parts[i], parent)).id;
    await register(name, parent);
  }
  folders.set("", parent);
}
async function folderFor(rel: string): Promise<string> {
  if (folders.has(rel)) return folders.get(rel)!;
  const parent = await folderFor(path.dirname(rel) === "." ? "" : path.dirname(rel));
  const id = dry ? "dry" : (await ensureFolder(path.basename(rel), parent)).id;
  if (!dry && !rel.includes("/")) await register(`${to}/${rel}`, id);   // first level below --to shows in drive_folders
  folders.set(rel, id);
  return id;
}
const listed = new Map<string, Map<string, { id: string; size: number }>>();
async function filesIn(folderId: string) {
  if (listed.has(folderId)) return listed.get(folderId)!;
  const out = new Map<string, { id: string; size: number }>();
  if (folderId !== "dry") {
    let pageToken: string | undefined;
    do {
      const { data } = await drive.files.list({ q: `'${folderId}' in parents and trashed=false and mimeType != 'application/vnd.google-apps.folder'`, fields: "nextPageToken, files(id, name, size)", pageSize: 1000, pageToken });
      for (const f of data.files ?? []) out.set(f.name!, { id: f.id!, size: Number(f.size ?? -1) });
      pageToken = data.nextPageToken ?? undefined;
    } while (pageToken);
  }
  listed.set(folderId, out);
  return out;
}

function walk(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const name of fs.readdirSync(dir).sort()) {
    if (name.startsWith(".") || name.startsWith("_")) continue;   // dotfiles, and "_previous version" / "_old" folders
    const full = path.join(dir, name); const r = rel ? `${rel}/${name}` : name;
    let st: fs.Stats;
    try { st = fs.statSync(full); } catch { console.log(`  ! ${r}: source missing (drive unplugged?)`); continue; }
    if (st.isDirectory()) out.push(...walk(full, r)); else out.push(r);
  }
  return out;
}

async function send(file: string, name: string, parent: string, existing?: string) {
  const size = fs.statSync(file).size;
  // small files whole (the USB drive drops now and then: a dead read fails this file, not the run); big ones stream
  const body = () => size < 300e6 ? Readable.from(fs.readFileSync(file)) : fs.createReadStream(file);
  for (let attempt = 1; ; attempt++) {
    try {
      if (existing) await drive.files.update({ fileId: existing, media: { mimeType: mime(name), body: body() }, fields: "id" });
      else await drive.files.create({ requestBody: { name, parents: [parent] }, media: { mimeType: mime(name), body: body() }, fields: "id" });
      return;
    } catch (e) {
      if (attempt >= 4) throw e;
      const wait = 5000 * 3 ** (attempt - 1);
      console.log(`    retry ${attempt} in ${wait / 1000}s: ${(e as Error).message}`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

const files = walk(root);
const dirOf = (rel: string) => (path.dirname(rel) === "." ? "" : path.dirname(rel));
// folders and listings first, one at a time (two workers creating the same folder would make two); then the uploads in
// parallel: from Bali each request costs seconds whatever its size, so small files go up --parallel at a time (default 4)
for (const d of [...new Set(files.map(dirOf))].sort()) await filesIn(await folderFor(d));
let up = 0, replaced = 0, same = 0, failed = 0, bytes = 0; const t0 = Date.now();
const queue = [...files];
async function worker() {
  for (let rel = queue.shift(); rel !== undefined; rel = queue.shift()) {
    const full = path.join(root, rel); const name = path.basename(rel);
    try {
      const size = fs.statSync(full).size;
      const parent = await folderFor(dirOf(rel));
      const have = (await filesIn(parent)).get(name);
      if (have && have.size === size) { same++; continue; }
      if (dry) { console.log(`  ${have ? "~" : "+"} ${rel}  ${(size / 1e6).toFixed(1)} MB`); continue; }
      const t = Date.now();
      await send(full, name, parent, have?.id);
      have ? replaced++ : up++; bytes += size;
      const s = (Date.now() - t) / 1000;
      console.log(`  ${have ? "~" : "↑"} ${rel}  ${(size / 1e6).toFixed(1)} MB  ${s.toFixed(0)} s  ${(size / 1e6 / Math.max(s, 0.1)).toFixed(2)} MB/s`);
    } catch (e) { failed++; console.log(`  ✗ ${rel}: ${(e as Error).message}`); }
  }
}
await Promise.all(Array.from({ length: Math.max(1, Number(arg("--parallel") ?? 4)) }, worker));
const top = folders.get("")!;
const url = `https://drive.google.com/drive/folders/${top}`;
console.log(`${acct.name} / ${to}: ${up} uploaded, ${replaced} replaced, ${same} already there, ${failed} failed — ${(bytes / 1e6).toFixed(0)} MB in ${((Date.now() - t0) / 60000).toFixed(1)} min\n${url}`);
if (label && !dry && top !== "dry") {
  const kit = await getBrandKit(acct.id);
  const outputs = { ...(kit?.outputs ?? {}) } as Record<string, unknown>;
  outputs.links = { ...((outputs.links ?? {}) as Record<string, string>), [label]: url };
  await upsertBrandKit(acct.id, { outputs });
  console.log(`brand kit link "${label}" set`);
}
process.exit(failed ? 1 : 0);
