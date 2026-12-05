// node shoot.mjs <page.html> <slides> <outdir>: one PNG per slide (2160x2700), and a "CHECK slide n: why" line for any slide where fit.js
// could not keep his whole head clear of the text. Headless Chrome on its own profile, never his browser.
import { createRequire } from "module";
const require = createRequire(new URL("../../package.json", import.meta.url).pathname);
const puppeteer = require("puppeteer");
const fs = require("fs");
const [file, n, outdir] = process.argv.slice(2);
fs.mkdirSync(outdir, { recursive: true });
const b = await puppeteer.launch({ headless: "new", executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", args: ["--no-first-run", "--hide-scrollbars", "--allow-file-access-from-files"] });
try {
  const p = await b.newPage(); await p.setViewport({ width: 1080, height: 1350, deviceScaleFactor: 2 });
  await p.goto("file://" + file + "#1", { waitUntil: "networkidle0", timeout: 60000 }).catch(() => {});
  await p.waitForSelector("body[data-ready]", { timeout: 20000 }).catch(() => {});
  for (let i = 1; i <= +n; i++) {
    const [bad, clear] = await p.evaluate((i) => { const s = [...document.querySelectorAll(".slide")]; s.forEach((x, k) => x.classList.toggle("on", k === i - 1)); return [s[i - 1].dataset.bad || "", s[i - 1].dataset.clear || ""]; }, i);
    console.log(`CLEAR slide ${i}: ${clear}`);
    await new Promise((r) => setTimeout(r, 300));
    if (bad) console.log(`CHECK slide ${i}: ${bad}`);
    await p.screenshot({ path: `${outdir}/${String(i).padStart(2, "0")}.png`, clip: { x: 0, y: 0, width: 1080, height: 1350 } });
  }
} finally { await b.close(); }
