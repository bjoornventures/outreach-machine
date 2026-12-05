import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import {
  TAG_BROLL, BROLL_LIBRARY, TAG_LOG, TAG_PID,
  tagJobRunning, untaggedRawCount, spawnEnv,
} from "@/lib/content/broll";
import { spawn } from "child_process";
import fs from "fs";
import { HOME } from "@/lib/runtime";

export const runtime = "nodejs";

// Start a DETACHED tagging job (AI vision cuts + tags _new-raw → pending punches).
// Detached + pid/log files so it survives the user navigating away or reloading.
export async function POST() {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (tagJobRunning()) return NextResponse.json({ running: true, alreadyRunning: true });

  fs.writeFileSync(TAG_LOG, ""); // fresh log for this run
  const fd = fs.openSync(TAG_LOG, "a");
  // Default (no flag) = the tagger's subscription-first 'auto' lane: vision runs on
  // the Claude Code CLI (subscription, $0), falling back to the API ONLY if the
  // subscription can't run — so a normal run bills no credits AND a capped
  // subscription can't halt the job mid-tag. (Pass --use-cli to force subscription
  // only, or --use-api to force the paid API.)
  const child = spawn("python3", [TAG_BROLL, "--library", BROLL_LIBRARY, "--new-only"], {
    detached: true,
    stdio: ["ignore", fd, fd],
    env: spawnEnv(), // .env.api keys + tool PATH; ANTHROPIC_API_KEY (if set) enables the auto fallback
    cwd: `${HOME}/Documents/Claude`,
  });
  if (child.pid) fs.writeFileSync(TAG_PID, String(child.pid));
  child.unref();
  try { fs.closeSync(fd); } catch {}
  return NextResponse.json({ running: true, started: true });
}

// Poll: is the job running, the log tail, and how many raw clips remain untagged.
export async function GET() {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const running = tagJobRunning();
  let log = "";
  try { log = fs.readFileSync(TAG_LOG, "utf8").slice(-4000); } catch {}
  const untagged = untaggedRawCount();
  const failed = !running && /Traceback|Could not resolve authentication|Error:/i.test(log);
  return NextResponse.json({ running, done: !running && log.length > 0, failed, log, untagged });
}

// Stop a running tagging job.
export async function DELETE() {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    const pid = parseInt(fs.readFileSync(TAG_PID, "utf8").trim(), 10);
    if (pid) process.kill(pid);
  } catch {}
  return NextResponse.json({ ok: true });
}
