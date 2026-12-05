// Screenshot a running hub for a visual check without a human clicking through it.
//
//   node ../scripts/with-secrets.mjs npx tsx scripts/shots.mts http://127.0.0.1:3011 /today /accounts
//
// Logs in with APP_PASSWORD (from the Keychain wrapper), then captures each path at 1440×900 into
// SHOTS_DIR (default: ./.cache/shots). Uses the installed Google Chrome; puppeteer's own download
// is not needed.
import puppeteer from "puppeteer";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const [base = "http://127.0.0.1:3011", ...paths] = process.argv.slice(2);
const out = process.env.SHOTS_DIR ?? join(process.cwd(), ".cache", "shots");
mkdirSync(out, { recursive: true });
const password = process.env.APP_PASSWORD;
if (!password) { console.error("APP_PASSWORD missing — run through with-secrets.mjs"); process.exit(1); }

const login = await fetch(`${base}/api/auth/login`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password }),
});
const setCookie = login.headers.get("set-cookie") ?? "";
const m = setCookie.match(/outreach_session=([^;]+)/);
if (!login.ok || !m) { console.error(`login failed: ${login.status} ${setCookie.slice(0, 80)}`); process.exit(1); }

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  args: ["--no-sandbox", "--disable-gpu", "--hide-scrollbars"],
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  const url = new URL(base);
  await page.setCookie({ name: "outreach_session", value: decodeURIComponent(m[1]), domain: url.hostname, path: "/", httpOnly: true });
  for (const p of paths.length ? paths : ["/today"]) {
    const name = p.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "root";
    const t0 = Date.now();
    const res = await page.goto(`${base}${p}`, { waitUntil: "networkidle2", timeout: 60_000 }).catch((e) => { console.error(`${p}: ${e.message}`); return null; });
    await new Promise((r) => setTimeout(r, 700)); // let fade-ups land
    const file = join(out, `${name}.png`);
    await page.screenshot({ path: file, fullPage: false });
    console.log(`${p}  ${res?.status() ?? "ERR"}  ${Date.now() - t0}ms  → ${file}`);
  }
} finally {
  await browser.close();
}
