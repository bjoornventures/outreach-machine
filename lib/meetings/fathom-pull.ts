import { spawn } from "child_process";
import { HOME } from "@/lib/runtime";

const SCRIPT = `${HOME}/Documents/Claude/scripts/fathom_sync.py`;

// The vault markdown format is coupled to parseFrontmatter() in scan.ts, so we shell out to the
// same script the hourly cron uses rather than keeping a second writer that can drift.
// It's idempotent: every meeting already on disk is skipped, so pulling twice costs nothing.

export interface PullResult {
  saved: number;
  skipped: number;
}

// One pull at a time. Two concurrent runs would race on the same filenames and burn the
// 60 req/min Fathom budget for nothing.
let inFlight: Promise<PullResult> | null = null;

/**
 * Fetch the N most recent Fathom meetings into the vault.
 * Default 20 — enough to catch anything since the last hourly cron without paging the full history.
 */
export function pullFathom(limit = 20): Promise<PullResult> {
  if (inFlight) return inFlight;
  inFlight = run(limit).finally(() => { inFlight = null; });
  return inFlight;
}

function run(limit: number): Promise<PullResult> {
  return new Promise((resolve, reject) => {
    const proc = spawn("/usr/bin/python3", [SCRIPT, "--limit", String(limit)], {
      cwd: `${HOME}/Documents/Claude`,
    });

    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => { stdout += d.toString(); });
    proc.stderr.on("data", (d) => { stderr += d.toString(); });

    // Transcripts are fetched one-by-one with a 0.3s rate-limit sleep, so a cold run over 20
    // meetings can take a while. Cap it so a hung request can't hold the route open forever.
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error("fathom sync timed out"));
    }, 180_000);

    proc.on("error", (err) => { clearTimeout(timer); reject(err); });

    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(stderr.trim() || `fathom sync exited ${code}`));
        return;
      }
      // Final line: "Done. 2 saved, 18 skipped (already existed)."
      const m = stdout.match(/Done\.\s+(\d+) saved,\s+(\d+) skipped/);
      resolve({ saved: m ? Number(m[1]) : 0, skipped: m ? Number(m[2]) : 0 });
    });
  });
}
