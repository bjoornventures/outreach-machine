#!/usr/bin/env node
// Run a command with this app's secrets in its environment, and no secrets file on disk.
//
//   node /Users/you/workspace/scripts/with-secrets.mjs next dev -p 3007
//   node .../with-secrets.mjs --app workspace python3 scripts/fathom_sync.py
//
// The app defaults to the basename of the working directory, which is how `npm run dev` inside
// outreach-dashboard gets `bjoorn-outreach-dashboard` without anyone configuring it.
//
// ⚠ WHAT THIS DOES AND DOES NOT BUY YOU.
// It removes secrets from DISK. It does not remove them from the running process — a program needs
// its API key in memory to use it, and anything running as Adam can read that. The point is
// narrower and still worth it: a file is durable, gets copied into backups, gets committed by an
// accidental `git add -A`, and outlives the process by months. The four `.env.local.bak-*` copies
// this replaced were exactly that failure.

import { spawn } from "node:child_process";
import path from "node:path";
import { keychainEnv } from "./keychain-env.mjs";

const argv = process.argv.slice(2);
let app = null;
const i = argv.indexOf("--app");
if (i >= 0) { app = argv[i + 1]; argv.splice(i, 2); }
app ??= path.basename(process.cwd());

if (!argv.length) {
  console.error("usage: with-secrets.mjs [--app <name>] <command> [args…]");
  process.exit(1);
}

const secrets = keychainEnv(app);
if (!Object.keys(secrets).length) {
  console.error(
    `No secrets in the Keychain for "bjoorn-${app}".\n` +
    `Run: cd ~/Documents/Claude/outreach-dashboard && npx tsx scripts/secrets.mts import --apply`
  );
  process.exit(1);
}

// The real environment wins over the Keychain, so a one-off `FOO=bar npm run dev` still overrides —
// same precedence rule as scripts/_env.mjs, and the reason it exists there.
const child = spawn(argv[0], argv.slice(1), {
  stdio: "inherit",
  env: { ...secrets, ...process.env },
});
child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
