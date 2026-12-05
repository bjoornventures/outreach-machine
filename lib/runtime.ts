import fs from "node:fs";
// Where is this code running: the hosted hub (Vercel) or the Mac worker?
//
// The hub is one codebase deployed twice. The hosted copy serves the UI, the database and the
// client portal. The worker copy runs on Adam's Mac and owns everything that needs the Obsidian
// vault, the Claude subscription CLI, Puppeteer, the LinkedIn browser, ffmpeg or minutes of
// runtime. Both talk to the same Supabase. Anything that must not run hosted checks `isHosted()`
// or is listed in middleware.ts, which answers 202 for worker-only API routes.
//
// No file may hardcode an absolute home path: paths derive from the home directory here, and an env
// var overrides each one, so the same code builds on Vercel and runs unchanged on the Mac.

import os from "node:os";
import path from "node:path";

export type HubMode = "hosted" | "worker";

export const HUB_MODE: HubMode =
  (process.env.HUB_MODE as HubMode | undefined) ?? (process.env.VERCEL ? "hosted" : "worker");

export function isHosted(): boolean {
  return HUB_MODE === "hosted";
}

/** Thrown by anything that only exists on the Mac worker when it is called hosted. */
export class WorkerOnlyError extends Error {
  readonly status = 202;
  constructor(what = "this action") {
    super(`${what} runs on the Mac worker, not on the hosted hub`);
    this.name = "WorkerOnlyError";
  }
}

/** Throw unless we are the worker. Use at the top of functions that spawn or touch local files. */
export function requireWorker(what?: string): void {
  if (isHosted()) throw new WorkerOnlyError(what);
}

/** The home directory of whoever runs this: Adam on the Mac, the build user anywhere else. */
export const HOME = os.homedir();

/** The Claude workspace checkout (repo root). */
export const WORKSPACE_DIR = process.env.CLAUDE_CWD ?? path.join(HOME, "Documents", "Claude");

/** The Obsidian vault. Worker-only; on the hosted hub this path does not exist. */
export function vaultPath(): string {
  return process.env.VAULT_PATH || path.join(WORKSPACE_DIR, "Brain");
}

/** The Claude Code CLI used for every `claude -p` call (subscription auth, $0). */
export const CLAUDE_BIN = process.env.CLAUDE_BIN ?? path.join(HOME, ".local", "bin", "claude");

/** The video_kit Python toolkit the editing routes shell out to. */
export const VIDEO_KIT_DIR = process.env.VIDEO_KIT_DIR ?? path.join(HOME, ".claude", "lib", "video_kit");

/** Public URL of the hub, used when a document or page needs a link back to itself. */
export const HUB_URL = process.env.HUB_URL || process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3007";

/** The spare Google account's cookies for yt-dlp (scripts/dream100/yt-cookies.mts). Outside the repo. No file = anonymous, as before. */
export const YT_COOKIES = path.join(HOME, "Library", "Application Support", "outreach-cron", "yt_cookies.txt");
export const ytCookieArgs = (): string[] => (fs.existsSync(YT_COOKIES) ? ["--cookies", YT_COOKIES] : []);
