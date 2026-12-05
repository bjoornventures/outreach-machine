// Put a finished render (a carousel folder, a set of stories, thumbnails) into the client's Drive.
//
//   npx tsx scripts/deliver-to-drive.mts --account "Adam Bjöörn" --from "/…/PROFILE/Carousel uncut-story" --to "03 Edited/Carousel - The Uncut Story"
//   npx tsx scripts/deliver-to-drive.mts --account <uuid> --from DIR --to "03 Edited/<name>" --replace     (clear the folder first)
//
// `--to` is a path under the client's Drive root, created level by level (recorded in drive_folders).
// Every PNG/JPG/MP4/PDF in --from is uploaded; a file that already exists by name is skipped unless --replace.
import fs from "node:fs";
import path from "node:path";

const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { driveConfigured, ensureFolder, uploadFileToDrive, listDriveFolder, getDrive } = await import("../lib/onboarding/google-drive");

const arg = (k: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined; };
const account = arg("--account"); const from = arg("--from"); const to = arg("--to"); const replace = process.argv.includes("--replace");
if (!account || !from || !to) { console.error('usage: --account <name|uuid> --from DIR --to "03 Edited/<name>" [--replace]'); process.exit(2); }
if (!driveConfigured()) { console.error("Google Drive is not configured on this host"); process.exit(2); }

const isUuid = /^[0-9a-f-]{36}$/i.test(account);
const q = db.from("accounts").select("id, name, drive_folder_id");
const { data: acct } = isUuid ? await q.eq("id", account).maybeSingle() : await q.ilike("name", account).maybeSingle();
if (!acct?.drive_folder_id) { console.error("account not found or has no Drive folder:", account); process.exit(2); }

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".mp4": "video/mp4", ".mov": "video/quicktime", ".pdf": "application/pdf" };
const files = fs.readdirSync(from).filter((f) => !f.startsWith("_") && !f.startsWith(".") && MIME[path.extname(f).toLowerCase()]).sort();
if (!files.length) { console.error("nothing to upload in", from); process.exit(2); }

// walk/create the target path under the client root
let parent = acct.drive_folder_id as string; const parts = to.split("/").map((s) => s.trim()).filter(Boolean);
for (let i = 0; i < parts.length; i++) {
  const name = parts.slice(0, i + 1).join("/");
  const { data: known } = await db.from("drive_folders").select("folder_id").eq("account_id", acct.id).eq("name", name).maybeSingle();
  if (known?.folder_id) { parent = known.folder_id; continue; }
  parent = (await ensureFolder(parts[i], parent)).id;
  await db.from("drive_folders").upsert({ account_id: acct.id, name, folder_id: parent, folder_url: `https://drive.google.com/drive/folders/${parent}` }, { onConflict: "account_id,name" });
}
const target = parent;
const existing = new Map((await listDriveFolder(target)).entries.filter((e) => !e.isFolder).map((e) => [e.name, e.id]));
if (replace && existing.size) {
  const drive = getDrive();
  for (const [name, id] of existing) { await drive.files.delete({ fileId: id }); console.log(`  − ${name}`); }
  existing.clear();
}
let up = 0, skipped = 0;
for (const f of files) {
  if (existing.has(f)) { skipped++; continue; }
  const r = await uploadFileToDrive(fs.readFileSync(path.join(from, f)), f, MIME[path.extname(f).toLowerCase()], target);
  up++; console.log(`  ↑ ${f}  ${r.webViewLink}`);
}
console.log(`delivered ${up} file(s) to ${acct.name} / ${to}${skipped ? ` (${skipped} already there)` : ""}\nhttps://drive.google.com/drive/folders/${target}`);
