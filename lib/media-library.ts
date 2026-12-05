// The client's media brain (Adam, 27 Oct 2026, after Alessandro's "Medien" page: "my brand kit, B-roll, vertical,
// horizontal, just everything, with tags"). Videos, graphics and audio live in client_media; photos stay in
// client_photos and the Media tab merges both.
//
// Two feeds for now:
//   B-roll  — FOOTAGE/LIBRARY/B-ROLL/library.json (built by scripts/broll/build.py) → Drive "02 Raw/B-roll/<same tree>"
//             + a poster jpg next to each clip on Drive, so thumbnails show without waiting for Drive's video processing.
//   Brand   — the rendered brand-kit folders (Desktop/handle-03ea7/PROFILE/<set>/…) → Drive "01 Brand/Graphics/<set>".
// Used by scripts/media-library.mts. Writes Drive ids back into library.json as it goes, so a stop keeps what landed.
import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { Readable } from "node:stream";
import { db } from "@/lib/db";
import { driveConfigured, ensureFolder, getDrive } from "@/lib/onboarding/google-drive";

export const BROLL_ROOT = "/Volumes/ADAM BJOORN/FOOTAGE/LIBRARY/B-ROLL";
export const BROLL_DRIVE = "02 Raw/B-roll";
export const BRAND_DRIVE = "01 Brand/Graphics";

export interface BrollEntry {
  id: string; path: string; orientation: "horizontal" | "vertical"; place: string; category: string;
  duration: number; w: number; h: number; description: string; tags: string[]; quality: number | null;
  used_in: string | null; source: string | null; in: number | null; out: number | null; shoot?: string;
  meta: Record<string, unknown>; added_by: string;
  drive?: { file_id: string; url: string; poster_id: string | null } | null;
  culled?: boolean;   // scripts/broll/cull.py: a look-alike of a better take, file moved to B-ROLL/_culled
  status?: "approved" | "review" | "rejected";   // scripts/broll/beats.py: only "approved" is the library
  beat?: string;      // story beat folder ("5 Training") — the library's category since 27 Oct 2026
}

export interface MediaSyncResult { uploaded: number; mirrored: number; failed: number; errors: string[] }

const MIME: Record<string, string> = { ".mp4": "video/mp4", ".mov": "video/quicktime", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".wav": "audio/wav", ".mp3": "audio/mpeg" };

async function upload(file: string, name: string, parent: string): Promise<{ id: string; url: string }> {
  // the USB drive drops now and then (27 Oct 2026): read clips whole first, so a dead read fails this one file in the
  // caller's try instead of killing the run as an unhandled stream error; only big raw files still stream
  let body: Readable;
  if (fs.statSync(file).size < 300e6) body = Readable.from(await fs.promises.readFile(file));
  else body = fs.createReadStream(file).on("error", () => {});
  const res = await getDrive().files.create({
    requestBody: { name, parents: [parent] },
    media: { mimeType: MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream", body },
    fields: "id, webViewLink",
  });
  return { id: res.data.id!, url: res.data.webViewLink ?? `https://drive.google.com/file/d/${res.data.id}` };
}

/** The Drive folder for a client sub-path ("02 Raw/B-roll/Horizontal/Bali/travel"), created on demand, cached per run. */
async function folderFor(accountId: string, sub: string, cache: Map<string, string>): Promise<string> {
  if (cache.has(sub)) return cache.get(sub)!;
  const parts = sub.split("/");
  const parentSub = parts.slice(0, -1).join("/");
  let parent: string;
  if (parentSub) parent = await folderFor(accountId, parentSub, cache);
  else {
    const { data: a } = await db.from("accounts").select("drive_folder_id").eq("id", accountId).single();
    const root = (a as { drive_folder_id: string | null } | null)?.drive_folder_id;
    if (!root) throw new Error("account has no Drive folder");
    parent = root;
  }
  const { data: known } = await db.from("drive_folders").select("folder_id").eq("account_id", accountId).eq("name", sub).maybeSingle();
  const id = (known as { folder_id: string } | null)?.folder_id ?? (await ensureFolder(parts[parts.length - 1], parent)).id;
  if (!known && parts.length <= 3) {   // register the library roots, not every leaf
    await db.from("drive_folders").upsert({ account_id: accountId, name: sub, folder_id: id, folder_url: `https://drive.google.com/drive/folders/${id}` }, { onConflict: "account_id,name" });
  }
  cache.set(sub, id);
  return id;
}

export function readBroll(root = BROLL_ROOT): BrollEntry[] {
  const p = path.join(root, "library.json");
  return fs.existsSync(p) ? (JSON.parse(fs.readFileSync(p, "utf8")) as BrollEntry[]) : [];
}

/** Upload new B-roll clips (+ posters) to Drive and mirror every library entry into client_media. */
export async function syncBroll(accountId: string, opts: { upload?: boolean; postersOnly?: boolean; root?: string; limit?: number; log?: (l: string) => void } = {}): Promise<MediaSyncResult> {
  const root = opts.root ?? BROLL_ROOT; const log = opts.log ?? (() => {});
  const upload_ = (opts.upload ?? true) && driveConfigured();
  const entries = readBroll(root); const manifest = path.join(root, "library.json");
  const res: MediaSyncResult = { uploaded: 0, mirrored: 0, failed: 0, errors: [] };
  const cache = new Map<string, string>();
  let budget = opts.limit ?? Infinity;
  for (const e of entries) {
    if (!fs.existsSync(root)) throw new Error(`drive disconnected after ${res.uploaded} uploads — plug it back in and re-run (finished clips are kept)`);
    if (!e.status && e.id.startsWith("LIB-")) continue;   // his own (vertical) clips wait for the vertical round
    if (e.culled || (e.status && e.status !== "approved")) {   // off Drive (to the trash, so it can come back) and out of the media brain
      if (e.drive && driveConfigured()) {
        try {
          for (const fid of [e.drive.file_id, e.drive.poster_id].filter(Boolean) as string[]) await getDrive().files.update({ fileId: fid, requestBody: { trashed: true } });
          const fresh = readBroll(root); const i = fresh.findIndex((x) => x.id === e.id);
          if (i >= 0) { fresh[i].drive = null; fs.writeFileSync(manifest, JSON.stringify(fresh, null, 1)); }
          log(`🗑 ${e.path}`);
        } catch (err) { res.failed++; res.errors.push(`${e.id} trash: ${(err as Error).message}`); }
      }
      await db.from("client_media").delete().eq("account_id", accountId).eq("media_id", e.id);
      continue;
    }
    const file = path.join(root, e.path);
    if (upload_ && e.drive?.file_id) {   // uploaded before the beat layout: move it into the folder its clip lives in now
      try {
        const want = await folderFor(accountId, `${BROLL_DRIVE}/${path.dirname(e.path).replace(/ : /g, " - ")}`, cache);
        const { data: f } = await getDrive().files.get({ fileId: e.drive.file_id, fields: "parents, trashed" });
        if (f.trashed) e.drive = { ...e.drive, file_id: "", url: "" };
        else if (!(f.parents ?? []).includes(want)) {
          await getDrive().files.update({ fileId: e.drive.file_id, addParents: want, removeParents: (f.parents ?? []).join(","), requestBody: {} });
          log(`→ ${e.path}`);
        }
      } catch { e.drive = { ...e.drive, file_id: "", url: "" }; }   // gone on Drive: upload it again below
    }
    const wantFile = !opts.postersOnly && !e.drive?.file_id;
    const posterFile = path.join(root, ".thumbs", `${e.id}.jpg`);
    const wantPoster = !e.drive?.poster_id && fs.existsSync(posterFile);
    if (upload_ && (wantFile || wantPoster) && budget > 0 && fs.existsSync(file)) {
      try {
        const up = wantFile ? await upload(file, path.basename(e.path), await folderFor(accountId, `${BROLL_DRIVE}/${path.dirname(e.path).replace(/ : /g, " - ")}`, cache)) : null;
        const poster = wantPoster ? await upload(posterFile, `${path.parse(e.path).name}.poster.jpg`, await folderFor(accountId, `${BROLL_DRIVE}/_posters`, cache)) : null;
        e.drive = { file_id: up?.id ?? e.drive?.file_id ?? "", url: up?.url ?? e.drive?.url ?? "", poster_id: poster?.id ?? e.drive?.poster_id ?? null };
        if (up) { res.uploaded++; budget--; }
        // re-read before writing: build.py may have added clips since this run started
        const fresh = readBroll(root); const i = fresh.findIndex((x) => x.id === e.id);
        if (i >= 0) { fresh[i].drive = e.drive; fs.writeFileSync(manifest, JSON.stringify(fresh, null, 1)); }
        log(`${up ? "↑" : "▫"} ${e.path}`);
      } catch (err) { res.failed++; res.errors.push(`${e.id} upload: ${(err as Error).message}`); }
    }
    const row = {
      account_id: accountId, media_id: e.id, kind: "video", source: "broll", file_name: path.basename(e.path),
      library_path: `B-ROLL/${e.path}`, orientation: e.orientation === "vertical" ? "portrait" : "landscape",
      place: e.place || null, category: e.beat || e.category || null, shoot: e.shoot ?? e.used_in ?? null, taken_at: null,
      duration: e.duration, width: e.w, height: e.h, size_bytes: fs.existsSync(file) ? fs.statSync(file).size : null,
      description: e.description || null, tags: e.tags ?? [], quality: e.quality, used_in: e.used_in,
      source_path: e.source, source_in: e.in, source_out: e.out, meta: { ...e.meta, added_by: e.added_by },
      drive_file_id: e.drive?.file_id || null, drive_url: e.drive?.url || null, poster_drive_id: e.drive?.poster_id ?? null,
      updated_at: new Date().toISOString(),
    };
    const { error } = await db.from("client_media").upsert(row, { onConflict: "account_id,media_id" });
    if (error) { res.failed++; res.errors.push(`${e.id} db: ${error.message}`); } else res.mirrored++;
  }
  return res;
}

/** After syncBroll: everything under Drive "02 Raw/B-roll" that is not a clip or poster of the approved library goes
 *  to the Drive trash (recoverable for 30 days), then every folder left empty. Leftovers of the 27 Oct 2026 mass upload. */
export async function pruneBrollDrive(accountId: string, opts: { root?: string; log?: (l: string) => void } = {}): Promise<{ trashed: number; folders: number }> {
  const log = opts.log ?? (() => {});
  const keep = new Set<string>();
  for (const e of readBroll(opts.root ?? BROLL_ROOT)) {
    if (e.status === "approved" || (!e.status && e.id.startsWith("LIB-"))) for (const id of [e.drive?.file_id, e.drive?.poster_id]) if (id) keep.add(id);
  }
  const drive = getDrive();
  const top = await folderFor(accountId, BROLL_DRIVE, new Map());
  const out = { trashed: 0, folders: 0 };
  async function children(id: string) {
    const all: { id: string; name: string; mimeType: string }[] = [];
    let pageToken: string | undefined;
    do {
      const { data } = await drive.files.list({ q: `'${id}' in parents and trashed=false`, fields: "nextPageToken, files(id, name, mimeType)", pageSize: 1000, pageToken });
      all.push(...((data.files ?? []) as { id: string; name: string; mimeType: string }[])); pageToken = data.nextPageToken ?? undefined;
    } while (pageToken);
    return all;
  }
  async function walk(id: string, rel: string): Promise<boolean> {   // true = folder still holds something
    let left = 0;
    for (const f of await children(id)) {
      if (f.mimeType === "application/vnd.google-apps.folder") {
        if (await walk(f.id, `${rel}/${f.name}`)) left++;
        else { await drive.files.update({ fileId: f.id, requestBody: { trashed: true } }); out.folders++; log(`🗑 ${rel}/${f.name}/`); }
      } else if (keep.has(f.id)) left++;
      else { await drive.files.update({ fileId: f.id, requestBody: { trashed: true } }); out.trashed++; log(`🗑 ${rel}/${f.name}`); }
    }
    return left > 0;
  }
  await walk(top, BROLL_DRIVE);
  return out;
}

/** Brand-kit renders (one folder per set: "Carousel v3", "Thumbnails v3", …) → Drive 01 Brand/Graphics/<set> + client_media. */
export async function syncBrandGraphics(accountId: string, dir: string, opts: { upload?: boolean; log?: (l: string) => void } = {}): Promise<MediaSyncResult> {
  const log = opts.log ?? (() => {}); const upload_ = (opts.upload ?? true) && driveConfigured();
  const res: MediaSyncResult = { uploaded: 0, mirrored: 0, failed: 0, errors: [] };
  const cache = new Map<string, string>();
  const { data: have } = await db.from("client_media").select("media_id, drive_file_id").eq("account_id", accountId).eq("source", "brand");
  const onDrive = new Map(((have ?? []) as { media_id: string; drive_file_id: string | null }[]).map((r) => [r.media_id, r.drive_file_id]));
  for (const set of fs.readdirSync(dir).filter((d) => fs.statSync(path.join(dir, d)).isDirectory()).sort()) {
    for (const f of fs.readdirSync(path.join(dir, set)).filter((x) => /\.(png|jpe?g|mp4|mov)$/i.test(x) && !x.startsWith("_") && !x.startsWith(".")).sort()) {
      const file = path.join(dir, set, f); const id = `BRAND-${set}-${f}`.replace(/[^\w.\-]+/g, "_");
      const m = f.match(/(\d{3,4})x(\d{3,4})/); const w = m ? +m[1] : null; const h = m ? +m[2] : null;
      const video = /\.(mp4|mov)$/i.test(f);
      let drive: { id: string; url: string } | null = onDrive.get(id) ? { id: onDrive.get(id)!, url: `https://drive.google.com/file/d/${onDrive.get(id)}/view` } : null;
      if (!drive && upload_) {
        try { drive = await upload(file, f, await folderFor(accountId, `${BRAND_DRIVE}/${set}`, cache)); res.uploaded++; log(`↑ ${set}/${f}`); }
        catch (err) { res.failed++; res.errors.push(`${id} upload: ${(err as Error).message}`); }
      }
      const kindTag = set.replace(/\s*v\d+$/i, "").toLowerCase();
      const row = {
        account_id: accountId, media_id: id, kind: video ? "video" : "graphic", source: "brand", file_name: f,
        library_path: file, orientation: w && h ? (w > h ? "landscape" : w < h ? "portrait" : "square") : null,
        place: null, category: set, shoot: null, taken_at: fs.statSync(file).mtime.toISOString(), duration: null, width: w, height: h,
        size_bytes: fs.statSync(file).size, description: `${set} — ${f.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ")}`,
        tags: ["brand kit", kindTag], quality: null, used_in: null, source_path: null, source_in: null, source_out: null, meta: {},
        drive_file_id: drive?.id ?? null, drive_url: drive?.url ?? null, poster_drive_id: null, updated_at: new Date().toISOString(),
      };
      const { error } = await db.from("client_media").upsert(row, { onConflict: "account_id,media_id" });
      if (error) { res.failed++; res.errors.push(`${id} db: ${error.message}`); } else res.mirrored++;
    }
  }
  return res;
}

// ── Raw footage ──────────────────────────────────────────────────────────────────────────────────────────────────
// Every raw clip of a shoot (FOOTAGE/DONE/<project>/<section>/<file>, probed by scripts/broll/inventory.py) becomes a
// "raw" media row, with the moments the matcher found in the finished YouTube video. Files go to Drive
// "02 Raw/Footage/<project>/<section>" only when asked (`uploadLimit` > 0): 140+ GB from Bali is a days-long queue.
export const RAW_ROOT = "/Volumes/ADAM BJOORN/FOOTAGE/DONE";
export const RAW_DRIVE = "02 Raw/Footage";
const RAW_PLACE: [RegExp, string][] = [[/^YT[12]\b/, "Old Life (Sweden)"], [/^YT6 - Dubai$/, "Dubai"], [/Singapore/i, "Singapore"], [/^YT/, "Bali"]];

interface RawRow { rel: string; project: string; section: string; name: string; size: number; w: number; h: number; duration: number; fps: number; camera: string; export: boolean; transfer: string; created: string }
type Used = Record<string, { in: number; out: number; at: number; len: number }[]>;

export async function syncRaw(accountId: string, cacheDir: string, opts: { uploadLimit?: number; posters?: boolean; log?: (l: string) => void } = {}): Promise<MediaSyncResult> {
  const log = opts.log ?? (() => {}); let budget = driveConfigured() ? opts.uploadLimit ?? 0 : 0;
  const posters = driveConfigured() && (opts.posters ?? true);
  const inv = JSON.parse(fs.readFileSync(path.join(cacheDir, "inventory.json"), "utf8")) as RawRow[];
  const used = fs.existsSync(path.join(cacheDir, "used.json")) ? (JSON.parse(fs.readFileSync(path.join(cacheDir, "used.json"), "utf8")) as Used) : {};
  const ledgerPath = path.join(cacheDir, "raw-drive.json");   // rel -> drive ids, so re-runs never upload twice
  const ledger = fs.existsSync(ledgerPath) ? (JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as Record<string, { file_id: string | null; url: string | null; poster_id: string | null }>) : {};
  const res: MediaSyncResult = { uploaded: 0, mirrored: 0, failed: 0, errors: [] };
  const cache = new Map<string, string>();
  const rows = [];
  for (const r of inv) {
    if (!r.project.startsWith("YT") || r.camera === "screen") continue;
    const id = `RAW-${createHash("sha1").update(r.rel).digest("hex").slice(0, 12)}`;
    const posterFile = path.join(cacheDir, "posters", `${id}.jpg`);
    let d = ledger[r.rel];
    if (!d?.file_id && budget > 0 && fs.existsSync(path.join(RAW_ROOT, r.rel))) {
      try {
        const up = await upload(path.join(RAW_ROOT, r.rel), r.name, await folderFor(accountId, `${RAW_DRIVE}/${path.dirname(r.rel)}`, cache));
        d = ledger[r.rel] = { ...d, file_id: up.id, url: up.url, poster_id: d?.poster_id ?? null };
        fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 1));
        res.uploaded++; budget--; log(`↑ ${r.rel}`);
      } catch (err) { res.failed++; res.errors.push(`${r.rel} upload: ${(err as Error).message}`); }
    }
    if (!d?.poster_id && posters && fs.existsSync(posterFile)) {   // posters go up even when the clip itself waits in the queue
      try {
        const p = await upload(posterFile, `${r.name}.poster.jpg`, await folderFor(accountId, `${RAW_DRIVE}/_posters`, cache));
        d = ledger[r.rel] = { file_id: d?.file_id ?? null, url: d?.url ?? null, poster_id: p.id };
        fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 1));
      } catch (err) { res.failed++; res.errors.push(`${r.rel} poster: ${(err as Error).message}`); }
    }
    const moments = used[r.rel] ?? [];
    rows.push({
      account_id: accountId, media_id: id, kind: "video", source: r.export ? "clip" : "raw", file_name: r.name,
      library_path: `FOOTAGE/DONE/${r.rel}`, orientation: r.w > r.h ? "landscape" : r.w < r.h ? "portrait" : "square",
      place: RAW_PLACE.find(([re]) => re.test(r.project))?.[1] ?? null, category: r.section || null, shoot: r.project,
      taken_at: r.created || null, duration: r.duration, width: r.w, height: r.h, size_bytes: r.size,
      description: r.export ? `Finished YouTube video — ${r.project}` : `${r.project}${r.section ? ` / ${r.section}` : ""} — ${r.camera} raw clip`,
      tags: [r.camera, ...(r.transfer === "arib-std-b67" ? ["hlg"] : []), ...(moments.length ? ["used in youtube"] : [])],
      quality: null, used_in: moments.length ? r.project : null, source_path: null, source_in: null, source_out: null,
      meta: { fps: r.fps, camera: r.camera, used_moments: moments.map((m) => ({ in: m.in, out: m.out, at: m.at })) },
      drive_file_id: d?.file_id ?? null, drive_url: d?.url ?? null, poster_drive_id: d?.poster_id ?? null, updated_at: new Date().toISOString(),
    });
  }
  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await db.from("client_media").upsert(rows.slice(i, i + 200), { onConflict: "account_id,media_id" });
    if (error) { res.failed += rows.slice(i, i + 200).length; res.errors.push(`raw rows ${i}: ${error.message}`); } else res.mirrored += rows.slice(i, i + 200).length;
  }
  return res;
}
