import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import { workspaceEnv } from "@/lib/workspace-secrets";
import { HOME } from "@/lib/runtime";

export const runtime = "nodejs";

const PROJECTS_DIR = `${HOME}/Documents/Claude/video-projects/video-editing`;
const BUNDLES_DIR = path.join(PROJECTS_DIR, ".bundles");
const SAVE_STATE = `${HOME}/.claude/lib/video_kit/scripts/save_project_state.py`;
// LEGACY path, still passed for an older checkout that has the file. The keys themselves now
// come from the Keychain via workspaceEnv() below — see lib/workspace-secrets.ts.
const ENV_FILE = `${HOME}/Documents/Claude/.env.api`;
// When a finished edit is closed, its talking-head source clips move here so Adam knows they're done.
const TALKING_HEAD = "/Volumes/ADAM BJOORN/FOOTAGE/LIBRARY/TALKING-HEAD";
const DONE_DIR = "/Volumes/ADAM BJOORN/FOOTAGE/DONE";

function sh(cmd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env: env ?? process.env });
    let out = "";
    child.stdout.on("data", d => out += d.toString());
    child.stderr.on("data", d => out += d.toString());
    child.on("close", code => resolve({ code: code ?? 0, out }));
    child.on("error", () => resolve({ code: 1, out }));
  });
}

// The source clips this project was built from (raw_list.txt is the canonical list).
function readSourceClips(projectDir: string): string[] {
  const rawList = path.join(projectDir, "work", "raw_list.txt");
  try {
    if (fs.existsSync(rawList)) {
      return fs.readFileSync(rawList, "utf8").split("\n").map(s => s.trim()).filter(Boolean);
    }
  } catch {}
  return [];
}

// Move a file across the drive (rename within a volume; copy+unlink if cross-device).
function moveFile(src: string, dest: string): boolean {
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    try { fs.renameSync(src, dest); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EXDEV") { fs.copyFileSync(src, dest); fs.unlinkSync(src); }
      else throw e;
    }
    return true;
  } catch { return false; }
}

// Close a Remotion project the way "done with this video" does: stop Studio + the render
// watcher, save a tiny reproducible .project-state bundle (so it can be re-scaffolded later),
// then delete the heavy scratch folder to free disk — but ONLY after the bundle is confirmed.
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { name } = await req.json() as { name?: string };
  if (!name || name !== path.basename(name)) {
    return NextResponse.json({ error: "invalid project name" }, { status: 400 });
  }
  const projectDir = path.join(PROJECTS_DIR, name);
  if (!projectDir.startsWith(PROJECTS_DIR + path.sep) || !fs.existsSync(projectDir)) {
    return NextResponse.json({ error: "project not found" }, { status: 404 });
  }
  const editDir = path.join(projectDir, "edit");

  const steps: string[] = [];

  // 1. Kill the render watcher (we track its PID file).
  try {
    const pidFile = path.join(editDir, ".watcher.pid");
    if (fs.existsSync(pidFile)) {
      const pid = parseInt(fs.readFileSync(pidFile, "utf8").trim(), 10);
      if (pid) { try { process.kill(pid); steps.push("watcher stopped"); } catch {} }
      try { fs.unlinkSync(pidFile); } catch {}
    }
  } catch {}

  // 2. Kill the Remotion Studio process for this project — matched by its working directory
  //    (it's launched with cwd = <project>/edit), since we don't track its PID.
  await sh("bash", ["-c",
    `for pid in $(pgrep -f remotion 2>/dev/null); do ` +
    `cwd=$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | awk '/^n/{print substr($0,2)}'); ` +
    `case "$cwd" in "${editDir}"*) kill "$pid" 2>/dev/null ;; esac; done`,
  ]);
  steps.push("studio stopped");

  // 3. Save the reproducible bundle. Root.tsx is the creative state (caption/hook/B-roll
  //    edits); without it there's nothing worth preserving (a failed/partial scaffold). Only
  //    bundle when all three files are present.
  const hasRoot = fs.existsSync(path.join(editDir, "src", "Root.tsx"));
  const canBundle = hasRoot
    && fs.existsSync(path.join(editDir, "public", "manifest.json"))
    && fs.existsSync(path.join(editDir, "remotion.config.ts"));
  let bundled = false;
  if (canBundle) {
    const bundleDir = path.join(BUNDLES_DIR, name);
    fs.mkdirSync(bundleDir, { recursive: true });
    const res = await sh("python3", [SAVE_STATE, "--project", projectDir, "--delivery", bundleDir],
      { ...process.env, ...workspaceEnv(), ENV_FILE });
    bundled = res.code === 0 && fs.existsSync(path.join(bundleDir, ".project-state", "project-state.json"));
    steps.push(bundled ? "bundle saved" : `bundle FAILED: ${res.out.trim().split("\n").slice(-1)[0] || "unknown"}`);
  }

  // 3.5 Mark the source clips done: move this finished edit's talking-head clips from the
  //     TALKING-HEAD library to FOOTAGE/DONE (preserving the dated subfolder). Only for a real
  //     edit (hasRoot) — a failed/incomplete scaffold's clips aren't "done" and may be re-edited.
  //     Read raw_list.txt BEFORE the scratch is deleted in step 4.
  let movedClips = 0;
  if (hasRoot) {
    for (const src of readSourceClips(projectDir)) {
      if (!src.startsWith(TALKING_HEAD + "/") || !fs.existsSync(src)) continue;
      const dest = path.join(DONE_DIR, path.relative(TALKING_HEAD, src)); // DONE/<date>/<clip>
      if (moveFile(src, dest)) movedClips++;
    }
    if (movedClips) steps.push(`moved ${movedClips} talking-head clip${movedClips > 1 ? "s" : ""} → DONE`);
  }

  // 4. Free disk by deleting the scratch when it's safe:
  //    - bundled        → reproducible, delete.
  //    - no Root.tsx    → incomplete/failed scaffold, no creative work to lose, delete.
  //    - has Root.tsx but bundle FAILED → keep it (don't risk losing edits).
  let freed = false;
  const safeToDelete = bundled || !hasRoot;
  if (safeToDelete) {
    try {
      fs.rmSync(projectDir, { recursive: true, force: true });
      freed = true;
      steps.push(bundled ? "scratch deleted (reproducible from bundle)" : "incomplete scaffold deleted");
    } catch (e) { steps.push(`delete failed: ${String(e)}`); }
  } else {
    steps.push("has unsaved edits but bundle failed — kept, not deleted");
  }

  return NextResponse.json({ ok: true, bundled, freed, movedClips, steps });
}
