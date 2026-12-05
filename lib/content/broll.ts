// Shared constants + helpers for the B-Roll review panel API routes.
// All file access is local (Adam's Mac + the mounted ADAM BJOORN drive).
import fs from "fs";
import path from "path";
import os from "os";
import { HOME } from "@/lib/runtime";

export const PROJECTS_DIR = `${HOME}/Documents/Claude/video-projects/video-editing`;
export const BROLL_LIBRARY = "/Volumes/ADAM BJOORN/FOOTAGE/LIBRARY/B-ROLL";
export const BROLL_INDEX = path.join(BROLL_LIBRARY, "broll_index.json");
export const VIDEO_KIT = `${HOME}/.claude/lib/video_kit/scripts`;
export const SCAFFOLD = path.join(VIDEO_KIT, "scaffold.py");
export const RERESOLVE = path.join(VIDEO_KIT, "reresolve_broll.py");
export const ENV_FILE = `${HOME}/Documents/Claude/.env.api`;
export const FPS = 30;

// scaffold/ffmpeg need miniconda + nvm node on PATH; the dev server's own PATH may lack them.
function nvmBin(): string {
  try {
    const base = `${os.homedir()}/.nvm/versions/node`;
    const versions = fs.readdirSync(base).sort().reverse();
    if (versions[0]) return `${base}/${versions[0]}/bin`;
  } catch {}
  return "";
}
export const FULL_PATH = [nvmBin(), `${os.homedir()}/miniconda3/bin`, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", process.env.PATH ?? ""].filter(Boolean).join(":");

export interface BrollPunch {
  id: string;
  tags?: string[];
  description?: string;
  folder?: string;
  duration?: number;
  punch_file?: string;   // library-relative, e.g. ".punches/foo.mp4"
  proxy_file?: string;   // library-relative 540p proxy
  status?: string;
}

export const TAG_BROLL = path.join(VIDEO_KIT, "tag_broll_library.py");
export const RECUT_PUNCH = path.join(VIDEO_KIT, "recut_punch.py");
export const ADD_RAW_PUNCHES = path.join(VIDEO_KIT, "add_raw_punches.py");

// A library punch as stored in broll_index.json (superset used by the curator).
export interface CuratePunch extends BrollPunch {
  source_path?: string;
  in_sec?: number;
  out_sec?: number;
  source_duration?: number;
  quality_notes?: string;
  manual?: boolean;
}

export function loadIndex(): BrollPunch[] {
  try { return JSON.parse(fs.readFileSync(BROLL_INDEX, "utf8")) as BrollPunch[]; }
  catch { return []; }
}

// Full raw index entries (for the curate panel — read/write).
export function loadIndexEntries(): CuratePunch[] {
  try { return JSON.parse(fs.readFileSync(BROLL_INDEX, "utf8")) as CuratePunch[]; }
  catch { return []; }
}

// Atomic write (temp + rename) so a crash never corrupts the index.
export function saveIndexEntries(entries: CuratePunch[]): boolean {
  try {
    const tmp = BROLL_INDEX + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(entries, null, 2));
    fs.renameSync(tmp, BROLL_INDEX);
    return true;
  } catch { return false; }
}

// A clip needs curation when it isn't explicitly approved or trashed yet.
export function isPending(p: CuratePunch): boolean {
  const s = p.status;
  return s !== "approved" && s !== "trashed";
}

export function pendingCount(): number {
  return loadIndexEntries().filter(isPending).length;
}

// The most recently imported library clip, by the source video's mtime (the
// original file copied into the library at import time — stable across re-cuts,
// unlike the regenerated punch files). Gives Adam a cutoff date so he can tell
// which recordings he's already imported vs which still need to go in iCloud.
export function lastImport(): { iso: string; file: string } | null {
  let best: { mtime: number; file: string } | null = null;
  const seen = new Set<string>();
  for (const p of loadIndexEntries()) {
    const sp = p.source_path;
    if (!sp || seen.has(sp)) continue;
    seen.add(sp);
    const abs = path.resolve(BROLL_LIBRARY, sp);
    if (abs !== BROLL_LIBRARY && !abs.startsWith(BROLL_LIBRARY + path.sep)) continue; // no traversal
    try {
      const m = fs.statSync(abs).mtimeMs;
      if (!best || m > best.mtime) best = { mtime: m, file: path.basename(sp) };
    } catch {}
  }
  return best ? { iso: new Date(best.mtime).toISOString(), file: best.file } : null;
}

// Raw clips dropped in _new-raw/ that aren't in the index yet (need tagging).
export const NEW_RAW_DIR = path.join(BROLL_LIBRARY, "_new-raw");
const RAW_VIDEO_EXTS = new Set([".mov", ".mp4", ".m4v"]);
export function untaggedRawClips(): string[] {
  let files: string[];
  try { files = fs.readdirSync(NEW_RAW_DIR); } catch { return []; }
  const vids = files.filter(f => !f.startsWith(".") && RAW_VIDEO_EXTS.has(path.extname(f).toLowerCase()));
  // Already in the index (has punches) OR processed-but-no-punches (marker).
  const known = new Set(loadIndexEntries().map(p => p.source_path).filter(Boolean) as string[]);
  let processed: string[] = [];
  try { processed = JSON.parse(fs.readFileSync(path.join(NEW_RAW_DIR, ".processed.json"), "utf8")); } catch {}
  for (const p of processed) known.add(p);
  return vids.filter(f => !known.has(`_new-raw/${f}`));
}
export function untaggedRawCount(): number { return untaggedRawClips().length; }

// _new-raw clips with NO punch in the index yet — these can be ADDED manually
// (ignores the processed marker, unlike untaggedRawClips, so AI-rejected clips
// can still be added by hand).
export function noPunchRawClips(): string[] {
  let files: string[];
  try { files = fs.readdirSync(NEW_RAW_DIR); } catch { return []; }
  const vids = files.filter(f => !f.startsWith(".") && RAW_VIDEO_EXTS.has(path.extname(f).toLowerCase()));
  const known = new Set(loadIndexEntries().map(p => p.source_path).filter(Boolean) as string[]);
  return vids.filter(f => !known.has(`_new-raw/${f}`));
}
export function noPunchRawCount(): number { return noPunchRawClips().length; }

// Detached tagging job control files (local, so status survives page reloads
// and dev-server restarts; the job process is fully detached).
export const TAG_LOG = "/tmp/broll-tag.log";
export const TAG_PID = "/tmp/broll-tag.pid";
// Parse ENV_FILE (.env.api) into KEY→VALUE so spawned python (tagger/matcher)
// gets API keys even when the dev-server's own env doesn't carry them.
export function loadEnvFile(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (const line of fs.readFileSync(ENV_FILE, "utf8").split("\n")) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
      if (!m || line.trim().startsWith("#")) continue;
      let v = m[2];
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      out[m[1]] = v;
    }
  } catch {}
  return out;
}
// Env for spawning the python scripts: dev-server env + .env.api keys + tool PATH.
export function spawnEnv(): NodeJS.ProcessEnv {
  return { ...process.env, ...loadEnvFile(), ENV_FILE, PATH: FULL_PATH };
}

export function tagJobRunning(): boolean {
  try {
    const pid = parseInt(fs.readFileSync(TAG_PID, "utf8").trim(), 10);
    if (!pid) return false;
    process.kill(pid, 0); // throws if the process is gone
    return true;
  } catch { return false; }
}

export function punchesById(): Record<string, BrollPunch> {
  const out: Record<string, BrollPunch> = {};
  for (const p of loadIndex()) out[p.id] = p;
  return out;
}

// A project's canonical manifest (the scaffold input, with full brollCues incl. _debug).
export function workManifestPath(projectDir: string): string {
  return path.join(projectDir, "work", "manifest.json");
}

// Guard against a project param escaping PROJECTS_DIR.
export function resolveProjectDir(name: string): string | null {
  const dir = path.resolve(PROJECTS_DIR, name);
  if (dir !== PROJECTS_DIR && !dir.startsWith(PROJECTS_DIR + path.sep)) return null;
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return null;
  return dir;
}

// Resolve a punch id → an absolute file path inside the library (proxy preferred).
export function punchFilePath(punchId: string, prefer: "proxy" | "punch" = "proxy"): string | null {
  const p = punchesById()[punchId];
  if (!p) return null;
  const rel = prefer === "proxy" ? (p.proxy_file || p.punch_file) : (p.punch_file || p.proxy_file);
  if (!rel) return null;
  const abs = path.resolve(BROLL_LIBRARY, rel);
  if (abs !== BROLL_LIBRARY && !abs.startsWith(BROLL_LIBRARY + path.sep)) return null; // no traversal
  return fs.existsSync(abs) ? abs : null;
}

// Absolute path to a punch's ORIGINAL source clip (for live in/out preview in
// the curator — scrub the source before committing a re-cut).
export function sourceFilePath(punchId: string): string | null {
  const p = loadIndexEntries().find(x => x.id === punchId);
  if (!p?.source_path) return null;
  const abs = path.resolve(BROLL_LIBRARY, p.source_path);
  if (abs !== BROLL_LIBRARY && !abs.startsWith(BROLL_LIBRARY + path.sep)) return null; // no traversal
  return fs.existsSync(abs) ? abs : null;
}

export interface BrollCue {
  id: string;
  punchId: string;
  startFrame: number;
  endFrame: number;
  clipPath?: string;
  sourceStartSec?: number;
  sourceEndSec?: number;
  rationale?: string;
  alternates?: string[];
  removed?: boolean;
  pinned?: boolean;
  rotation?: number;
  _debug?: { trigger_word_index?: number; trigger_word?: string; punch_tags?: string[]; punch_description?: string; punch_dur?: number };
}

export interface ManifestWord { word: string; start: number; end: number; frame: number; endFrame: number }
export interface ManifestEntry { id: string; sourceFile?: string; words?: ManifestWord[]; brollCues?: BrollCue[] }
