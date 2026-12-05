// Read a prospect's ACTUAL brand expression off the assets they already publish.
//
// WHY THIS EXISTS
//
// Blake Shaw's real LinkedIn banner is a dark, warm amber gradient with a giant cropped "sid"
// wordmark. That IS Hey Sid's identity. The banner this system made him was light blue-and-orange
// on white — because the palette was derived from a logo plus a frequency count of hex codes in
// the site's CSS, which surfaced a Framer link-blue (#1746EC) and no ground treatment at all.
// Adam's reaction was the correct one: "why did you change all the colors, there's no branding
// from the company here."
//
// A designer asked to make someone a banner would look at the banner they have. `coverUrl` — their
// current LinkedIn banner — is on every enriched lead and had never once been shown to anything.
//
// ⚠ SECURITY: THIS IS THE ONLY PLACE PROSPECT-CONTROLLED IMAGERY MEETS A TOOL.
//
// This call needs Read (that is what vision is), and the images it reads are chosen by the
// prospect. A hostile banner could carry rendered text telling the model to read a secret and
// report it back. So the OUTPUT is the boundary: every field is parsed into a strict shape —
// colours must match /^#[0-9a-f]{6}$/, prose fields are stripped to letters, spaces and basic
// punctuation (no digits, no symbols, no paths) and hard-truncated. Nothing that survives that
// filter can carry a key, a path or a payload. Downstream, only this validated object is passed on;
// the raw response is discarded.

import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import path from "path";
import { runClaude } from "./claude";
import { download } from "./brand";
import type { EnrichedLead } from "./enrich";

export interface BrandStudy {
  /** True when their existing assets show a deliberate visual identity worth matching. */
  strongIdentity: boolean;
  mode: "light" | "dark";
  bg: string;
  text: string;
  muted: string;
  accent: string;
  /** How the ground is treated — e.g. "dark warm gradient, light source upper right". */
  ground: string;
  /** How their marks and type present — e.g. "heavy condensed sans, oversized cropped wordmark". */
  marks: string;
  /**
   * True when their CURRENT banner's imagery is a deliberate brand image — a real photograph or
   * graphic belonging to their identity — rather than a stock template, a default, or plain colour.
   * When true we reuse that image as the ground of the new banner and lay our copy over it, which
   * is how a prospect gets their own world back, better composed. Adam's instruction, 2026-09-07.
   */
  coverUsable: boolean;
}

const HEX = /^#[0-9a-f]{6}$/i;

/** Letters, spaces and light punctuation only. Digits and symbols are stripped — see the note above. */
function safeProse(v: unknown, max: number): string {
  return String(v ?? "")
    .replace(/[^A-Za-zÅÄÖåäö ,.\-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function hexOr(v: unknown, fallback: string): string {
  const s = String(v ?? "").trim();
  return HEX.test(s) ? s.toLowerCase() : fallback;
}

/**
 * Look at the prospect's current banner, company logo and website colours, and describe the brand.
 * Returns null when there is nothing to look at, so the caller keeps its existing behaviour.
 */
export async function studyBrand(e: EnrichedLead, siteColors: string[]): Promise<BrandStudy | null> {
  const wanted = [
    e.coverUrl && { label: "THEIR CURRENT LINKEDIN BANNER — the most important asset here", url: e.coverUrl },
    e.companyLogoUrl && { label: "their company logo", url: e.companyLogoUrl },
  ].filter(Boolean) as { label: string; url: string }[];
  if (!wanted.length && !siteColors.length) return null;

  const dir = await mkdtemp(path.join(tmpdir(), "brandstudy-"));
  try {
    const files: { label: string; path: string }[] = [];
    let i = 0;
    for (const w of wanted) {
      const f = path.join(dir, `asset${i++}.img`);
      if (await download(w.url, f)) files.push({ label: w.label, path: f });
    }
    if (!files.length && !siteColors.length) return null;

    const prompt = `You are a brand designer studying a company's existing visual identity before designing a new LinkedIn banner for one of its people.

${files.length ? `Use the Read tool to LOOK at each of these:
${files.map((f) => `- ${f.label}: ${f.path}`).join("\n")}` : "No imagery is available."}

${siteColors.length ? `Colours declared in their own website CSS, most-used first: ${siteColors.join(", ")}.
Treat these as CANDIDATES, not answers — a frequency count picks up link blues and framework defaults as readily as brand colours. What you SEE in their banner and logo outranks this list.` : ""}

Report their real identity, as a designer would read it:
- Is the current banner a deliberate brand expression (custom type, a considered ground, their marks), or is it a stock photo / template / default? If it is deliberate, the new banner should live in the SAME world.
- What is the GROUND actually doing — flat colour, a gradient and in which direction, a light source, a photographic treatment, a texture?
- What do the type and marks look like — weight, width, how the logo is used, how large.
- The colours that actually carry the brand.

⚠ Do not sanitise them into a generic light corporate palette. If their world is dark and warm, say dark and warm. The most common failure here is reporting a safe blue-on-white palette for a brand that is nothing of the kind.

Also decide ONE more thing: is their CURRENT banner's imagery something we could reuse as the
background of a new banner? Answer true only if it is a deliberate brand image — a real photograph
or graphic that belongs to their identity, with enough calm area that a headline could sit over it
legibly. Answer false for a stock template, a default LinkedIn gradient, plain flat colour, a busy
collage, or anything with existing text baked into it.

Reply with ONLY this JSON and nothing else:
{"strongIdentity":true|false,"coverUsable":true|false,"mode":"light"|"dark","bg":"#rrggbb","text":"#rrggbb","muted":"#rrggbb","accent":"#rrggbb","ground":"short phrase, words only","marks":"short phrase, words only"}`;

    const raw = await runClaude({
      prompt,
      model: "opus",
      allowedTools: files.length ? ["Read"] : [],
      timeoutMs: 240_000,
      noMcp: true,
    });
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return null;
    const j = JSON.parse(m[0]) as Record<string, unknown>;
    const mode = String(j.mode ?? "dark").toLowerCase() === "light" ? "light" : "dark";
    const study: BrandStudy = {
      strongIdentity: j.strongIdentity === true,
      mode,
      bg: hexOr(j.bg, mode === "light" ? "#ffffff" : "#000000"),
      text: hexOr(j.text, mode === "light" ? "#000000" : "#ffffff"),
      muted: hexOr(j.muted, mode === "light" ? "#555555" : "#b3b3b3"),
      accent: hexOr(j.accent, mode === "light" ? "#000000" : "#ffffff"),
      coverUsable: j.coverUsable === true && Boolean(e.coverUrl),
      ground: safeProse(j.ground, 160),
      marks: safeProse(j.marks, 160),
    };
    console.log(`[brand-study] ${e.currentCompany ?? "?"}: ${study.mode}, identity ${study.strongIdentity ? "STRONG" : "weak"}, cover ${study.coverUsable ? "USABLE as ground" : "not reusable"}, bg ${study.bg}, accent ${study.accent} — ${study.ground}`);
    return study;
  } catch (err) {
    console.error(`[brand-study] failed: ${err instanceof Error ? err.message : err}`);
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
