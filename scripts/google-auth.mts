// One-time Google authorisation for the dashboard's calendar sync.
//
//   npx tsx scripts/google-auth.mts
//
// Opens the consent screen, catches the redirect on a loopback port, exchanges the code, and appends
// GOOGLE_REFRESH_TOKEN to .env.local. Run it again any time the token dies (see lib/google-oauth.ts).
//
// Loopback rather than the old out-of-band flow: Google removed OOB, and a Desktop-app client is
// allowed to redirect to any http://127.0.0.1 port with no redirect URI registered in advance.

const { loadEnv } = await import("./_env.mjs");
loadEnv();

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { consentUrl, exchangeCode } = await import("../lib/google-oauth");

const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
if (!clientId || !clientSecret) {
  console.error(
    "No client credentials in .env.local yet.\n" +
    "Download the OAuth client JSON from Google Cloud → Google Auth Platform → Clients, then run:\n" +
    "  npx tsx scripts/google-client.mts"
  );
  process.exit(1);
}

const PORT = 53682;
const redirectUri = `http://127.0.0.1:${PORT}`;

const code: string = await new Promise((resolve, reject) => {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", redirectUri);
    const c = url.searchParams.get("code");
    const err = url.searchParams.get("error");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<body style="font:16px system-ui;padding:3rem">${
      c ? "Authorised. You can close this tab and go back to the terminal." : `Failed: ${err ?? "no code"}`
    }</body>`);
    server.close();
    if (c) resolve(c); else reject(new Error(err ?? "no code returned"));
  });
  server.listen(PORT, "127.0.0.1", async () => {
    const url = consentUrl(clientId!, redirectUri);
    // Opened, not printed. The URL carries the client id, and the point of loading these credentials
    // from a file was that they never appear in a terminal transcript or a chat log.
    let opened = false;
    try {
      const { spawn } = await import("node:child_process");
      if (process.platform === "darwin") { spawn("open", [url], { stdio: "ignore", detached: true }).unref(); opened = true; }
    } catch { /* fall through to printing it */ }
    console.log(opened
      ? "\nApproving in your browser — a Google consent tab should have opened."
      : `\nOpen this and approve:\n\n${url}\n`);
    console.log("Waiting for the redirect…");
  });
});

const tokens = await exchangeCode(clientId, clientSecret, code, redirectUri);
if (!tokens.refresh_token) {
  console.error("No refresh token came back:", JSON.stringify(tokens));
  console.error("Revoke this app at https://myaccount.google.com/permissions and run again.");
  process.exit(1);
}

const envPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".env.local");
const current = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";
const line = `GOOGLE_REFRESH_TOKEN=${tokens.refresh_token}`;
const next = /^GOOGLE_REFRESH_TOKEN=.*$/m.test(current)
  ? current.replace(/^GOOGLE_REFRESH_TOKEN=.*$/m, line)
  : `${current.replace(/\n*$/, "\n")}${line}\n`;
fs.writeFileSync(envPath, next);

// ⚠ The Keychain wins over .env.local (scripts/_env.mjs, the worker's with-secrets): writing only the file left the old,
// read-only token live after Adam allowed the new scopes on 18 Nov 2026. Save it where it is actually read.
try {
  const { execFileSync } = await import("node:child_process");
  const service = `bjoorn-${path.basename(path.dirname(envPath))}`;
  execFileSync("security", ["add-generic-password", "-U", "-a", "GOOGLE_REFRESH_TOKEN", "-s", service, "-w", tokens.refresh_token]);
  console.log(`Saved to the Keychain (${service}) too. Restart the worker: launchctl kickstart -k gui/$(id -u)/com.outreach.dashboard`);
} catch (e) {
  console.error("Could not save to the Keychain:", e instanceof Error ? e.message : e);
}

console.log("\nRefresh token saved to .env.local.");
console.log("Now run:  npx tsx scripts/sync-calendar.mts");
