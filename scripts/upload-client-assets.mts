// Brand assets into Drive; renders stay on disk; the database learns where everything is.
//
// Alessandro's split, 6 Sept: "I cannot take raw clips I get from my client and upload in my
// database. Makes no sense. I need Google Drive, right? Because I need to share it with editors...
// in my database, I know I have a client called Weltwoche, and his logo is saved somewhere in a
// Google Drive. So now my AI doesn't need to float around and guess. It knows exactly where it is."
//
// Adam's version of the same split, 7 Sept: "brand assets like B-rolls, logos, videos, all of that
// stuff goes into Drive" — and NOT renders, which stay on the external disk under his three-tier
// storage rule. Both get a `client_assets` row; only one gets bytes uploaded.
//
// ── DEDUPE BEFORE UPLOAD, ALWAYS ─────────────────────────────────────────────
//
// `_shared-assets/Music` is 3.5 GB split across `Music/` and `Music (unsorted)/`, and a great deal
// of it is the same track more than once. Uploading first and tidying later means paying for the
// duplication in bandwidth, in Drive quota, and in every future listing an editor scrolls. So the
// first pass hashes everything and reports what the duplication actually costs, and only one copy
// of each distinct file is ever sent.
//
//   npx tsx scripts/upload-client-assets.mts               dry run: the dedupe report + the plan
//   npx tsx scripts/upload-client-assets.mts --apply       upload and record
//   npx tsx scripts/upload-client-assets.mts --apply --pointers-only
//                                                          record rows, upload nothing
//   ...--only "Clientone"                                      one account at a time

import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { createHash } from "node:crypto";

const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { getDrive, driveConfigured } = await import("../lib/onboarding/google-drive");

const VAULT = process.env.VAULT_PATH || "/Users/you/notes-vault";
const CLIENTS = path.join(VAULT, "Business", "Clients");
const apply = process.argv.includes("--apply");
const pointersOnly = process.argv.includes("--pointers-only");
const only = (() => { const i = process.argv.indexOf("--only"); return i >= 0 ? process.argv[i + 1] : null; })();

type Category =
  | "logo" | "brand_kit" | "font" | "photo" | "video_raw" | "video_edited"
  | "broll" | "music" | "sfx" | "document" | "contract" | "render" | "other";

/**
 * Where a file goes, by the folder it currently lives in. Order matters — the first match wins, so
 * the specific rules sit above the general ones.
 *
 * `drive` is the subfolder inside the client's tree (a `drive_folders.name`). `null` means the file
 * is NOT uploaded: a pointer row is written with `local_path` instead. That is the renders tier.
 */
const RULES: { match: RegExp; category: Category; drive: string | null }[] = [
  { match: /(^|\/)out\//i,                     category: "render",       drive: null },
  { match: /Brand Kit\.png$/i,                 category: "brand_kit",    drive: "01 Brand" },
  { match: /(^|\/)Brand\//i,                   category: "logo",         drive: "01 Brand" },
  { match: /(^|\/)Fonts\//i,                   category: "font",         drive: "01 Brand" },
  { match: /(^|\/)Elements\//i,                category: "photo",        drive: "01 Brand" },
  { match: /(^|\/)Assets\//i,                  category: "photo",        drive: "01 Brand" },
  { match: /(^|\/)(Audios|Music)\//i,          category: "music",        drive: "02 Raw" },
  { match: /(^|\/)Reference\//i,               category: "video_raw",    drive: "02 Raw" },
  { match: /(^|\/)Reel Lookbook\//i,           category: "video_edited", drive: "03 Edited" },
];

/** Files that are never assets: OS noise, editor state, and the markdown that is now in Postgres. */
const IGNORE = /(^|\/)(\.DS_Store|\.localized|Icon\r?|\.tmp\.drive|node_modules|\.next|\.netlify)|\.md$|\.textClipping$/i;

/**
 * ⚠ STREAMED, not readFileSync.
 *
 * The first version read each file whole to hash it. Across 1,133 files and 9 GB — including
 * `out/` renders that run to hundreds of megabytes each — that was enough to get the whole run
 * killed by the OS for memory pressure on an 8 GB machine, mid-upload. Streaming holds 64 KB at a
 * time regardless of file size.
 */
function sha256File(f: string): string {
  const h = createHash("sha256");
  const fd = fs.openSync(f, "r");
  try {
    const buf = Buffer.allocUnsafe(1 << 16);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally { fs.closeSync(fd); }
  return h.digest("hex");
}
const human = (n: number) => n > 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${(n / 1e3).toFixed(0)} KB`;

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (IGNORE.test(f)) continue;
    if (e.isDirectory()) walk(f, out);
    else if (e.isFile()) out.push(f);
  }
  return out;
}

const MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".gif": "image/gif", ".svg": "image/svg+xml", ".mp4": "video/mp4", ".mov": "video/quicktime",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".aiff": "audio/aiff",
  ".ttf": "font/ttf", ".otf": "font/otf", ".pdf": "application/pdf", ".zip": "application/zip",
  ".html": "text/html", ".json": "application/json",
};

// ── gather ───────────────────────────────────────────────────────────────────

type Item = {
  file: string; rel: string; bytes: number; checksum: string;
  accountId: string | null; accountName: string; category: Category; driveSub: string | null;
};

const { data: acctRows } = await db.from("accounts").select("id, name, company, vault_folder");
type Acct = { id: string; name: string; company: string | null; vault_folder: string | null };
const accounts = (acctRows ?? []) as Acct[];
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");
const acctByFolder = new Map<string, Acct>();
for (const a of accounts) if (a.vault_folder) acctByFolder.set(a.vault_folder.replace(/\/+$/, ""), a);

const items: Item[] = [];

function classify(rel: string): { category: Category; drive: string | null } {
  for (const r of RULES) if (r.match.test(rel)) return { category: r.category, drive: r.drive };
  const ext = path.extname(rel).toLowerCase();
  if (/\.(mp4|mov)$/.test(ext)) return { category: "video_raw", drive: "02 Raw" };
  if (/\.(mp3|wav|m4a|aiff)$/.test(ext)) return { category: "music", drive: "02 Raw" };
  if (/\.(png|jpg|jpeg|webp|gif|svg)$/.test(ext)) return { category: "photo", drive: "01 Brand" };
  if (/\.(pdf|docx?)$/.test(ext)) return { category: "document", drive: "05 Docs" };
  return { category: "other", drive: "05 Docs" };
}

// Per-client material.
for (const folder of fs.existsSync(CLIENTS) ? fs.readdirSync(CLIENTS) : []) {
  if (folder === "_shared-assets" || folder.startsWith(".")) continue;
  const dir = path.join(CLIENTS, folder);
  if (!fs.statSync(dir).isDirectory()) continue;
  const account = acctByFolder.get(path.relative(VAULT, dir)) ??
    accounts.find((a) => norm(a.company ?? "") === norm(folder) || norm(a.name) === norm(folder));
  if (!account) { console.log(`⚠ no account for client folder "${folder}" — skipped entirely`); continue; }
  if (only && !norm(account.company ?? account.name).includes(norm(only))) continue;

  for (const f of walk(dir)) {
    const rel = path.relative(dir, f);
    const { category, drive } = classify(rel);
    const st = fs.statSync(f);
    items.push({
      file: f, rel, bytes: st.size, checksum: sha256File(f),
      accountId: account.id, accountName: account.company ?? account.name, category, driveSub: drive,
    });
  }
}

// The agency-wide library. account_id null (see migration 0038).
if (!only) {
  const shared = path.join(CLIENTS, "_shared-assets");
  for (const f of walk(shared)) {
    const rel = path.relative(shared, f);
    const st = fs.statSync(f);
    items.push({
      file: f, rel, bytes: st.size, checksum: sha256File(f),
      accountId: null, accountName: "(agency library)",
      category: /Sound Effects/i.test(rel) ? "sfx" : "music",
      driveSub: "MEDIA_LIBRARY",
    });
  }
}

// ── dedupe ───────────────────────────────────────────────────────────────────

const byHash = new Map<string, Item[]>();
for (const it of items) byHash.set(it.checksum, [...(byHash.get(it.checksum) ?? []), it]);
const unique = [...byHash.values()].map((g) => g[0]);
const dupBytes = items.reduce((n, i) => n + i.bytes, 0) - unique.reduce((n, i) => n + i.bytes, 0);
const dupCount = items.length - unique.length;

console.log(apply ? "Applying.\n" : "DRY RUN — nothing uploaded, nothing written. Re-run with --apply.\n");
console.log(`${items.length} file(s), ${human(items.reduce((n, i) => n + i.bytes, 0))} on disk.`);
console.log(`${dupCount} exact duplicate(s) — ${human(dupBytes)} that will never be uploaded.\n`);

const upload = unique.filter((i) => i.driveSub !== null);
const pointer = unique.filter((i) => i.driveSub === null);
const byCat = new Map<string, { n: number; bytes: number }>();
for (const i of unique) {
  const k = `${i.accountName} · ${i.category}${i.driveSub ? ` → ${i.driveSub}` : " (local only)"}`;
  const cur = byCat.get(k) ?? { n: 0, bytes: 0 };
  byCat.set(k, { n: cur.n + 1, bytes: cur.bytes + i.bytes });
}
for (const [k, v] of [...byCat].sort()) console.log(`  ${k.padEnd(56)} ${String(v.n).padStart(5)}  ${human(v.bytes).padStart(9)}`);
console.log(`\n→ upload ${upload.length} file(s), ${human(upload.reduce((n, i) => n + i.bytes, 0))}`);
console.log(`→ pointer-only ${pointer.length} file(s), ${human(pointer.reduce((n, i) => n + i.bytes, 0))} (stay on disk)`);

if (!apply) process.exit(0);
if (!driveConfigured()) { console.error("\nDrive is not configured — refusing to continue."); process.exit(1); }

// ── write ────────────────────────────────────────────────────────────────────

const { data: dfRows } = await db.from("drive_folders").select("account_id, name, folder_id");
const folderId = new Map<string, string>();
for (const r of (dfRows ?? []) as { account_id: string; name: string; folder_id: string }[]) {
  folderId.set(`${r.account_id}|${r.name}`, r.folder_id);
}

// The agency library lives outside any client tree.
let mediaLibraryId: string | null = null;
async function mediaLibrary(): Promise<string> {
  if (mediaLibraryId) return mediaLibraryId;
  const drive = getDrive();
  const q = `name = '04 - OPS & TEAM' and mimeType = 'application/vnd.google-apps.folder' and 'root' in parents and trashed = false`;
  const ops = (await drive.files.list({ q, fields: "files(id)" })).data.files?.[0]?.id;
  if (!ops) throw new Error("04 - OPS & TEAM not found — run drive-restructure.mts first");
  const ml = (await drive.files.list({
    q: `name = 'Media Library' and '${ops}' in parents and trashed = false`, fields: "files(id)",
  })).data.files?.[0]?.id;
  if (!ml) throw new Error("04 - OPS & TEAM/Media Library not found");
  mediaLibraryId = ml;
  return ml;
}

let uploaded = 0, recorded = 0, already = 0, failed = 0, bytes = 0;
const drive = getDrive();

for (const it of unique) {
  // Already recorded? The checksum indexes (0036 per-client, 0038 agency-wide) make this cheap and
  // make a re-run of a half-finished upload resume rather than duplicate.
  const q = db.from("client_assets").select("id").eq("checksum", it.checksum);
  const { data: existing } = await (it.accountId ? q.eq("account_id", it.accountId) : q.is("account_id", null)).maybeSingle();
  if (existing) { already++; continue; }

  let driveFileId: string | null = null;
  let driveUrl: string | null = null;

  if (it.driveSub && !pointersOnly) {
    try {
      const parent = it.driveSub === "MEDIA_LIBRARY"
        ? await mediaLibrary()
        : folderId.get(`${it.accountId}|${it.driveSub}`);
      if (!parent) throw new Error(`no drive_folders row for ${it.accountName} / ${it.driveSub}`);
      const mimeType = MIME[path.extname(it.file).toLowerCase()] ?? "application/octet-stream";
      const send = (body: NodeJS.ReadableStream) =>
        drive.files.create({
          requestBody: { name: path.basename(it.file), parents: [parent] },
          media: { mimeType, body },
          fields: "id",
        });

      let res;
      try {
        res = await send(fs.createReadStream(it.file));
      } catch (streamErr) {
        // ⚠ An fs read stream can die mid-upload with EPIPE — Clientone-Reel-Lookbook.zip (31 MB) failed
        // this way twice in a row while 33 MB .wav files beside it went through, so it is not a size
        // rule and not the file. Reading it into memory and sending a Readable.from() stream
        // succeeded first try. Buffering is only safe for files that fit comfortably in RAM on an
        // 8 GB machine, so bigger ones re-throw rather than risk taking the whole run down.
        // 64 MB, not 200: this machine has 8 GB and has already had one run killed for memory.
        if (it.bytes > 64_000_000) throw streamErr;
        res = await send(Readable.from(fs.readFileSync(it.file)));
      }
      driveFileId = res.data.id!;
      driveUrl = `https://drive.google.com/file/d/${driveFileId}/view`;
      uploaded++; bytes += it.bytes;
      if (uploaded % 25 === 0) console.log(`  … ${uploaded} uploaded (${human(bytes)})`);
    } catch (e) {
      console.log(`  ERR upload ${it.rel}: ${String(e instanceof Error ? e.message : e)}`);
      failed++;
      continue; // no pointer row for a file we failed to place — a row claiming a Drive id that
                // does not exist is worse than no row at all
    }
  }

  const { error } = await db.from("client_assets").insert({
    account_id: it.accountId, category: it.category, name: path.basename(it.file),
    drive_file_id: driveFileId, drive_url: driveUrl,
    // Renders and anything not uploaded keep a local pointer, which is the whole point of the row.
    local_path: driveFileId ? null : it.file,
    mime: MIME[path.extname(it.file).toLowerCase()] ?? null,
    bytes: it.bytes, checksum: it.checksum, source: "vault_import",
  });
  if (error) { console.log(`  ERR record ${it.rel}: ${error.message}`); failed++; } else recorded++;
}

console.log(`\nDone. ${uploaded} uploaded (${human(bytes)}), ${recorded} rows written, ${already} already recorded, ${failed} failed.`);
