import { mkdir, writeFile, readdir, unlink } from "fs/promises";
import path from "path";
import type { BannerCopy } from "./copy";
import { type BrandPalette, DEFAULT_PALETTE } from "./brand";

// LinkedIn personal banner canvas.
const W = 1584;
const H = 396;
const OUT_DIR = path.join(process.cwd(), "public", "banners");

/**
 * Compute a UNIQUE output path for a lead's banner and delete any prior PNGs for that lead.
 * The unique filename is essential: the browser caches /banners/<id>.png by URL, so re-rendering
 * to the same name would keep showing the stale cached image (looks like "nothing regenerated").
 * A fresh filename per render forces the browser to fetch the new banner.
 */
async function freshBannerPath(leadId: string): Promise<{ file: string; publicPath: string }> {
  await mkdir(OUT_DIR, { recursive: true });
  try {
    const olds = (await readdir(OUT_DIR)).filter((f) => f.startsWith(`${leadId}`) && f.endsWith(".png"));
    await Promise.all(olds.map((f) => unlink(path.join(OUT_DIR, f)).catch(() => {})));
  } catch { /* dir may not exist yet */ }
  const name = `${leadId}-${Date.now()}.png`;
  return { file: path.join(OUT_DIR, name), publicPath: `/banners/${name}` };
}

function esc(s: string): string {
  return (s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Build the banner HTML — Bjoorn Ventures house style: black, brand-blue accent, centered
 * two-line statement + supporting line, corner squares. Content is centered/upper and the
 * bottom-left is kept clear so the LinkedIn profile photo never covers any text.
 */
export function bannerHtml(c: BannerCopy, palette: BrandPalette = DEFAULT_PALETTE, logoDataUri?: string | null): string {
  const { bg, text, muted, accent } = palette;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  * { margin:0; padding:0; box-sizing:border-box; }
  html,body { width:${W}px; height:${H}px; }
  body {
    font-family: "Helvetica Neue", Helvetica, Arial, -apple-system, system-ui, sans-serif;
    background:${bg}; color:${text}; width:${W}px; height:${H}px; overflow:hidden; position:relative;
  }
  .glow { position:absolute; right:-160px; top:-180px; width:600px; height:600px;
    background: radial-gradient(circle, ${accent}2E 0%, ${accent}00 70%); }
  .sq { position:absolute; width:96px; height:96px; border:2px solid ${accent}8C; }
  .sq.tl { left:56px; top:44px; }
  .sq.br { right:56px; bottom:44px; }
  /* Content lives in the RIGHT region — the entire left 440px column stays empty so the
     LinkedIn profile photo (lower-left) never covers any text. */
  .wrap { position:absolute; top:0; right:0; bottom:0; left:440px; padding:40px 90px 70px;
    display:flex; flex-direction:column; align-items:center; justify-content:center; text-align:center; }
  .headline { font-size:58px; font-weight:700; line-height:1.08; letter-spacing:-0.015em; color:${text}; }
  .accent { font-size:58px; font-weight:700; line-height:1.08; letter-spacing:-0.015em; color:${accent}; }
  .subline { margin-top:22px; font-size:23px; font-weight:400; color:${muted}; max-width:880px; }
  </style></head><body>
    <div class="glow"></div><div class="sq tl"></div><div class="sq br"></div>
    ${logoDataUri ? `<img src="${logoDataUri}" alt="" style="position:absolute; top:40px; left:490px; height:36px; width:auto;">` : ""}
    <div class="wrap">
      <div class="headline">${esc(c.headline)}</div>
      ${c.accent ? `<div class="accent">${esc(c.accent)}</div>` : ""}
      ${c.subline ? `<div class="subline">${esc(c.subline)}</div>` : ""}
    </div>
  </body></html>`;
}

/**
 * Render the banner to a PNG under public/banners/<leadId>.png and return the public path.
 * Lazy-imports puppeteer so the rest of the app doesn't pay its startup cost.
 */
export async function renderBanner(leadId: string, copy: BannerCopy, palette?: BrandPalette, logoDataUri?: string | null): Promise<string> {
  const { file, publicPath } = await freshBannerPath(leadId);

  const browser = await launchBanner();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: W, height: H, deviceScaleFactor: 2 });
    await page.setContent(bannerHtml(copy, palette, logoDataUri), { waitUntil: "load" });
    await page.screenshot({ path: file as `${string}.png`, type: "png" });
    return publicPath;
  } finally {
    await browser.close();
  }
}

// The LinkedIn profile photo overlaps the banner's bottom-left. Reserve this rectangle (banner
// coords, 0,0 = top-left): nothing may render inside it, or the avatar hides it.
const AVATAR_ZONE = { x0: 0, y0: 150, x1: 440, y1: H };

/**
 * Launch headless Chrome for a banner pass.
 *
 * ⚠ `--single-process` WAS HERE AND IT IS WHY CHROME SOMETIMES NEVER CAME UP.
 *
 * It was added on 2026-09-08 to survive an 8 GB machine, and it does cut memory — but combined
 * with --no-zygote it intermittently fails to publish its DevTools WebSocket endpoint at all, and
 * puppeteer then dies with "Timed out after 30000 ms while waiting for the WS endpoint URL".
 * Sam Sandberg's banner failed on exactly that, having cost a full brand study first. The rest of
 * the memory flags do the real work; the unstable one is gone.
 *
 * The retry covers the other way a launch dies on a loaded machine: the fork simply losing the
 * race for memory. One retry after a short pause, then it is a genuine failure.
 */
export async function launchBanner() {
  const puppeteer = (await import("puppeteer")).default;
  const args = [
    "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--disable-extensions",
    "--disable-background-networking", "--disable-software-rasterizer",
    "--js-flags=--max-old-space-size=192", "--no-zygote",
    "--disable-features=site-per-process,TranslateUI", "--renderer-process-limit=1",
    "--disable-sync", "--mute-audio", "--blink-settings=imagesEnabled=true",
  ];
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await puppeteer.launch({ headless: true, args, timeout: 60_000, protocolTimeout: 180_000 });
    } catch (err) {
      if (attempt === 2) throw err;
      console.warn(`[banner] Chrome failed to start (${err instanceof Error ? err.message : err}) — retrying once.`);
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
  throw new Error("unreachable");
}

/**
 * Deterministically validate an AI-designed banner by loading it in a headless browser and
 * measuring element boxes — enforces the rules the model keeps breaking:
 *   0. no content may spill past the canvas edges (a card/text clipped by the frame),
 *   1. the bottom-left avatar corner must be EMPTY, and
 *   2. no two elements may OVERLAP (text colliding with text or with a card).
 * Returns the list of violations (empty = clean). Prompt rules alone proved unreliable; this is
 * the hard gate — a failing design is re-rolled, and after MAX tries falls back to the always-fitting
 * template. This is what guarantees future banners aren't clipped at the bottom/right edge.
 */
export async function validateBannerHtml(html: string): Promise<string[]> {
  const browser = await launchBanner();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
    await page.setContent(html, { waitUntil: "load", timeout: 20_000 }).catch(() => {});
    return await page.evaluate((Z, w, h) => {
      const reasons: string[] = [];
      // ⚠ NO NAMED FUNCTION MAY BE DECLARED IN HERE. This callback is serialised into the page,
      // and esbuild's keepNames transform wraps any named function as `__name(fn, "name")` — a
      // helper that exists in the bundle but NOT in the browser context, so the whole gate dies
      // with "__name is not defined" and every banner fails. Labels are therefore computed inline
      // below, once per element, rather than by a helper.
      const all = Array.from(document.body.querySelectorAll("*")) as HTMLElement[];
      type Box = { el: HTMLElement; text: boolean; img: boolean; border: boolean; r: DOMRect;
        opaquePanel: boolean; order: number; label: string };
      const boxes: Box[] = [];
      for (const el of all) {
        const cs = getComputedStyle(el);
        if (cs.visibility === "hidden" || cs.display === "none" || parseFloat(cs.opacity) < 0.05) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 3 || r.height < 3) continue;
        const area = r.width * r.height;
        const hasText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.textContent || "").trim().length > 0);
        const isImg = el.tagName === "IMG";
        const border = parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderBottomWidth) > 0 ||
          parseFloat(cs.borderLeftWidth) > 0 || parseFloat(cs.borderRightWidth) > 0;
        const hasPanel =
          (cs.backgroundColor && cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== "transparent") ||
          border;
        // skip full-bleed backgrounds (they legitimately cover the canvas)
        if (area > 0.55 * w * h) continue;
        // `text` means REAL TEXT NODES. It used to include images, and that one conflation is why
        // every banner came out as a safe grid: with an <img> counted as text, rule 2 below
        // rejected any picture sitting behind or beside a headline, and rule 0 rejected any logo
        // deliberately bleeding off an edge. Those are the two devices that make the reference
        // banners look designed — Blake Shaw's own banner does both — so the gate was
        // re-rolling exactly the layouts we were asking for until it got a bland one.
        if (hasText || isImg || hasPanel) {
          // Opaque = it PAINTS OVER whatever is behind it. A gradient wash or a tinted scrim does
          // not; a solid colour block does. Parsed from the computed rgba, so `background` shorthand
          // and `background-color` are both caught.
          const alpha = Number(/rgba?\([^)]*?,\s*([\d.]+)\s*\)/.exec(cs.backgroundColor)?.[1] ?? "1");
          const opaquePanel = Boolean(cs.backgroundColor && cs.backgroundColor !== "transparent" &&
            cs.backgroundColor !== "rgba(0, 0, 0, 0)" && alpha >= 0.9);
          // ⚠ THE LABEL IS FEEDBACK, NOT DECORATION — it is fed straight back into the next
          // art-direction pass. It used to be `el.textContent || "img"`, so EVERY textless element
          // — a bordered card, a decorative rule, a gradient panel, a wrapper div — was reported to
          // the designer as "img". Hugh Östlund (IBM, 2026-09-08) burned four of his five
          // attempts being told an image sat in the avatar corner when the offender was a panel, so
          // each re-roll "fixed" the logo and left the real problem untouched.
          const ownText = (el.textContent || "").trim();
          const cls = (el.className || "").toString().trim().split(/\s+/)[0];
          const label = ownText
            ? `"${ownText.slice(0, 24)}"`
            : cls ? `<${el.tagName.toLowerCase()} class="${cls}">` : `<${el.tagName.toLowerCase()}>`;
          boxes.push({ el, text: hasText, img: isImg, border, r, opaquePanel, order: boxes.length, label });
        }
      }
      // 0) nothing MEANINGFUL (text, image, or a bordered card) may extend past the frame edges.
      // Decorative background bleed (gradient blobs with no text/border) is ignored. This is the
      // fix for stacked proof/stat cards running off the bottom edge and getting clipped.
      const TOL = 8;
      for (const b of boxes) {
        // An image running past the edge is a deliberate crop (an oversized logo bleeding off the
        // right, a portrait bleeding off the bottom). Only TEXT and bordered CARDS get clipped in
        // a way that reads as a mistake.
        if (!(b.text || (b.border && !b.img))) continue;
        if (b.r.bottom > h + TOL || b.r.right > w + TOL || b.r.top < -TOL || b.r.left < -TOL) {
          reasons.push(`clipped: ${b.label} runs past the frame edge`);
          break;
        }
      }
      // 1) avatar corner must be empty
      for (const b of boxes) {
        const ix = Math.min(b.r.right, Z.x1) - Math.max(b.r.left, Z.x0);
        const iy = Math.min(b.r.bottom, Z.y1) - Math.max(b.r.top, Z.y0);
        if (ix > 5 && iy > 5) { reasons.push(`avatar-corner: ${b.label}`); break; }
      }
      // 2) no overlap where text is involved (text↔text or text↔card)
      outer: for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i], c = boxes[j];
          if (a.el.contains(c.el) || c.el.contains(a.el)) continue; // ancestor/descendant is fine
          // ONLY text-on-text is illegible. Text over a photo, a gradient panel or a logo is
          // ordinary composition and is how the reference banners are built; forbidding it is what
          // flattened every design into separated blocks.
          if (!(a.text && c.text)) continue;
          const ix = Math.min(a.r.right, c.r.right) - Math.max(a.r.left, c.r.left);
          const iy = Math.min(a.r.bottom, c.r.bottom) - Math.max(a.r.top, c.r.top);
          if (ix > 8 && iy > 8) {
            reasons.push(`overlap: ${a.label} × ${c.label}`);
            break outer;
          }
        }
      }
      // 3) TEXT MAY SIT ON A GROUND. IT MAY NOT SIT UNDER AN OPAQUE BLOCK.
      //
      // Rule 2 deliberately permits text over imagery, gradients and scrims — that permission is
      // what stopped every design collapsing into separated blocks. But it also permitted the
      // opposite: Hugh Östlund's IBM banner (2026-09-08) shipped with the last letters of both
      // headline lines painted over by a solid colour block, because a solid block is not "text"
      // and rule 2 only looks at text-on-text.
      //
      // The distinction that matters is PAINT ORDER against an OPAQUE fill. An element with a solid
      // background that comes later in document order covers what is under it. A wash, a tint or a
      // gradient does not, and is left alone. Only a bite big enough to eat a letter counts —
      // 12% of the text's own box — so a decorative rule crossing a corner is not a violation.
      outer3: for (const t of boxes) {
        if (!t.text) continue;
        const area = t.r.width * t.r.height;
        if (area <= 0) continue;
        for (const p of boxes) {
          if (!p.opaquePanel || p === t) continue;
          if (p.order < t.order) continue;                       // painted first → it is behind
          if (t.el.contains(p.el) || p.el.contains(t.el)) continue; // its own background
          const ix = Math.min(t.r.right, p.r.right) - Math.max(t.r.left, p.r.left);
          const iy = Math.min(t.r.bottom, p.r.bottom) - Math.max(t.r.top, p.r.top);
          if (ix <= 0 || iy <= 0) continue;
          if ((ix * iy) / area > 0.12) {
            reasons.push(`obscured: ${t.label} is painted over by ${p.label} — move the text clear of it or put the block behind`);
            break outer3;
          }
        }
      }
      // 4) NO ALL-CAPS SANS DISPLAY TYPE, NO CONDENSED FACES (Adam, 2026-09-14: "never that type of
      // font all caps … it gets super boxy"). Spaced SERIF capitals are allowed — FoF Family
      // Office's banner does that and he kept it. A stack is serif when it names the bare generic
      // `serif` (not sans-serif) or a system serif.
      for (const b of boxes) {
        if (!b.text) continue;
        const cs = getComputedStyle(b.el);
        const fam = cs.fontFamily || "";
        const ownText = Array.from(b.el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent || "").join("").trim();
        if (/condensed|narrow|compressed|oswald|bebas|anton\b|league gothic|fjalla|teko|big shoulders/i.test(fam)) {
          reasons.push(`typography: ${b.label} uses a condensed/narrow face (${fam.split(",")[0]}) — use a normal-width family`);
          break;
        }
        const size = parseFloat(cs.fontSize);
        if (size < 20) continue;
        const isSerif = /(^|,)\s*["']?serif["']?\s*(,|$)|georgia|times/i.test(fam);
        if (isSerif) continue;
        const letters = ownText.replace(/[^\p{L}]/gu, "");
        const caps = cs.textTransform === "uppercase" || (letters.length >= 4 && letters === letters.toUpperCase() && letters !== letters.toLowerCase());
        if (caps) {
          reasons.push(`typography: ${b.label} is set in ALL CAPS in a sans-serif at ${Math.round(size)}px — use sentence case`);
          break;
        }
      }
      // 5) + 6) THE LOGO: never upscaled past its pixels, and shown uncropped at least once.
      // Sparketing/Fedelta/Börskollen shipped pixelated blown-up favicons; Tieto's only logo was a
      // giant crop bleeding off the right edge, so the company's name was never readable.
      const logos = Array.from(document.querySelectorAll("img[data-logo]")) as HTMLImageElement[];
      let fullLogoShown = false;
      for (const img of logos) {
        const cs = getComputedStyle(img);
        if (cs.display === "none" || cs.visibility === "hidden") continue;
        const r = img.getBoundingClientRect();
        if (r.width < 3 || r.height < 3) continue;
        const nw = img.naturalWidth, nh = img.naturalHeight;
        const isSvg = /^data:image\/svg/i.test(img.getAttribute("src") || "");
        if (!isSvg && nw > 0 && nh > 0) {
          const scale = Math.min(r.width / nw, r.height / nh) * 2; // rendered at 2x
          if (scale > 1.15) {
            reasons.push(`logo-upscaled: the logo file is ${nw}×${nh}px but is displayed at ${Math.round(nw * scale / 2)}px wide — max ${Math.floor(nw / 2)}×${Math.floor(nh / 2)}px or it pixelates`);
          }
        }
        // Visible rect = the box clipped by the frame and by every overflow-clipping ancestor.
        let vx0 = Math.max(r.left, 0), vy0 = Math.max(r.top, 0), vx1 = Math.min(r.right, w), vy1 = Math.min(r.bottom, h);
        for (let p = img.parentElement; p && p !== document.body; p = p.parentElement) {
          const pcs = getComputedStyle(p);
          if (pcs.overflow === "visible" && pcs.overflowX === "visible" && pcs.overflowY === "visible") continue;
          const pr = p.getBoundingClientRect();
          vx0 = Math.max(vx0, pr.left); vy0 = Math.max(vy0, pr.top); vx1 = Math.min(vx1, pr.right); vy1 = Math.min(vy1, pr.bottom);
        }
        const visible = Math.max(0, vx1 - vx0) * Math.max(0, vy1 - vy0);
        if (visible >= 0.97 * r.width * r.height) fullLogoShown = true;
      }
      if (logos.length && !fullLogoShown) {
        reasons.push("logo-cropped: the logo only appears cropped — show the complete logo at normal size somewhere (a cropped oversized copy may stay as decoration)");
      }
      return reasons;
    }, AVATAR_ZONE, W, H);
  } finally {
    await browser.close();
  }
}

/** Render an AI-designed banner (raw HTML) to PNG. Clipped to the exact LinkedIn canvas. */
export async function renderBannerFromHtml(leadId: string, html: string): Promise<string> {
  const { file, publicPath } = await freshBannerPath(leadId);

  const browser = await launchBanner();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: W, height: H, deviceScaleFactor: 2 });
    // 'load' waits for images (e.g. a remote logo) to finish; cap so a blocked asset can't hang.
    await page.setContent(html, { waitUntil: "load", timeout: 30_000 }).catch(() => {});
    await page.screenshot({ path: file as `${string}.png`, type: "png", clip: { x: 0, y: 0, width: W, height: H } });
    return publicPath;
  } finally {
    await browser.close();
  }
}

/** Quick preview HTML (no render) for the dashboard. */
export async function writeBannerPreview(leadId: string, copy: BannerCopy): Promise<string> {
  await mkdir(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, `${leadId}.html`);
  await writeFile(file, bannerHtml(copy), "utf8");
  return `/banners/${leadId}.html`;
}
