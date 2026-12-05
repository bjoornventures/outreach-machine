#!/usr/bin/env node
// Check a built concept site before anyone sees it: serves <site>/out, scrolls every reveal in, takes a full-page
// desktop + phone screenshot and a hero shot, and reports hidden reveals, sideways scroll and page errors.
//   node scripts/concept/shot.mjs <slug> [outDir]
// Screenshots land in <outDir> (default: the site's own .shots/ folder).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const slug = process.argv[2];
if (!slug) { console.error("usage: shot.mjs <slug> [outDir]"); process.exit(1); }
const site = path.join(ROOT, "_sites", `concept-${slug}`);
const OUT = path.join(site, "out");
const dest = process.argv[3] ?? path.join(site, ".shots");
if (!fs.existsSync(OUT)) { console.error(`${OUT} missing: run npx next build first`); process.exit(1); }
fs.mkdirSync(dest, { recursive: true });

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".woff": "font/woff", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".svg": "image/svg+xml", ".mp4": "video/mp4", ".txt": "text/plain", ".ico": "image/x-icon" };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent((req.url ?? "/").split("?")[0]);
  if (p.endsWith("/")) p += "index.html";
  const f = path.normalize(path.join(OUT, p));
  if (!f.startsWith(OUT) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": TYPES[path.extname(f)] ?? "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, r));
const url = `http://localhost:${server.address().port}/`;

const browser = await puppeteer.launch({ headless: true, executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", args: ["--no-sandbox", "--hide-scrollbars"] });
let bad = false;
try {
  for (const [w, h, name] of [[1440, 900, "desktop"], [390, 844, "phone"]]) {
    const page = await browser.newPage();
    await page.setViewport({ width: w, height: h });
    const errs = [];
    page.on("pageerror", (e) => errs.push(String(e)));
    page.on("requestfailed", (r) => { if (r.failure()?.errorText !== "net::ERR_ABORTED") errs.push(`failed: ${r.url()}`); });
    page.on("response", (r) => { if (r.status() >= 400 && !r.url().endsWith("/favicon.ico")) errs.push(`${r.status()}: ${r.url()}`); });
    await page.goto(url, { waitUntil: "networkidle0" });
    await page.screenshot({ path: path.join(dest, `${name}-hero.png`) });
    const H = await page.evaluate(() => document.body.scrollHeight);
    for (let y = 0; y < H; y += 600) { await page.evaluate((yy) => window.scrollTo(0, yy), y); await new Promise((r) => setTimeout(r, 110)); }
    await new Promise((r) => setTimeout(r, 1000));
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(dest, `${name}-full.png`), fullPage: true });
    const hidden = await page.evaluate(() => [...document.querySelectorAll(".reveal")].filter((e) => getComputedStyle(e).opacity === "0").length);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    const fonts = await page.evaluate(() => [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family).filter((v, i, a) => a.indexOf(v) === i));
    console.log(`${name}: height ${H} · hidden reveals ${hidden} · sideways scroll ${overflow} · fonts ${fonts.join(", ")} · errors ${errs.length ? errs.join(" | ") : "none"}`);
    if (hidden || overflow || errs.length) bad = true;
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(`shots: ${dest}`);
process.exit(bad ? 2 : 0);
