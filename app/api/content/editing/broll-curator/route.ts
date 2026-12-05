import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { spawn } from "child_process";
import { workspaceEnv } from "@/lib/workspace-secrets";
import { HOME } from "@/lib/runtime";

export const runtime = "nodejs";

const CURATOR = `${HOME}/.claude/lib/video_kit/scripts/curate_broll.py`;
const BROLL_LIBRARY = "/Volumes/ADAM BJOORN/FOOTAGE/LIBRARY/B-ROLL";
const PORT = 5174;
// LEGACY path, still passed for an older checkout that has the file. The keys themselves now
// come from the Keychain via workspaceEnv() below — see lib/workspace-secrets.ts.
const ENV_FILE = `${HOME}/Documents/Claude/.env.api`;

// Track curator process globally so we can check/kill it
let curatorPid: number | null = null;

function isRunning(): boolean {
  if (!curatorPid) return false;
  try { process.kill(curatorPid, 0); return true; } catch { return false; }
}

// GET — status check
export async function GET() {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ running: isRunning(), port: PORT, pid: curatorPid });
}

// POST — launch
export async function POST() {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  if (isRunning()) {
    return NextResponse.json({ running: true, port: PORT, pid: curatorPid });
  }

  const child = spawn("python3", [CURATOR, "--library", BROLL_LIBRARY, "--port", String(PORT), "--only", "pending"], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, ...workspaceEnv(), ENV_FILE },
    cwd: `${HOME}/Documents/Claude`,
  });

  child.unref();
  curatorPid = child.pid ?? null;

  // Give it a moment to start
  await new Promise(r => setTimeout(r, 1500));

  return NextResponse.json({ running: true, port: PORT, pid: curatorPid });
}

// DELETE — stop
export async function DELETE() {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (curatorPid && isRunning()) {
    try { process.kill(curatorPid); } catch {}
  }
  curatorPid = null;
  return NextResponse.json({ running: false });
}
