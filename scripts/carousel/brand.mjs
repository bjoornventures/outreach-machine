// node brand.mjs <url> <outdir>: reads a site's real brand (fonts, colours, logo) with a local headless Chrome. No Apify, no cost.
import { createRequire } from "module";
import fs from "fs";
const require = createRequire(new URL("../../package.json", import.meta.url).pathname);
const puppeteer = require("puppeteer");
const [url, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ headless: "new", executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", args: ["--no-first-run", "--hide-scrollbars"] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1600 });
  await page.goto(url, { waitUntil: "networkidle2", timeout: 45000 }).catch(() => {});
  await new Promise((r) => setTimeout(r, 2500));
  // close cookie banners that cover the page
  await page.evaluate(() => { for (const b of document.querySelectorAll("button,a")) { const t = (b.textContent || "").trim().toLowerCase(); if (/^(acceptera|godkänn|accept|ok|jag förstår|tillåt alla|accept all)/.test(t)) { try { b.click(); } catch {} } } });
  await new Promise((r) => setTimeout(r, 800));
  await page.screenshot({ path: `${out}/site.png` });
  const data = await page.evaluate(() => {
    const fam = (el) => getComputedStyle(el).fontFamily.split(",")[0].replace(/["']/g, "").trim();
    const count = (sel) => { const m = {}; for (const el of document.querySelectorAll(sel)) { const r = el.getBoundingClientRect(); if (!r.width || !(el.textContent || "").trim()) continue; const f = fam(el); m[f] = (m[f] || 0) + (el.textContent || "").trim().length; } return Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 3); };
    const heads = count("h1,h2,h3"), body = count("p,li");
    const weight = (() => { const h = document.querySelector("h1,h2"); return h ? getComputedStyle(h).fontWeight : null; })();
    const upper = (() => { const h = document.querySelector("h1,h2"); return h ? getComputedStyle(h).textTransform : null; })();
    const rgb = (s) => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return null; const [r, g, b, a = "1"] = m[1].split(",").map((x) => x.trim()); if (Number(a) < 0.5) return null; return "#" + [r, g, b].map((x) => Number(x).toString(16).padStart(2, "0")).join(""); };
    const sat = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255); const mx = Math.max(r, g, b), mn = Math.min(r, g, b); return mx === 0 ? 0 : (mx - mn) / mx; };
    const colors = {};
    const add = (hex, w) => { if (!hex) return; colors[hex] = (colors[hex] || 0) + w; };
    for (const el of document.querySelectorAll("a,button,[class*=btn],[class*=button],h1,h2,h3,header,nav,footer,section,span,strong")) {
      const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
      const cs = getComputedStyle(el);
      const area = Math.min(r.width * r.height, 400000);
      const bg = rgb(cs.backgroundColor); if (bg && sat(bg) > 0.25) add(bg, area / 1000 + 20);
      const fg = rgb(cs.color); if (fg && sat(fg) > 0.25) add(fg, (el.textContent || "").trim().length);
    }
    const dark = (() => { const c = {}; for (const el of document.querySelectorAll("header,footer,section,div,body")) { const r = el.getBoundingClientRect(); if (r.width < 600 || r.height < 200) continue; const bg = rgb(getComputedStyle(el).backgroundColor); if (!bg) continue; const [R, G, B] = [1, 3, 5].map((i) => parseInt(bg.slice(i, i + 2), 16)); if (R + G + B < 200) c[bg] = (c[bg] || 0) + r.width * r.height; } return Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null; })();
    const logos = [...document.querySelectorAll("img,svg")].filter((el) => /logo/i.test((el.getAttribute("alt") || "") + (el.getAttribute("src") || "") + (el.getAttribute("class") || "") + (el.parentElement?.getAttribute("class") || "") + (el.closest("a")?.getAttribute("class") || "")) && !/google|trustpilot|klarna|visa|mastercard/i.test(el.getAttribute("src") || ""));
    const logo = logos.find((el) => el.getBoundingClientRect().top + window.scrollY < 220) ?? logos[0] ?? [...document.querySelectorAll("header img, header svg")][0];
    const lr = logo?.getBoundingClientRect();
    return { title: document.title, heads, body, weight, upper, colors: Object.entries(colors).sort((a, b) => b[1] - a[1]).slice(0, 8), dark, logo: lr && lr.width ? { x: lr.x, y: lr.y + window.scrollY, w: lr.width, h: lr.height, src: logo.getAttribute("src") } : null };
  });
  if (data.logo) await page.screenshot({ path: `${out}/logo.png`, clip: { x: Math.max(0, data.logo.x - 6), y: Math.max(0, data.logo.y - 6), width: data.logo.w + 12, height: data.logo.h + 12 } }).catch(() => {});
  // the font files the page loaded, so the carousel can use the real font
  const fonts = await page.evaluate(() => [...document.fonts].filter((f) => f.status === "loaded").map((f) => ({ family: f.family.replace(/["']/g, ""), weight: f.weight, style: f.style })));
  data.loadedFonts = fonts.slice(0, 20);
  // big images on the page (headshots, stage photos): photo candidates for the carousel gift
  data.images = await page.evaluate(() => [...new Set([...document.querySelectorAll("img")].filter((i) => i.naturalWidth >= 600 && i.naturalHeight >= 600).map((i) => i.currentSrc || i.src).filter((u) => /^https?:/.test(u)))].slice(0, 20));
  fs.writeFileSync(`${out}/brand.json`, JSON.stringify(data, null, 1));
  console.log(JSON.stringify({ url, ...data, loadedFonts: [...new Set(fonts.map((f) => f.family))] }));
} finally { await browser.close(); }
