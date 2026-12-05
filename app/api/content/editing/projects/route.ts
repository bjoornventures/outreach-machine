import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import fs from "fs";
import path from "path";
import { HOME, vaultPath } from "@/lib/runtime";

export const runtime = "nodejs";

const PROJECTS_DIR = `${HOME}/Documents/Claude/video-projects/video-editing`;
const VAULT = vaultPath();

function isPidRunning(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

const NON_CLIP_DIRS = new Set(["fonts", "proxies", "graded", "music", "broll", "b-roll"]);

// The clips inside a project. Prefer the manifest (the real composition list); fall back to
// the per-clip folders under edit/public when the scaffold didn't finish writing a manifest.
function getProjectClips(editDir: string): { clips: string[]; complete: boolean } {
  const manifest = path.join(editDir, "public", "manifest.json");
  if (fs.existsSync(manifest)) {
    try {
      const m = JSON.parse(fs.readFileSync(manifest, "utf8")) as { id?: string; sourceFile?: string }[];
      if (Array.isArray(m)) {
        const clips = m.map(e => (e.sourceFile ?? e.id ?? "").split("/")[0]).filter(Boolean);
        // "complete" = manifest + Root.tsx exist (Studio actually has compositions to show)
        const complete = fs.existsSync(path.join(editDir, "src", "Root.tsx"));
        return { clips, complete };
      }
    } catch {}
  }
  // No manifest → incomplete scaffold; count clip-looking folders so the card still shows them.
  const pub = path.join(editDir, "public");
  let clips: string[] = [];
  try {
    clips = fs.readdirSync(pub, { withFileTypes: true })
      .filter(d => d.isDirectory() && !NON_CLIP_DIRS.has(d.name.toLowerCase()))
      .map(d => d.name);
  } catch {}
  return { clips, complete: false };
}

function getActiveProjects() {
  if (!fs.existsSync(PROJECTS_DIR)) return [];
  const results = [];

  for (const name of fs.readdirSync(PROJECTS_DIR)) {
    if (name.startsWith(".")) continue; // skip .bundles and other dotfiles
    const dir = path.join(PROJECTS_DIR, name);
    if (!fs.statSync(dir).isDirectory()) continue;

    const editDir = path.join(dir, "edit");
    const pidFile = path.join(editDir, ".watcher.pid");
    const hasEdit = fs.existsSync(editDir);
    const mtime = fs.statSync(dir).mtime;

    let active = false;
    let pid: number | null = null;
    if (fs.existsSync(pidFile)) {
      try { pid = parseInt(fs.readFileSync(pidFile, "utf8").trim()); active = isPidRunning(pid); } catch {}
    }

    // Parse project name for client slug and date
    const match = name.match(/^(snippets|clips)-([^-]+)-(\d{8})/);
    const mode = match?.[1] ?? "unknown";
    const clientSlug = match?.[2] ?? name;
    const date = match?.[3] ?? "";

    const { clips, complete } = hasEdit ? getProjectClips(editDir) : { clips: [], complete: false };

    results.push({ name, dir, mode, clientSlug, date, active, pid, hasEdit, mtime: mtime.toISOString(), clips, clipCount: clips.length, complete });
  }

  return results.sort((a, b) => b.mtime.localeCompare(a.mtime));
}

function getExportedVideos(clientVaultFolder: string) {
  const outDir = path.join(VAULT, clientVaultFolder, "out");
  if (!fs.existsSync(outDir)) return [];

  const results = [];
  for (const folder of fs.readdirSync(outDir)) {
    const dir = path.join(outDir, folder);
    if (!fs.statSync(dir).isDirectory()) continue;

    const videos = fs.readdirSync(dir)
      .filter(f => /\.(mp4|mov)$/i.test(f))
      .map(f => {
        const fp = path.join(dir, f);
        return { name: f, path: fp, size: fs.statSync(fp).size };
      });

    if (videos.length > 0) {
      results.push({ folder, path: dir, videos, mtime: fs.statSync(dir).mtime.toISOString() });
    }
  }
  return results.sort((a, b) => b.mtime.localeCompare(a.mtime));
}

export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const vaultFolder = searchParams.get("vault_folder") ?? "Business/Clients/Adam Bjöörn";

  const projects = getActiveProjects();
  const exported = getExportedVideos(vaultFolder);

  return NextResponse.json({ projects, exported });
}
