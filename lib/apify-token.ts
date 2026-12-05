// The ONE place the Apify token is resolved.
//
// WHY THIS MODULE EXISTS
//
// The same twenty lines of token resolution are copy-pasted into six files, and the copies do not
// agree with each other. lib/apify.ts reads `APIFY_TOKEN` first; lib/email-source.ts reads
// `APIFY_API_KEY` first. That difference is not cosmetic: when a stale `APIFY_TOKEN` was left in the
// environment, every call routed through lib/apify.ts authenticated with the dead token and 401'd,
// while the email sourcing right next to it kept working — so the failure looked like "the LinkedIn
// actor is broken" rather than "one of two env vars is stale". It cost a full debugging session.
//
// The rule here, and it is deliberate: BOTH names are accepted, whichever is NON-EMPTY wins, and
// `APIFY_API_KEY` wins a tie because that is the name of the key that is actually valid in
// the old workspace .env.api. An empty-string env var (which is what a half-written
// `export APIFY_TOKEN=` leaves behind) is treated as absent rather than as a token, because
// "present but empty" is exactly the state that produced the 401s.
//
// The .env.api fallback exists because the dashboard is started in several ways (npm run dev from a
// thin IDE shell, launchd, a bare terminal) and only some of them inherit the exported vars. The
// legacy copies grep the file with `/^\s*APIFY[A-Z_]*\s*=/` and take the FIRST match — so if
// APIFY_TOKEN happens to be listed above APIFY_API_KEY in that file, the stale one wins again. This
// reads every APIFY_* line and then applies the same preference order as the environment.
//
// ⚠ NOT YET REWIRED. The six existing copies (lib/apify.ts, lib/email-source.ts, and the four other
// callers) are untouched on purpose — this module ships with the new contacts-based sourcing path
// first, and the old tabs must keep working byte-for-byte until cutover. Rewiring them is a
// separate, mechanical pass.

import { readFileSync } from "fs";
import { HOME } from "@/lib/runtime";

const ENV_FILE = `${HOME}/Documents/Claude/.env.api`;

/** Preference order. First non-empty value wins, in both the environment and the .env file. */
const NAMES = ["APIFY_API_KEY", "APIFY_TOKEN"] as const;

let cached: string | null = null;

function clean(v: string | undefined | null): string | null {
  const t = (v ?? "").replace(/^["']|["']$/g, "").trim();
  return t.length ? t : null;   // "" is absent, not a token — see the header
}

/** Every APIFY_* assignment in .env.api, as a map. Missing/unreadable file → empty map. */
function fromEnvFile(): Record<string, string> {
  const out: Record<string, string> = {};
  let raw: string;
  try {
    raw = readFileSync(ENV_FILE, "utf8");
  } catch {
    return out;
  }
  for (const line of raw.split("\n")) {
    if (/^\s*#/.test(line)) continue;
    const m = line.match(/^\s*(APIFY[A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    const v = clean(m[2]);
    if (v) out[m[1]] = v;
  }
  return out;
}

/**
 * The Apify token, or a throw with an actionable message.
 *
 * Cached after the first successful resolution: this is called once per actor invocation and the
 * .env.api read is synchronous disk I/O. The cache is never populated with a failure, so fixing the
 * environment and re-running works without a restart.
 */
export function apifyToken(): string {
  if (cached) return cached;

  for (const name of NAMES) {
    const v = clean(process.env[name]);
    if (v) return (cached = v);
  }

  const file = fromEnvFile();
  for (const name of NAMES) {
    if (file[name]) return (cached = file[name]);
  }
  // Any other APIFY_* key in the file, as a last resort — the legacy regex accepted these, and
  // silently losing a token that used to work would be a regression rather than a fix.
  const other = Object.keys(file)[0];
  if (other) return (cached = file[other]);

  throw new Error(
    `No Apify token: set APIFY_API_KEY (or APIFY_TOKEN) in the environment or in ${ENV_FILE}`
  );
}

/** Non-throwing probe — for preflight checks that want to report rather than explode. */
export function hasApifyToken(): boolean {
  try {
    apifyToken();
    return true;
  } catch {
    return false;
  }
}

/** Test/diagnostic hook. Never called by the pipeline. */
export function resetApifyTokenCache(): void {
  cached = null;
}
