// Sync a brand folder's photo library to the client's Google Drive and the client_photos table.
//
//   npx tsx scripts/photo-library.mts --account "Adam Bjöörn" --slug adam-bjoorn            upload new originals + mirror tags
//   npx tsx scripts/photo-library.mts --account <uuid> --slug <slug> --no-upload           tags only (rows without Drive ids)
//   npx tsx scripts/photo-library.mts --account … --slug … --dry                           print what would happen
//
// The library itself is built by scripts/brand-kit/engine/library.py (ingest → tag → pick → render); the worker's
// brand-kit intake job runs the same sync by itself. The logic lives in lib/photo-library.ts.
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { syncPhotoLibrary, readLibrary, writeClientLink } = await import("../lib/photo-library");

const arg = (k: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined; };
const account = arg("--account"); const slug = arg("--slug");
const dry = process.argv.includes("--dry"); const noUpload = process.argv.includes("--no-upload");
if (!account || !slug) { console.error("usage: --account <name|uuid> --slug <brand-folder-slug> [--dry] [--no-upload]"); process.exit(2); }

const isUuid = /^[0-9a-f-]{36}$/i.test(account);
const q = db.from("accounts").select("id, name, drive_folder_id");
const { data: acct, error: aErr } = isUuid ? await q.eq("id", account).maybeSingle() : await q.ilike("name", account).maybeSingle();
if (aErr || !acct) { console.error("account not found:", account, aErr?.message ?? ""); process.exit(2); }

const entries = readLibrary(slug);
if (!entries.length) { console.error(`no library for ${slug} — run library.py ingest first`); process.exit(2); }
console.log(`account ${acct.name} (${acct.id}) · ${entries.length} photos in ${slug}/library · ${dry ? "DRY RUN" : noUpload ? "no upload" : "upload + mirror"}`);
if (dry) {
  for (const e of entries) console.log(`  · ${e.id} ${(e.tags?.chapter as string) ?? "-"} q${(e.tags?.quality as number) ?? "-"} ${e.drive ? "drive ✓" : "drive –"}`);
  process.exit(0);
}
writeClientLink(slug, { id: acct.id, name: acct.name });
const r = await syncPhotoLibrary(acct.id, slug, { upload: !noUpload, log: (l) => console.log("  " + l) });
for (const e of r.errors) console.error("  ✗", e);
console.log(`done — uploaded ${r.uploaded}, mirrored ${r.mirrored} rows, failed ${r.failed}${r.folderUrl ? `\n${r.folderUrl}` : ""}`);
