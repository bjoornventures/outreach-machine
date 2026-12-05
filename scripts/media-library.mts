// Sync a client's media brain (B-roll library + brand-kit graphics) to their Google Drive and the client_media table.
//
//   npx tsx scripts/media-library.mts --account "Adam Bjöörn" --broll                    upload new B-roll clips + mirror
//   npx tsx scripts/media-library.mts --account … --brand ~/Desktop/handle-03ea7/PROFILE  brand-kit renders
//   npx tsx scripts/media-library.mts --account … --raw [--upload-raw 50]             raw clips (+ upload n of them)
//   npx tsx scripts/media-library.mts --account "Clientb Lowe" --broll --root ~/Documents/Claude/projects/brand-kits/clientb-asim/broll
//        a client's library (scripts/broll/client_library.py: links to their hand-filed folder) instead of Adam's
//   … --prune  after a clean --broll sync: Drive B-roll files outside the library -> trash   … --no-upload  rows only (no Drive)   … --posters-only  B-roll thumbnails to Drive, clips wait (review first)   … --limit 20  upload at most 20 clips this run
//
// The B-roll library is built by scripts/broll/ (inventory → sample → match → select → tag → build). Photos have their
// own sync (scripts/photo-library.mts); the hub's Media tab shows all of it together. Logic: lib/media-library.ts.
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { syncBroll, syncBrandGraphics, syncRaw, pruneBrollDrive } = await import("../lib/media-library");

const arg = (k: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined; };
const account = arg("--account"); const brand = arg("--brand"); const limit = arg("--limit");
const root = arg("--root")?.replace(/^~(?=\/)/, process.env.HOME ?? "~");
const noUpload = process.argv.includes("--no-upload"); const broll = process.argv.includes("--broll");
const raw = process.argv.includes("--raw"); const rawUpload = arg("--upload-raw");
if (!account || (!broll && !brand && !raw)) { console.error("usage: --account <name|uuid> [--broll] [--brand <dir>] [--raw [--upload-raw n]] [--no-upload] [--posters-only] [--prune] [--limit n] [--root <library dir>]"); process.exit(2); }

const isUuid = /^[0-9a-f-]{36}$/i.test(account);
const q = db.from("accounts").select("id, name");
const { data: acct } = isUuid ? await q.eq("id", account).maybeSingle() : await q.ilike("name", account).maybeSingle();
if (!acct) { console.error("account not found:", account); process.exit(2); }
const log = (l: string) => console.log("  " + l);

if (broll) {
  const r = await syncBroll(acct.id, { upload: !noUpload, postersOnly: process.argv.includes("--posters-only"), limit: limit ? +limit : undefined, root, log });
  for (const e of r.errors) console.error("  ✗", e);
  console.log(`B-roll — uploaded ${r.uploaded}, mirrored ${r.mirrored}, failed ${r.failed}`);
  if (process.argv.includes("--prune") && !r.failed) {   // only after a clean sync: the keep-list must hold every library clip
    const p = await pruneBrollDrive(acct.id, { root, log });
    console.log(`B-roll Drive — trashed ${p.trashed} files and ${p.folders} empty folders`);
  }
}
if (brand) {
  const r = await syncBrandGraphics(acct.id, brand.replace(/^~/, process.env.HOME ?? ""), { upload: !noUpload, log });
  for (const e of r.errors) console.error("  ✗", e);
  console.log(`Brand — uploaded ${r.uploaded}, mirrored ${r.mirrored}, failed ${r.failed}`);
}
if (raw) {
  const r = await syncRaw(acct.id, `${process.env.HOME}/Library/Caches/bjoorn-broll`, { uploadLimit: rawUpload ? +rawUpload : 0, log });
  for (const e of r.errors.slice(0, 20)) console.error("  ✗", e);
  console.log(`Raw — uploaded ${r.uploaded}, mirrored ${r.mirrored}, failed ${r.failed}`);
}
