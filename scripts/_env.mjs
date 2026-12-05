// The one .env.local reader for everything under scripts/.
//
// This exists because the same eight-line parser was inlined in twenty scripts, and all twenty
// copies got the same thing wrong: they did not strip an unquoted trailing `# comment`, which
// Next.js (and dotenv) DO strip. So a var written as
//
//     APP_PASSWORD=hunter2   # the dashboard password
//
// was read by the app as "hunter2" and by every script as "hunter2   # the dashboard password".
// In this project that silently corrupted two live values, APP_PASSWORD and VAULT_PATH — the
// second being the path scripts write Obsidian notes to, so the failure mode was a note written
// to a directory that does not exist rather than a loud error.
//
// The rules below mirror dotenv, which is the behaviour the running app already has:
//   • `KEY=value`, whitespace around either side ignored
//   • a fully-quoted value keeps everything inside the quotes, `#` included
//   • an UNQUOTED value ends at the first ` #` — a `#` with no leading space is kept, because
//     `#` is legal inside a password and `pass#word` is one token, not a comment
//   • `export KEY=value` is accepted; blank lines and whole-line comments are skipped
//   • an already-set process.env wins, so the shell can always override the file
import { readFileSync, existsSync } from "node:fs";
import { join, basename } from "node:path";
import { createRequire } from "node:module";

/**
 * A tiny synchronous Keychain reader. Synchronous by necessity — loadEnv() is called at module top
 * level all over scripts/, so it cannot await. Duplicated in miniature from scripts/keychain-env.mjs
 * rather than imported, because this file must keep working when that path is unavailable.
 */
function keychainReader() {
  try {
    const require = createRequire(import.meta.url);
    const { execFileSync } = require("node:child_process");
    const B64 = "b64:";
    const get = (service, key) => {
      try {
        const raw = execFileSync("security", ["find-generic-password", "-a", key, "-s", service, "-w"],
          { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).replace(/\n$/, "");
        return raw.startsWith(B64) ? Buffer.from(raw.slice(B64.length), "base64").toString("utf8") : raw;
      } catch { return null; }
    };
    return {
      keychainEnv(app) {
        const names = (get(`bjoorn-${app}`, "__VARS__") || "").split(",").filter(Boolean);
        const out = {};
        for (const n of names) {
          if (n === "__VARS__") continue;
          const v = get(`bjoorn-${app}`, n);
          if (v !== null) out[n] = v;
        }
        out.SECRETS_MASTER_KEY ??= get("bjoorn-workspace", "SECRETS_MASTER_KEY") ?? undefined;
        if (out.SECRETS_MASTER_KEY === undefined) delete out.SECRETS_MASTER_KEY;
        return out;
      },
    };
  } catch { return {}; }
}

/** Parse one .env line into [key, value], or null if the line carries no assignment. */
export function parseEnvLine(line) {
  const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
  if (!m) return null;
  const key = m[1];
  let v = m[2].trim();

  const quoted =
    (v.startsWith('"') && v.endsWith('"') && v.length >= 2) ||
    (v.startsWith("'") && v.endsWith("'") && v.length >= 2);

  if (quoted) return [key, v.slice(1, -1)];

  // Unquoted: a trailing comment must be separated by whitespace. Without that rule a perfectly
  // valid `pass#word` would be truncated to `pass`.
  const hash = v.search(/\s#/);
  if (hash !== -1) v = v.slice(0, hash).trim();
  return [key, v];
}

/**
 * Load .env.local then .env into process.env. First value wins, and anything already in the
 * environment is left alone. Returns the keys it set, so a caller can assert on them.
 */
export function loadEnv(root = process.cwd()) {
  const set = [];

  // The KEYCHAIN is the source of truth since 2026-09-07; .env.local is a generated, disposable
  // copy that may not exist at all. Reading it first is what lets every script under scripts/ work
  // on a machine with no secrets file — which is the whole point of having moved them.
  //
  // Precedence, highest first: the real environment → the Keychain → .env.local → .env. The file
  // loop below skips anything already set, so a var present in both comes from the Keychain. That
  // is the correct order now that the file is GENERATED FROM the Keychain: if the two disagree, the
  // file is a stale export, not an override. A genuine one-off override still works the way it
  // always did — `FOO=bar npm run …` — because the real environment still beats both.
  try {
    const app = basename(root);
    const { keychainEnv } = keychainReader();
    if (keychainEnv) {
      for (const [k, v] of Object.entries(keychainEnv(app))) {
        if (process.env[k] === undefined) { process.env[k] = v; set.push(k); }
      }
    }
  } catch { /* no Keychain (CI, another machine) — the files below are the fallback */ }

  for (const file of [".env.local", ".env"]) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (!line.trim() || line.trim().startsWith("#")) continue;
      const kv = parseEnvLine(line);
      if (!kv) continue;
      const [k, v] = kv;
      if (process.env[k] === undefined) { process.env[k] = v; set.push(k); }
    }
  }
  return set;
}

export default loadEnv;
