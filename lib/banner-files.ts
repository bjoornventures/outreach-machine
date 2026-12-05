import { readdir, stat, mkdir } from "fs/promises";
import path from "path";

/**
 * Single home for every hand-made outreach banner.
 *
 *   <workspace>/outreach-dashboard/_assets/banners/html/      — the source HTML (one file per prospect)
 *   <workspace>/outreach-dashboard/_assets/banners/rendered/  — what you actually send: PNG / PDF
 *
 * This is NOT where the automated pipeline writes — `lib/banner.ts` renders pipeline
 * banners to `public/banners/<leadId>-<ts>.png` and always has. This folder exists for
 * the ad-hoc, person-named banners that used to be dumped loose in the workspace root.
 * Kept outside the repo (one level up) so it survives dashboard rebuilds and stays
 * findable in Finder; override with BANNERS_DIR if the workspace ever moves.
 */
export const BANNERS_ROOT =
  process.env.BANNERS_DIR || path.resolve(process.cwd(), "_assets", "banners");

export type BannerKind = "html" | "rendered";
export const KINDS: BannerKind[] = ["html", "rendered"];

export function kindDir(kind: BannerKind): string {
  return path.join(BANNERS_ROOT, kind);
}

export async function ensureDirs(): Promise<void> {
  for (const k of KINDS) await mkdir(kindDir(k), { recursive: true });
}

/**
 * Resolve <kind>/<name> to an absolute path, refusing anything that escapes the folder.
 * `name` comes straight off a query string, so traversal ("../../.env") must not resolve.
 */
export function safePath(kind: string, name: string): string | null {
  if (!KINDS.includes(kind as BannerKind)) return null;
  if (!name || name.includes("/") || name.includes("\\") || name.includes("\0")) return null;
  const dir = kindDir(kind as BannerKind);
  const full = path.resolve(dir, name);
  // path.resolve collapses "..", so a contained file must still sit under dir.
  if (full !== dir && !full.startsWith(dir + path.sep)) return null;
  return full;
}

export type BannerFile = { name: string; size: number; mtime: number; ext: string };

export async function listBanners(kind: BannerKind): Promise<BannerFile[]> {
  const dir = kindDir(kind);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: BannerFile[] = [];
  for (const name of names) {
    if (name.startsWith(".")) continue;
    try {
      const s = await stat(path.join(dir, name));
      if (!s.isFile()) continue;
      out.push({ name, size: s.size, mtime: s.mtimeMs, ext: path.extname(name).slice(1).toLowerCase() });
    } catch { /* vanished mid-listing */ }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

/** Content type for inline preview / download. */
export function contentType(ext: string): string {
  switch (ext) {
    case "html": return "text/html; charset=utf-8";
    case "pdf": return "application/pdf";
    case "png": return "image/png";
    case "jpg":
    case "jpeg": return "image/jpeg";
    case "webp": return "image/webp";
    case "svg": return "image/svg+xml";
    default: return "application/octet-stream";
  }
}
