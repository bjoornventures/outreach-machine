// Commit the Obsidian vault, every hour, and push it out of the building.
//
// The vault held every brand map, call note and knowledge-base page in the business in exactly one
// place — this Mac. No git, no iCloud, no Obsidian Sync. lib/backup.ts already copies the DATABASE
// to Drive nightly; this is the other half, and it is the half that covers everything Adam writes
// but never puts in the hub.
//
// ── WHY THIS RIDES THE HOURLY CRON AND NOT ITS OWN LAUNCHD AGENT ─────────────
//
// macOS TCC gives launchd user agents no access to ~/Documents. An agent pointed at the vault dies
// with "Operation not permitted" before running a line, and logs nothing — that is exactly how the
// outreach email autopilot sent nothing for ten days in August and nobody noticed. The dashboard
// process already reads and writes the vault successfully (the mirror runs in it), so the cheapest
// correct place for this is right behind the mirror, in the same tick.
//
// ── COMMIT AND PUSH ARE REPORTED SEPARATELY, ON PURPOSE ──────────────────────
//
// A commit that succeeds while the push fails is not a failure — the history is safe on disk and
// the next tick pushes both. Collapsing them into one boolean would turn "GitHub was briefly
// unreachable" into an alarm, and an alarm that cries wolf hourly gets ignored right before the
// tick that actually matters.

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { vaultPath } from "@/lib/runtime";

const run = promisify(execFile);

const VAULT = () => vaultPath();
// Absolute, because PATH under a launchd-spawned node is not the PATH in Adam's shell.
const GIT = "/usr/bin/git";

export type VaultGitResult = {
  committed: boolean;
  pushed: boolean;
  files?: number;
  sha?: string;
  summary?: string;
  skipped?: string;
  error?: string;
  pushError?: string;
};

async function git(vault: string, args: string[], timeout = 120_000): Promise<string> {
  const { stdout } = await run(GIT, ["-C", vault, ...args], { timeout, maxBuffer: 8 * 1024 * 1024 });
  return stdout.trim();
}

/**
 * Stage everything, commit if anything changed, push if we can. Safe to call on every tick: with a
 * quiet vault it does one `git status` and returns.
 */
export async function commitVault(opts: { push?: boolean } = {}): Promise<VaultGitResult> {
  const vault = VAULT();
  const push = opts.push ?? true;

  if (!fs.existsSync(path.join(vault, ".git"))) {
    return { committed: false, pushed: false, skipped: "vault is not a git repository" };
  }

  try {
    // --porcelain is the machine-readable form and stays stable across git versions; parsing the
    // human output is how these scripts break on an upgrade.
    const status = await git(vault, ["status", "--porcelain"]);
    if (!status) return { committed: false, pushed: false, skipped: "nothing changed" };

    const lines = status.split("\n").filter(Boolean);
    // A one-line subject that says what actually moved, so `git log` reads like a work diary
    // rather than 800 identical "vault sync" entries.
    const added = lines.filter((l) => l.startsWith("??") || l.startsWith("A")).length;
    const deleted = lines.filter((l) => /^.?D/.test(l)).length;
    const changed = lines.length - added - deleted;
    const parts = [
      changed ? `${changed} changed` : "",
      added ? `${added} added` : "",
      deleted ? `${deleted} deleted` : "",
    ].filter(Boolean);
    const summary = parts.join(", ");

    // The files themselves in the body, capped — a rename of a folder can touch hundreds and the
    // message should stay readable.
    const names = lines.slice(0, 40).map((l) => `  ${l.slice(3)}`).join("\n");
    const more = lines.length > 40 ? `\n  … and ${lines.length - 40} more` : "";

    await git(vault, ["add", "-A"]);
    await git(vault, [
      "commit",
      "-m", `vault: ${summary}`,
      "-m", `${names}${more}`,
    ]);
    const sha = await git(vault, ["rev-parse", "--short", "HEAD"]);

    const out: VaultGitResult = { committed: true, pushed: false, files: lines.length, sha, summary };

    if (push) {
      try {
        // Longer timeout than the commit: this one crosses the network, and a slow push that gets
        // killed at 30s would leave the repo permanently one commit behind with no error worth
        // reading.
        await git(vault, ["push", "origin", "HEAD"], 300_000);
        out.pushed = true;
      } catch (e) {
        out.pushError = String((e as Error).message ?? e).slice(0, 300);
      }
    }
    return out;
  } catch (e) {
    return { committed: false, pushed: false, error: String((e as Error).message ?? e).slice(0, 300) };
  }
}
