// The client's photo library: the bridge between the brand-kit engine's library (projects/brand-kits/<slug>/library/)
// and the hub. Originals go to the client's Drive under "01 Brand/Photo Library" and every tagged entry becomes a
// client_photos row, so templates can pick photos by chapter and the Photos tab can show what the picker sees.
//
// Used by scripts/photo-library.mts (by hand) and by the worker's brand-kit intake job (automatically, after it pulled
// the client's uploads and the engine tagged them). Source of truth for tags = library.json; the table is the mirror.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import os from "node:os";
import { db } from "@/lib/db";
import { driveConfigured, ensureFolder, uploadFileToDrive } from "@/lib/onboarding/google-drive";

export const LIBRARY_FOLDER = "01 Brand/Photo Library";

export interface LibraryEntry {
  id: string; source: string; added_at: string; taken_at: string | null; width: number; height: number; orientation: string;
  sha1: string; original: string; thumb: string; tags: Record<string, unknown> | null; tagged_at: string | null;
  drive: { file_id: string; url: string } | null;
}

export function workspaceRoot(): string { return path.resolve(process.cwd(), ".."); }
export function brandDir(slug: string): string { return path.join(workspaceRoot(), "projects", "brand-kits", slug); }
export function engineDir(): string { return path.join(workspaceRoot(), "scripts", "brand-kit", "engine"); }
export function pythonBin(): string {
  const conda = path.join(os.homedir(), "miniconda3", "bin", "python3");   // the system python has no PIL; the engine needs it
  return fs.existsSync(conda) ? conda : "python3";
}

export function readLibrary(slug: string): LibraryEntry[] {
  const manifest = path.join(brandDir(slug), "library", "library.json");
  return fs.existsSync(manifest) ? (JSON.parse(fs.readFileSync(manifest, "utf8")) as LibraryEntry[]) : [];
}

/** Write client.json next to brand.json so the engine's `library.py pipeline` knows which hub account to sync to. */
export function writeClientLink(slug: string, account: { id: string; name: string }): void {
  const dir = brandDir(slug); fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, "client.json");
  const cur = fs.existsSync(p) ? (JSON.parse(fs.readFileSync(p, "utf8")) as Record<string, unknown>) : {};
  fs.writeFileSync(p, JSON.stringify({ ...cur, slug, name: account.name, hub_account_id: account.id }, null, 2));
}

/** Run one library.py command for a brand (ingest / tag / pipeline …). Resolves with stdout+stderr; rejects on a non-zero exit. */
export function runLibrary(slug: string, args: string[], timeoutMs = 3_600_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const { ANTHROPIC_API_KEY: _omit, ...rest } = process.env;   // tag uses claude -p on the subscription, never the API key
    const env = { ...rest, BRAND_DIR: brandDir(slug), PYTHONIOENCODING: "utf8", PATH: `${os.homedir()}/.local/bin:${os.homedir()}/miniconda3/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${rest.PATH ?? ""}` };
    const child = spawn(pythonBin(), [path.join(engineDir(), "library.py"), ...args], { cwd: engineDir(), env });
    let out = "";
    const timer = setTimeout(() => { child.kill("SIGTERM"); reject(new Error(`library.py ${args[0]} timed out`)); }, timeoutMs);
    child.stdout.on("data", (d) => { out += d.toString(); });
    child.stderr.on("data", (d) => { out += d.toString(); });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => { clearTimeout(timer); code === 0 ? resolve(out) : reject(new Error(`library.py ${args[0]} exited ${code}:\n${out.slice(-1500)}`)); });
  });
}

export interface SyncResult { uploaded: number; mirrored: number; failed: number; folderId: string | null; folderUrl: string | null; errors: string[] }

/** Upload new originals to Drive (unless upload=false) and mirror every entry into client_photos. */
export async function syncPhotoLibrary(accountId: string, slug: string, opts: { upload?: boolean; log?: (line: string) => void } = {}): Promise<SyncResult> {
  const upload = opts.upload ?? true; const log = opts.log ?? (() => {});
  const dir = brandDir(slug); const manifest = path.join(dir, "library", "library.json");
  const entries = readLibrary(slug);
  const res: SyncResult = { uploaded: 0, mirrored: 0, failed: 0, folderId: null, folderUrl: null, errors: [] };
  if (!entries.length) return res;

  if (upload && driveConfigured()) {
    const { data: folders } = await db.from("drive_folders").select("name, folder_id").eq("account_id", accountId);
    const rows = (folders ?? []) as { name: string; folder_id: string }[];
    const known = rows.find((r) => r.name === LIBRARY_FOLDER)?.folder_id;
    if (known) res.folderId = known;
    else {
      let brand = rows.find((r) => r.name === "01 Brand")?.folder_id ?? null;
      if (!brand) {
        const { data: a } = await db.from("accounts").select("drive_folder_id").eq("id", accountId).single();
        const root = (a as { drive_folder_id: string | null } | null)?.drive_folder_id;
        if (root) brand = (await ensureFolder("01 Brand", root)).id;
      }
      if (brand) {
        res.folderId = (await ensureFolder("Photo Library", brand)).id;
        await db.from("drive_folders").upsert({ account_id: accountId, name: LIBRARY_FOLDER, folder_id: res.folderId, folder_url: `https://drive.google.com/drive/folders/${res.folderId}` }, { onConflict: "account_id,name" });
      } else res.errors.push("account has no Drive folder; originals stay on the Mac");
    }
    if (res.folderId) res.folderUrl = `https://drive.google.com/drive/folders/${res.folderId}`;
  }

  for (const e of entries) {
    const original = path.join(dir, e.original);
    if (!e.drive && res.folderId && fs.existsSync(original)) {
      try {
        const name = `${e.id}_${path.parse(e.source).name.replace(/[^\w.\-]+/g, "_")}.jpg`;
        const up = await uploadFileToDrive(fs.readFileSync(original), name, "image/jpeg", res.folderId);
        e.drive = { file_id: up.id, url: up.webViewLink }; res.uploaded++;
        fs.writeFileSync(manifest, JSON.stringify(entries, null, 1));   // write back as we go: a crash keeps what landed
        log(`↑ ${e.id} ${e.source}`);
      } catch (err) { res.failed++; res.errors.push(`${e.id} upload: ${(err as Error).message}`); }
    }
    const t = (e.tags ?? {}) as Record<string, unknown>;
    const row = {
      account_id: accountId, photo_id: e.id, source_name: e.source, local_path: original,
      drive_file_id: e.drive?.file_id ?? null, drive_url: e.drive?.url ?? null,
      width: e.width, height: e.height, orientation: e.orientation, taken_at: e.taken_at,
      chapter: (t.chapter as string) ?? null, quality: typeof t.quality === "number" ? t.quality : null,
      use_for: Array.isArray(t.use_for) ? (t.use_for as string[]) : [], tags: t, updated_at: new Date().toISOString(),
    };
    const { error } = await db.from("client_photos").upsert(row, { onConflict: "account_id,photo_id" });
    if (error) { res.failed++; res.errors.push(`${e.id} db: ${error.message}`); } else res.mirrored++;
  }
  return res;
}
