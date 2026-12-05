// Load the Google OAuth client credentials into .env.local WITHOUT them passing through anyone's
// screen, chat log or shell history.
//
//   npx tsx scripts/google-client.mts               # finds the newest client_secret*.json in ~/Downloads
//   npx tsx scripts/google-client.mts <path.json>   # or point at it
//
// Google hands you the client as a JSON download; this reads it, writes the two variables, and
// prints only a masked confirmation. The secret is never echoed. Delete the download afterwards —
// the script offers the command.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(here, "..", ".env.local");

function findJson(): string | null {
  const explicit = process.argv[2];
  if (explicit) return fs.existsSync(explicit) ? explicit : null;
  const downloads = path.join(os.homedir(), "Downloads");
  if (!fs.existsSync(downloads)) return null;
  const hits = fs.readdirSync(downloads)
    .filter((f) => /^client_secret.*\.json$/i.test(f))
    .map((f) => path.join(downloads, f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return hits[0] ?? null;
}

const jsonPath = findJson();
if (!jsonPath) {
  console.error(
    "No client_secret*.json found in ~/Downloads.\n" +
    "In Google Cloud → Google Auth Platform → Clients, click the download icon on your Desktop client,\n" +
    "then run this again (or pass the path: npx tsx scripts/google-client.mts /path/to/file.json)."
  );
  process.exit(1);
}

const parsed = JSON.parse(fs.readFileSync(jsonPath, "utf8")) as {
  installed?: { client_id?: string; client_secret?: string };
  web?: { client_id?: string; client_secret?: string };
};
// A Desktop client is under "installed"; "web" is accepted so a mis-picked type fails loudly later
// at the redirect rather than silently here.
const client = parsed.installed ?? parsed.web;
if (!client?.client_id || !client?.client_secret) {
  console.error(`${path.basename(jsonPath)} has no client_id/client_secret — is it the OAuth client download?`);
  process.exit(1);
}
if (!parsed.installed) {
  console.warn("⚠ This is a Web client, not a Desktop client. The loopback redirect will be rejected.");
  console.warn("  Create a client of type 'Desktop app' instead.\n");
}

const current = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";
let next = current;
for (const [key, value] of [["GOOGLE_CLIENT_ID", client.client_id], ["GOOGLE_CLIENT_SECRET", client.client_secret]] as const) {
  const line = `${key}=${value}`;
  next = new RegExp(`^${key}=.*$`, "m").test(next)
    ? next.replace(new RegExp(`^${key}=.*$`, "m"), line)
    : `${next.replace(/\n*$/, "\n")}${line}\n`;
}
fs.writeFileSync(envPath, next, { mode: 0o600 });

const mask = (v: string) => `${v.slice(0, 6)}…${v.slice(-4)} (${v.length} chars)`;
console.log(`Read ${path.basename(jsonPath)}`);
console.log(`  GOOGLE_CLIENT_ID     ${mask(client.client_id)}`);
console.log(`  GOOGLE_CLIENT_SECRET ${mask(client.client_secret)}`);
console.log(`\nWritten to .env.local (already gitignored, chmod 600).`);
console.log(`Delete the download when you're done:\n  rm "${jsonPath}"`);
console.log(`\nNext:  npx tsx scripts/google-auth.mts`);
