// The workspace-wide keys (GROQ, ELEVENLABS, APIFY, FAL, FATHOM…) for the child processes that
// need them.
//
// These used to live in the old workspace `.env.api`, and five API routes spawned Python
// with `ENV_FILE` pointing at it. The file is gone — secrets moved into the macOS Keychain on
// 2026-09-07 — so the keys have to reach those children some other way.
//
// It works because of how the Python loaders are written: `load_env_file()` returns silently when
// the path does not exist, and every assignment is guarded by `if key not in os.environ`. So a
// child that already HAS the variable ignores the missing file entirely. ENV_FILE is still passed,
// so an older checkout that still has the file keeps working unchanged.

import { execFileSync } from "node:child_process";

const B64 = "b64:";
let cache: Record<string, string> | null = null;

function get(key: string): string | null {
  try {
    const raw = execFileSync("security", ["find-generic-password", "-a", key, "-s", "bjoorn-workspace", "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).replace(/\n$/, "");
    // Base64 behind a prefix — `security -w` returns HEX for any non-ASCII value with no marker,
    // and hex-decoding on read would corrupt a pure-hex API key. See scripts/keychain-env.mjs.
    return raw.startsWith(B64) ? Buffer.from(raw.slice(B64.length), "base64").toString("utf8") : raw;
  } catch {
    return null;
  }
}

/**
 * Cached: this shells out once per variable, and the routes below spawn children on request paths.
 * The Keychain does not change under a running server, so caching for the process lifetime is safe
 * — and a restart is how you pick up a rotated key, which is the same as it was with the file.
 */
export function workspaceEnv(): Record<string, string> {
  if (cache) return cache;
  const names = (get("__VARS__") ?? "").split(",").filter((n) => n && n !== "__VARS__");
  const out: Record<string, string> = {};
  for (const n of names) {
    const v = get(n);
    if (v !== null) out[n] = v;
  }
  cache = out;
  return out;
}
