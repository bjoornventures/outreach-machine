// Give the banner designer the prospect's REAL typeface when we can, and the closest honest
// substitute when we cannot.
//
// WHY
//
// Type is most of what makes a banner feel like it belongs to a brand, and the designer had no
// information at all — it was told "a grotesk for tech, a serif for finance" and picked something
// from Google Fonts by vibe. Meanwhile their sites say exactly what they use: Hey Sid set in
// Satoshi, StreamAnalyze in Nexa, Wingspan in Brawler. Two of those three are licensed faces that
// Google Fonts does not carry, so knowing the name is only half the job.
//
// So there are two tiers:
//   1. LOCAL FILE — if a font file for that family sits in `banners/fonts/`, it is inlined as an
//      @font-face data URI and the banner is set in the REAL typeface. This is the only way to get
//      an exact match for a licensed face, and it is the one thing Adam can do to raise quality.
//   2. GOOGLE FONTS — otherwise the family name is handed over so the designer can load it if
//      Google carries it, or choose the closest match in character if it does not.

import { readdirSync, readFileSync } from "fs";
import path from "path";
import { HOME } from "@/lib/runtime";

/** Where Adam drops licensed font files. Same root as the rest of the banner artefacts. */
const FONT_DIR = path.join(
  process.env.BANNER_ASSETS_DIR || `${HOME}/Documents/Claude/outreach-dashboard/_assets/banners`,
  "fonts",
);

const MIME: Record<string, string> = {
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf",
};

/** "Satoshi-Bold.woff2" and "satoshi bold" both normalise to "satoshibold". */
function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export interface LocalFont { family: string; css: string }

/**
 * Find every weight of `family` in the font folder and build the @font-face rules for it.
 *
 * Weight is read from the filename (…-Bold, …-Black, …-Regular). A file with no recognisable weight
 * is registered at 400. Returns null when nothing matches, and the caller falls back to Google.
 */
export function localFontFaces(family: string): LocalFont | null {
  let files: string[];
  try { files = readdirSync(FONT_DIR); } catch { return null; }

  const key = norm(family);
  if (!key) return null;
  const matches = files.filter((f) => {
    const ext = path.extname(f).toLowerCase();
    return MIME[ext] && norm(path.basename(f, ext)).startsWith(key);
  });
  if (!matches.length) return null;

  const WEIGHTS: [RegExp, number][] = [
    [/thin|hairline/i, 100], [/extralight|ultralight/i, 200], [/light/i, 300],
    [/regular|normal|book/i, 400], [/medium/i, 500], [/semibold|demibold/i, 600],
    [/extrabold|ultrabold/i, 800], [/black|heavy/i, 900], [/bold/i, 700],
  ];

  // One face per weight+style. A complete family ships the same weight as .woff2, .woff and .ttf;
  // embedding all three would triple the inlined payload for nothing, so the smallest modern format
  // wins. (Satoshi's ten static faces come to ~260KB as woff2 — fine inside an HTML document that
  // only ever becomes a PNG.)
  const RANK: Record<string, number> = { ".woff2": 0, ".woff": 1, ".otf": 2, ".ttf": 3 };
  const best = new Map<string, string>();
  for (const f of matches) {
    const ext = path.extname(f).toLowerCase();
    const stem = norm(path.basename(f, ext));
    const prev = best.get(stem);
    if (!prev || RANK[ext] < RANK[path.extname(prev).toLowerCase()]) best.set(stem, f);
  }

  const faces: string[] = [];
  for (const f of [...best.values()].slice(0, 12)) {
    const ext = path.extname(f).toLowerCase();
    const stem = path.basename(f, ext);
    const weight = WEIGHTS.find(([re]) => re.test(stem))?.[1] ?? 400;
    const italic = /italic|oblique/i.test(stem);
    try {
      const b64 = readFileSync(path.join(FONT_DIR, f)).toString("base64");
      faces.push(`@font-face{font-family:'${family}';src:url(data:${MIME[ext]};base64,${b64}) format('${ext.slice(1).replace("ttf", "truetype").replace("otf", "opentype")}');font-weight:${weight};font-style:${italic ? "italic" : "normal"};font-display:block}`);
    } catch { /* unreadable file — skip it */ }
  }
  return faces.length ? { family, css: faces.join("\n") } : null;
}

/** The first of their detected families we hold a real file for. */
export function resolveBrandFont(fonts: string[]): LocalFont | null {
  for (const f of fonts) {
    const hit = localFontFaces(f);
    if (hit) return hit;
  }
  return null;
}
