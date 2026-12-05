// Read one Instagram carousel for free: every slide, the likes, the comments and the caption. No Apify, no login (27 Nov 2026).
//
// Why: the carousel gift (test board B2/T2) is built by copying a real outlier carousel one to one (Adam, 26 Nov: "the branded template
// looks too AI"). The only reader we had was fetch.mjs on Apify's instagram-scraper, and Apify's month was spent ($92 of his $50 cap) until
// 28 Nov, so the gift stalled. Two free doors give the whole post:
//   1. the public post page read with a link-preview user agent → og:description ("41,588 likes, 358 comments - user on <date>: <caption>")
//   2. the public embed page (/p/<code>/embed/captioned/) rendered by a headless Chrome on its own empty temp profile → every slide's
//      full-size image (the sidecar's display URLs, in slide order). Never Adam's Chrome profile, never his Instagram session.
//
//   npx tsx scripts/dream100/ig-carousel.mts <instagram /p/ url> <out-dir>
// Writes <out-dir>/post.json ({ url, owner, likes, comments, caption, slides }) and src_01.jpg … src_NN.jpg (the same layout fetch.mjs wrote).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const [url, out] = process.argv.slice(2);
const code = url?.match(/instagram\.com\/(?:[\w.]+\/)?(?:p|reel)\/([\w-]+)/)?.[1];
if (!code || !out) { console.error("usage: ig-carousel.mts <instagram /p/ url> <out-dir>"); process.exit(1); }
fs.mkdirSync(out, { recursive: true });
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
// the embed's data sits JSON-escaped up to three times deep ("https:\\\/\\\/…", "\\u00253D"): any run of backslashes before / or a \u escape goes
const unescape = (s: string) => s.replace(/\\+\//g, "/").replace(/\\+u0026/g, "&").replace(/\\+u0025/g, "%").replace(/\\+u003D/gi, "=").replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&quot;/g, '"').replace(/&amp;/g, "&");

// 1. numbers and caption from the post page's preview tags
const page = execFileSync("curl", ["-sL", "-m", "25", "-A", "facebookexternalhit/1.1", `https://www.instagram.com/p/${code}/`], { encoding: "utf8", maxBuffer: 20e6 });
const desc = unescape(page.match(/property="og:description" content="([^"]*)"/)?.[1] ?? "");
const num = (re: RegExp) => {   // "41,588", "4.2K", "1.1M"
  const m = desc.match(re)?.[1]; if (!m) return null;
  const x = /[KM]$/i.test(m) ? Number(m.slice(0, -1).replace(/,/g, "")) * (/M$/i.test(m) ? 1e6 : 1e3) : Number(m.replace(/[,.\s]/g, ""));
  return Number.isFinite(x) ? Math.round(x) : null;
};
const likes = num(/^([\d,.]+[KM]?) likes?/i);
const comments = num(/([\d,.]+[KM]?) comments?/i);
const owner = desc.match(/comments? - ([\w.]+) on /)?.[1] ?? null;
const caption = desc.replace(/^.*? on [A-Z][a-z]+ \d{1,2}, \d{4}: "?/, "").replace(/"\.?$/, "");

// 2. every slide from the embed page, rendered on an empty profile that is deleted afterwards
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "igc-"));
let dom = "";
try {
  dom = execFileSync(CHROME, ["--headless=new", "--disable-gpu", `--user-data-dir=${profile}`, "--virtual-time-budget=15000", "--dump-dom", `https://www.instagram.com/p/${code}/embed/captioned/`], { encoding: "utf8", maxBuffer: 50e6, timeout: 90_000, stdio: ["ignore", "pipe", "ignore"] });
} finally { fs.rmSync(profile, { recursive: true, force: true }); }
const kind = dom.match(/data-media-type="(\w+)"/)?.[1] ?? null;
const seen = new Map<string, string>();
const flat = unescape(dom);
// the sidecar's own slides are the display_url values of the post's data, in order; the "more posts" grid and avatars are not
const found = [...flat.matchAll(/display_url\\*"\s*:\s*\\*"(https:[^"\\]+)/g)].map((m) => m[1]);
if (!found.length) found.push(...[...flat.matchAll(/class="EmbeddedMediaImage"[^>]*src="([^"]+)"/g)].map((m) => m[1]));
for (const u of found) {
  const id = u.match(/\/(\d+_\d+_\d+_n)\./)?.[1];
  if (id && !seen.has(id)) seen.set(id, u);
}
const slides = [...seen.values()].slice(0, 20);
if (!slides.length) { console.error(`no slides found (media type ${kind ?? "unknown"}; the embed may be off for this post)`); process.exit(2); }
let i = 0;
for (const u of slides) {
  const f = path.join(out, `src_${String(++i).padStart(2, "0")}.jpg`);
  execFileSync("curl", ["-sL", "-m", "30", "-A", "Mozilla/5.0", "-o", f, u]);
}
const post = { url: `https://www.instagram.com/p/${code}/`, owner, likes, comments, caption, kind, slides: slides.length, read_at: new Date().toISOString() };
fs.writeFileSync(path.join(out, "post.json"), JSON.stringify(post, null, 2));
console.log(JSON.stringify({ ...post, caption: caption.slice(0, 120) }, null, 2));
