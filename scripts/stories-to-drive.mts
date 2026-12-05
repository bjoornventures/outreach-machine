// Put a story gift (the folder of stories made for a warm person's event) into THEIR Drive folder and link it on
// their card. 25 Nov 2026, Adam: "move the client story folders from the Desktop into each client's Drive folder and
// link them on the dashboard". The gifts had been made on his Desktop (Anders, Hugo, Rhys, Mattias, Robin, Tage).
//
//   npx tsx scripts/stories-to-drive.mts --contact "<name or contact id>" <local folder> [--trash]
//
// It lands in 03 - CLIENT SUCCESS/00 - CLIENTS/<LEADS|ACTIVE>/<name>/Stories/<folder name>, inner structure kept
// (the posting-day folders, "Bifoga i mejlet", READ ME, Förhandsvisning). Safe to re-run: a file already there with the
// same name and size is not uploaded again, so nothing is doubled. Every file is then checked (count, names, bytes)
// against Drive; only when all of them match does --trash move the LOCAL folder to the macOS Trash (never rm).
// Without --trash the local copy stays: keep it until the gift has been sent if it is attached from the Mac.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { getDrive, ensureFolder, uploadFileToDrive } = await import("../lib/onboarding/google-drive");
const { ensureStoriesFolder } = await import("../lib/person-drive");

const args = process.argv.slice(2);
const opt = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const who = opt("contact");
const trash = args.includes("--trash");
const local = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--contact")[0];
if (!who || !local) { console.error('usage: stories-to-drive.mts --contact "<name or id>" <local folder> [--trash]'); process.exit(1); }
const src = path.resolve(local.replace(/^~(?=\/)/, process.env.HOME ?? "~"));
if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) { console.error(`not a folder: ${src}`); process.exit(1); }

// ── the person
const isId = /^[0-9a-f-]{36}$/i.test(who);
const { data: rows, error } = isId
  ? await db.from("contacts").select("id,full_name").eq("id", who)
  : await db.from("contacts").select("id,full_name").ilike("full_name", who);
if (error) throw new Error(error.message);
if (rows?.length !== 1) { console.error(`"${who}" matches ${rows?.length ?? 0} contacts${rows?.length ? `: ${rows.map((r) => `${r.full_name} (${r.id})`).join(", ")}. Pass the id.` : ""}`); process.exit(1); }
const contact = rows[0] as { id: string; full_name: string };

const drive = getDrive();
const FOLDER = "application/vnd.google-apps.folder";
const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".txt": "text/plain", ".pdf": "application/pdf", ".mp4": "video/mp4", ".mov": "video/quicktime", ".html": "text/html", ".json": "application/json", ".md": "text/markdown" };
const skip = (n: string) => n === ".DS_Store" || n.startsWith("._") || n === "Icon\r";

type DFile = { id: string; name: string; size: number; isFolder: boolean };
async function children(folderId: string): Promise<DFile[]> {
  const out: DFile[] = [];
  let pageToken: string | undefined;
  do {
    const r = await drive.files.list({ q: `'${folderId}' in parents and trashed = false`, fields: "nextPageToken, files(id,name,size,mimeType)", pageSize: 200, pageToken });
    for (const f of r.data.files ?? []) out.push({ id: f.id!, name: f.name!, size: Number(f.size ?? 0), isFolder: f.mimeType === FOLDER });
    pageToken = r.data.nextPageToken ?? undefined;
  } while (pageToken);
  return out;
}

let uploaded = 0, kept = 0;
async function push(dir: string, folderId: string): Promise<void> {
  const there = await children(folderId);
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skip(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { await push(p, (await ensureFolder(e.name, folderId)).id); continue; }
    if (!e.isFile()) continue;
    const size = fs.statSync(p).size;
    if (there.some((f) => !f.isFolder && f.name === e.name && f.size === size)) { kept++; continue; }
    await uploadFileToDrive(fs.readFileSync(p), e.name, MIME[path.extname(e.name).toLowerCase()] ?? "application/octet-stream", folderId);
    uploaded++;
  }
}

/** every file under a local folder / a Drive folder, as "relative/path" → bytes */
function localFiles(dir: string, rel = ""): Map<string, number> {
  const m = new Map<string, number>();
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skip(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) for (const [k, v] of localFiles(p, `${rel}${e.name}/`)) m.set(k, v);
    else if (e.isFile()) m.set(`${rel}${e.name}`, fs.statSync(p).size);
  }
  return m;
}
async function driveFiles(folderId: string, rel = ""): Promise<Map<string, number>> {
  const m = new Map<string, number>();
  for (const f of await children(folderId)) {
    if (f.isFolder) for (const [k, v] of await driveFiles(f.id, `${rel}${f.name}/`)) m.set(k, v);
    else m.set(`${rel}${f.name}`, f.size);
  }
  return m;
}

const stories = await ensureStoriesFolder(contact.id);
const gift = await ensureFolder(path.basename(src), stories.id);
await push(src, gift.id);

const want = localFiles(src);
const got = await driveFiles(gift.id);
const missing = [...want].filter(([k, v]) => got.get(k) !== v).map(([k]) => k);
const bytes = [...want.values()].reduce((a, b) => a + b, 0);
const ok = missing.length === 0;

let trashed = false;
if (trash && ok) {
  // Finder's delete = the Trash, recoverable; never rm
  const r = spawnSync("osascript", ["-e", `tell application "Finder" to delete (POSIX file ${JSON.stringify(src)} as alias)`], { encoding: "utf8" });
  trashed = r.status === 0 && !fs.existsSync(src);
  if (!trashed) console.error(`could not move to the Trash: ${(r.stderr || r.stdout).trim()}`);
}

console.log(JSON.stringify({
  person: contact.full_name, contact_id: contact.id,
  person_folder: stories.personFolderUrl, stories_folder: stories.url, gift_folder: `https://drive.google.com/drive/folders/${gift.id}`,
  files: want.size, bytes, in_drive: [...want.keys()].filter((k) => got.get(k) === want.get(k)).length,
  uploaded, already_there: kept, verified: ok, missing, trashed,
}, null, 2));
if (!ok) process.exit(2);
