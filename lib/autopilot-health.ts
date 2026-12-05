// Is the schedule actually alive?
//
// This exists because "no tick recorded" and "the schedule is broken" are different facts, and the
// dashboard used to be unable to tell them apart — which is how a launchd agent that failed on every
// single fire for ten days (macOS TCC refusing to exec anything under ~/Documents; see
// scripts/install-email-cron.sh) looked exactly like a quiet week.
//
// So we ask launchd directly rather than inferring from our own run rows: is the agent loaded, and
// how did its last fire exit? A non-zero exit is the signal that mattered and was invisible.

import { exec } from "child_process";
import { readFile } from "fs/promises";
import { homedir } from "os";
import { join } from "path";
import { promisify } from "util";
import { isHosted } from "@/lib/runtime";

const run = promisify(exec);

export const AGENT_LABEL = "com.outreach.emailcron";
/** Must match StartCalendarInterval in scripts/install-email-cron.sh. */
export const TICK_HOURS = [14, 16, 18, 20, 22];
const LOG = join(homedir(), "Library/Logs/outreach/email-cron.log");
/** Five ticks a day; nothing newer than this means the schedule is not running. */
const STALE_MS = 26 * 60 * 60 * 1000;

export type AutopilotState = "ok" | "never" | "stale" | "failing" | "not_installed";

export interface AutopilotHealth {
  state: AutopilotState;
  installed: boolean;
  /** launchd's own verdict on the last fire. 126 = TCC refused to exec it. */
  lastExit: number | null;
  /** Last completed tick, from the cron log — counts ticks the dashboard never recorded. */
  lastTickAt: string | null;
  /** Next scheduled fire, local time. */
  nextTickAt: string | null;
}

function nextTick(now = new Date()): string {
  const d = new Date(now);
  for (const h of TICK_HOURS) {
    if (h > now.getHours() || (h === now.getHours() && now.getMinutes() === 0)) {
      d.setHours(h, 0, 0, 0);
      return d.toISOString();
    }
  }
  d.setDate(d.getDate() + 1);
  d.setHours(TICK_HOURS[0], 0, 0, 0);
  return d.toISOString();
}

/** Timestamp of the newest "tick end" line the cron script wrote. */
async function lastTickFromLog(): Promise<string | null> {
  let text: string;
  try { text = await readFile(LOG, "utf8"); } catch { return null; }
  const lines = text.trimEnd().split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) tick end/);
    if (m) return new Date(m[1].replace(" ", "T")).toISOString();
  }
  return null;
}

export async function autopilotHealth(): Promise<AutopilotHealth> {
  // The schedule lives in launchd on the Mac. The hosted hub has no launchd and no log to read.
  if (isHosted()) return { state: "not_installed", installed: false, lastExit: null, lastTickAt: null, nextTickAt: null };
  let installed = false;
  let lastExit: number | null = null;
  try {
    const { stdout } = await run(`launchctl list ${AGENT_LABEL}`, { timeout: 5000 });
    installed = true;
    const m = stdout.match(/"LastExitStatus"\s*=\s*(-?\d+)/);
    if (m) lastExit = Number(m[1]);
  } catch {
    installed = false;
  }

  const lastTickAt = await lastTickFromLog();
  const nextTickAt = installed ? nextTick() : null;

  let state: AutopilotState;
  if (!installed) state = "not_installed";
  else if (lastExit !== null && lastExit !== 0) state = "failing";
  else if (!lastTickAt) state = "never";
  else if (Date.now() - new Date(lastTickAt).getTime() > STALE_MS) state = "stale";
  else state = "ok";

  return { state, installed, lastExit, lastTickAt, nextTickAt };
}
