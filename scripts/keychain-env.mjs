// Read this machine's secrets out of the macOS Keychain, for every app and tool that needs them.
//
// scripts/secrets.mts (in outreach-dashboard) put them there and can write a .env.local back out.
// This is the other half: getting them into a process WITHOUT a file existing at all, so the .env
// files can actually be deleted rather than merely regenerated.
//
//   import { keychainEnv } from ".../scripts/keychain-env.mjs"
//   const vars = keychainEnv("outreach-dashboard")   // { NAME: value, ... }
//
// ⚠ VALUES ARE STORED BASE64 BEHIND A `b64:` PREFIX, and that is not decoration.
// `security find-generic-password -w` returns a value as HEX, with no marker of any kind, the
// moment it contains a byte outside ASCII — OWNER_NAME ("Adam Bjöörn") came back as
// 4164616d20426ac3b6c3b6726e. Hex-decoding on the way out is not a fix either: a 32-character hex
// API key is indistinguishable from an encoded value, so that rule would silently corrupt exactly
// the kind of secret this exists to protect. Base64 makes every stored value pure ASCII, so the hex
// path is never taken.

import { execFileSync } from "node:child_process";

const B64 = "b64:";
/** The Keychain has no non-interactive "list accounts for this service", so each app indexes itself. */
const INDEX_KEY = "__VARS__";

export function keychainGet(app, key) {
  let raw;
  try {
    raw = execFileSync("security", ["find-generic-password", "-a", key, "-s", `bjoorn-${app}`, "-w"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    }).replace(/\n$/, "");
  } catch {
    return null;
  }
  return raw.startsWith(B64) ? Buffer.from(raw.slice(B64.length), "base64").toString("utf8") : raw;
}

/**
 * Every variable this app has in the Keychain, plus SECRETS_MASTER_KEY (stored once, under
 * `workspace`, because client_secrets is one table shared by everything).
 */
export function keychainEnv(app) {
  const names = (keychainGet(app, INDEX_KEY) || "").split(",").filter(Boolean);
  const out = {};
  for (const n of names) {
    if (n === INDEX_KEY) continue;
    const v = keychainGet(app, n);
    if (v !== null) out[n] = v;
  }
  if (!out.SECRETS_MASTER_KEY) {
    const master = keychainGet("workspace", "SECRETS_MASTER_KEY");
    if (master) out.SECRETS_MASTER_KEY = master;
  }
  return out;
}

export default keychainEnv;
