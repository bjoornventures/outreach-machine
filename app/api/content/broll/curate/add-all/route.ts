import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import {
  ADD_RAW_PUNCHES, BROLL_LIBRARY, TAG_LOG, TAG_PID, tagJobRunning, spawnEnv,
} from "@/lib/content/broll";
import { spawn } from "child_process";
import fs from "fs";
import { HOME } from "@/lib/runtime";

export const runtime = "nodejs";

// Add one default punch per untagged _new-raw clip (no AI — Adam trims + tags).
// Detached + durable, reusing the tag job's pid/log so the curator's existing
// polling tracks it (survives navigation / reload).
export async function POST() {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (tagJobRunning()) return NextResponse.json({ running: true, alreadyRunning: true });

  fs.writeFileSync(TAG_LOG, "");
  const fd = fs.openSync(TAG_LOG, "a");
  // --use-cli AI-tags each added punch via the Claude CLI (subscription) so Adam
  // gets tags to check/edit instead of empty ones.
  const child = spawn("python3", [ADD_RAW_PUNCHES, "--library", BROLL_LIBRARY, "--add-all", "--use-cli"], {
    detached: true,
    stdio: ["ignore", fd, fd],
    env: spawnEnv(),
    cwd: `${HOME}/Documents/Claude`,
  });
  if (child.pid) fs.writeFileSync(TAG_PID, String(child.pid));
  child.unref();
  try { fs.closeSync(fd); } catch {}
  return NextResponse.json({ running: true, started: true });
}
