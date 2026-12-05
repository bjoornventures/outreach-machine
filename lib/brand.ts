import { mkdtemp, writeFile, rm } from "fs/promises";
import { fetchCompanyBrand } from "./company-brand";
import { studyBrand } from "./brand-study";
import { tmpdir } from "os";
import path from "path";
import { runClaude, extractJson, JSON_CONTRACT } from "./claude";
import type { EnrichedLead } from "./enrich";

export interface BrandPalette {
  mode: "light" | "dark";
  bg: string;       // banner background
  text: string;     // headline color (high contrast on bg)
  muted: string;    // subline color
  accent: string;   // brand accent (the payoff color)
  note?: string;    // short style note
  /**
   * How their existing brand actually presents — ground treatment and mark/type character, read off
   * their own LinkedIn banner. Empty when there was nothing to study. See lib/brand-study.ts.
   */
  ground?: string;
  marks?: string;
  /** True when their current assets show a deliberate identity the new banner should live inside. */
  strongIdentity?: boolean;
  /** True when their existing banner image is worth reusing as the ground of the new one. */
  coverUsable?: boolean;
  /** Typefaces their own website sets, headings first. */
  fonts?: string[];
}

// Used when a prospect has no usable brand imagery. Deliberately NEUTRAL black & white — never
// the Bjoorn Ventures blue (#2AB3E6): a fallback banner must not look like it belongs to Adam's
// own brand. Monochrome reads as intentional/premium and brand-agnostic.
export const DEFAULT_PALETTE: BrandPalette = {
  mode: "dark", bg: "#000000", text: "#ffffff", muted: "#b3b3b3", accent: "#ffffff",
  note: "neutral black & white",
};

const HEX = /^#[0-9a-fA-F]{6}$/;
function hex(v: unknown, fallback: string): string {
  return typeof v === "string" && HEX.test(v.trim()) ? v.trim() : fallback;
}

/** Bare registrable domain from a company website URL (strips scheme/path/www), or null. */
function toDomain(website: string | null | undefined): string | null {
  if (!website) return null;
  try {
    const u = new URL(/^https?:\/\//.test(website) ? website : `https://${website}`);
    return u.hostname.replace(/^www\./, "") || null;
  } catch { return null; }
}

export async function download(url: string, file: string): Promise<boolean> {
  try {
    const res = await fetch(url);
    if (!res.ok) return false;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 64) return false;
    await writeFile(file, buf);
    return true;
  } catch { return false; }
}

/**
 * Derive the prospect's brand palette by having the AI VIEW their real assets
 * (current banner, profile photo, company logo) and return tasteful banner colors.
 * Falls back to the premium dark default when no imagery is available or vision fails.
 */
export async function deriveBrandPalette(e: EnrichedLead): Promise<BrandPalette> {
  // The LOGO is the only reliable brand-color signal. A person's current LinkedIn COVER is often a
  // stock/campaign image (Sirkka's was gold-toned even though their brand is blue+white), and the
  // profile photo is just a person — so when we have a logo we color the banner from the logo ALONE
  // and ignore the cover. Only when there's no logo do we fall back to cover/photo (less reliable).
  // Durable backup brand-color source: the company's own website icon via DuckDuckGo's public
  // icon service (no account, no LinkedIn, no ban risk; returns a PNG of the site favicon, which
  // carries the brand's primary color). This matters because the LinkedIn logo URL is a SIGNED
  // media.licdn.com link that EXPIRES — a logo captured at enrich time often 404s by the time we
  // render the banner, which is what silently forced prospects onto the neutral fallback. We keep
  // BOTH sources and use whichever downloads successfully. (Clearbit's logo API is discontinued.)
  // ⚠ SAME TRUST GATE AS resolveLogoDataUri (lib/banner_design.ts). A company matched by NAME
  // SEARCH rather than by its own URL can be the wrong company entirely — "Wingspan" resolved to
  // wingspan.app, an unrelated American firm, and the Swedish prospect's banner came out in that
  // company's maroon instead of Wingspan's navy and mint. The colours are the most visible thing
  // on the banner, so a wrong domain here is a wrong banner. The LinkedIn logo stays trusted; it
  // hangs off the company page attached to their actual job.
  // The colours come off the SAME verified logo the banner will show. Before this, the palette was
  // derived from a favicon fetched off a domain nobody had checked — which is how a Stockholm
  // analytics firm's banner came out in an American fintech's maroon. See lib/company-brand.ts.
  const brand = await fetchCompanyBrand(e.companyWebsite, e.currentCompany, {
    resolvedBy: e.companyResolvedBy ?? null,
    countryCode: e.countryCode ?? null,
  });
  const domain = brand.verified ? toDomain(e.companyWebsite) : null;

  // ⚠ LOOK AT THE BANNER THEY ALREADY HAVE, FIRST.
  //
  // This used to start from the logo and never once opened their current LinkedIn banner, which is
  // the single clearest statement of how a brand presents itself. Hey Sid's is a dark warm gradient
  // with a giant cropped wordmark; the palette we derived without it was light blue on white, and
  // Adam's reaction — "there's no branding from the company here" — was exactly right.
  const study = await studyBrand(e, brand.verified ? brand.colors : []);
  if (study && study.strongIdentity) {
    return {
      mode: study.mode, bg: study.bg, text: study.text, muted: study.muted, accent: study.accent,
      note: study.ground.slice(0, 60),
      fonts: brand.verified ? brand.fonts : [],
      ground: study.ground, marks: study.marks, strongIdentity: true, coverUsable: study.coverUsable,
    };
  }
  const logoSources = ([
    brand.logoUrl && { label: "the company's own logo, from their website (their true brand colors)", url: brand.logoUrl },
    e.companyLogoUrl && { label: "company logo (the prospect's true brand colors)", url: e.companyLogoUrl },
    // Google's favicon service at sz=256 rather than DuckDuckGo's ip3 endpoint: ip3 returns the raw
    // 16×16 .ico, and a 16px icon is worthless as a COLOR source — antialiasing on a handful of
    // pixels smears the brand hue into mud, which is how faithful accents kept degrading into
    // generic neutrals. 256px preserves the actual flat brand color. DuckDuckGo stays as a second
    // try for the domains Google has no icon for.
    domain && { label: "company logo via their website (true brand colors)", url: `https://www.google.com/s2/favicons?domain=${domain}&sz=256` },
    domain && { label: "company logo via their website (true brand colors)", url: `https://icons.duckduckgo.com/ip3/${domain}.ico` },
  ].filter(Boolean) as { label: string; url: string }[]);
  const sources: { label: string; url: string }[] = logoSources.length
    ? logoSources
    : ([
        e.coverUrl && { label: "current LinkedIn cover (may be an unrelated photo)", url: e.coverUrl },
        e.photoUrl && { label: "profile photo", url: e.photoUrl },
      ].filter(Boolean) as { label: string; url: string }[]);
  if (!sources.length) {
    console.error(`[brand] ${e.currentCompany ?? "?"}: NO brand images → DEFAULT palette (black/white/blue ${DEFAULT_PALETTE.accent})`);
    return DEFAULT_PALETTE;
  }

  const carry = study ? { ground: study.ground, marks: study.marks, strongIdentity: false, coverUsable: study.coverUsable } : {};
  const dir = await mkdtemp(path.join(tmpdir(), "brand-"));
  try {
    const files: { label: string; path: string }[] = [];
    const isLogoTier = logoSources.length > 0;
    let i = 0;
    for (const s of sources) {
      const f = path.join(dir, `img${i++}.img`);
      if (await download(s.url, f)) {
        files.push({ label: s.label, path: f });
        // One good logo is all we need; skip the redundant backup (LinkedIn + Clearbit are the
        // same brand). For the cover/photo tier we keep collecting both as weak signals.
        if (isLogoTier) break;
      }
    }
    if (!files.length) return DEFAULT_PALETTE;

    const fileList = files.map((f) => `- ${f.label}: ${f.path}`).join("\n");
    // ⚠ THE LOGO IS NOT THE WHOLE BRAND. Derived from the mark alone, any company with a
    // black-and-white logo got a black-and-white banner: Hey Sid's palette came back monochrome
    // while their own site runs a warm amber gradient — the very device that makes the reference
    // banners look designed. These are the colours their CSS actually declares.
    const siteColors = brand.verified && brand.colors.length
      ? `\nColours read directly from their own website's CSS, strongest first: ${brand.colors.join(", ")}.
These come from the site itself (theme-color, --brand/--primary tokens, declared hexes), so they are
their real brand colours. If the logo is monochrome or gives you nothing to work with, take the
ACCENT from this list rather than returning a grey banner. If the logo and this list agree, trust it
more. If a colour here is clearly incidental (a link blue, an error red), skip it.\n`
      : "";
    const prompt = `Use the Read tool to view each of these images of a LinkedIn prospect's brand:
${fileList}
${siteColors}
We are designing a LinkedIn banner FOR this prospect, and it must look like it belongs to THEIR brand.
Base the palette on the COMPANY LOGO's colors above all — that is their true brand color. If a
"current LinkedIn cover" image is provided, treat it as UNRELIABLE: it is often a stock photo or
campaign graphic whose colors are NOT the brand (do not take the accent from it). Ignore incidental
colors in any profile photo. Decide whether their brand reads light or dark, and pick a tasteful,
high-contrast palette:
- mode: "light" or "dark" (does their brand feel light/white or dark?)
- bg: the banner background hex (their brand background; clean, not a busy photo color)
- text: headline color hex — high contrast on bg
- muted: subline color hex — softer than text, still readable on bg
- accent: their primary brand accent hex (the payoff color)
- note: 3–6 word style descriptor

If the image is NOT a real brand logo — a generic grey/blue globe or world icon, a blank square, a
broken-image placeholder, or a default avatar (favicon services return these for domains they have
no icon for) — do NOT invent a palette from it. Return { "generic": true } instead, and nothing else.
A neutral black-and-white banner is correct; a banner painted in a placeholder icon's colors is not.

All colors MUST be 6-digit hex like "#1A2B4A". Return JSON:
{ "mode": "...", "bg": "#......", "text": "#......", "muted": "#......", "accent": "#......", "note": "..." }${JSON_CONTRACT}`;

    const result = await runClaude({ prompt, allowedTools: ["Read"], timeoutMs: 180_000, noMcp: true });
    const p = extractJson<Partial<BrandPalette> & { generic?: boolean }>(result);
    if (p.generic) {
      console.error(`[brand] ${e.currentCompany ?? "?"}: only a placeholder icon (no real logo) → DEFAULT palette`);
      return { ...DEFAULT_PALETTE, ...carry };
    }
    const mode = p.mode === "light" ? "light" : "dark";
    // Neutral B&W fallbacks per mode — if the AI can't return clean hexes we stay monochrome
    // rather than inventing a colored (or Bjöörn-blue) palette.
    const fb = mode === "light"
      ? { bg: "#FFFFFF", text: "#000000", muted: "#555555", accent: "#000000" }
      : DEFAULT_PALETTE;
    const palette: BrandPalette = {
      mode,
      bg: hex(p.bg, fb.bg),
      text: hex(p.text, fb.text),
      muted: hex(p.muted, fb.muted),
      accent: hex(p.accent, fb.accent),
      note: typeof p.note === "string" ? p.note.slice(0, 60) : undefined,
      ...carry,
      fonts: brand.verified ? brand.fonts : [],
    };
    console.error(`[brand] ${e.currentCompany ?? "?"}: derived from ${files.map((f) => f.label).join(", ")} → ${JSON.stringify(palette)}`);
    return palette;
  } catch {
    return DEFAULT_PALETTE;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
