// Concept-page generator (Option B — the Call-2 close asset). For a booked prospect it:
//   1. finds their Call-1 recording transcript in the Fathom vault,
//   2. has claude -p write the page copy (real pains + tailored plan) from that transcript,
//   3. scaffolds a concept-<slug> project from the template, tinted by their scraped brand accent,
//      with their clips wired into the work-sample reel grid.
// The finished captioned clips come from the Studio step; drop them in the scaffold's public/reels.

import fs from "fs";
import { INTERVIEW_URL } from "./booking";
import path from "path";
import os from "os";
import { runClaude, extractJson, JSON_CONTRACT } from "./claude";
import { messageContext } from "./templates";
import { extractTranscript, parseFrontmatter } from "./meetings/scan";
import type { EmailProspect } from "./email-types";

// Structural mirror of concept-page/lib/content-types.ts Content (kept local to avoid a
// cross-project import; the serialized output matches that interface).
interface ConceptContent {
  lang: "en" | "sv";
  brand: { name: string; logo?: string; accent: string; forName: string; site?: string };
  bookingUrl: string;
  agency: string;
  nav: { label: string; href: string }[];
  hero: { badge: string; headline: string; sub: string; ctaPrimary: string; ctaSecondary: string };
  overview: { eyebrow: string; title: string; steps: string[] };
  situation: { eyebrow: string; title: string; intro: string; pains: { title: string; body: string }[]; closer: string };
  plan: { eyebrow: string; title: string; intro: string; phases: { n: string; tag: string; title: string; body: string }[]; vision: string };
  work: { eyebrow: string; title: string; intro: string; reels: { src: string; label: string }[]; note: string };
  deliver: { eyebrow: string; title: string; body: string; bullets: string[] };
  cta: { title: string; sub: string; button: string };
  footer: string;
}

const HOME = os.homedir();
const TEMPLATE = path.join(HOME, "Documents/Claude/outreach-dashboard/_assets/templates/concept-page");
const VAULT = process.env.VAULT_PATH || path.join(HOME, "Documents/Claude/Brain");
const MEETINGS = path.join(VAULT, "Notes/Meetings");
const CAL = INTERVIEW_URL;
const RECORDINGS = path.join(HOME, "Documents/Claude/outreach-recordings");

/**
 * Who a concept page is being built for.
 *
 * The generator was written against EmailProspect, which meant the same page could not be built for
 * a LinkedIn prospect or anyone added by hand — the Clientco site had to be assembled in a chat. This
 * interface is the seam: both paths map onto it, and everything below works off it.
 */
export interface ConceptSource {
  id: string;
  full_name: string;
  company: string | null;
  website: string | null;
  language: "sv" | "en" | null;
  /** Their brand colour, if we scraped one. Tints the whole page. */
  accent: string | null;
}

/** EmailProspect → ConceptSource, so the email funnel keeps its existing behaviour. */
export function sourceFromProspect(p: EmailProspect): ConceptSource {
  return {
    id: p.id,
    full_name: p.full_name ?? p.email,
    company: p.company,
    website: p.website ?? p.company_domain ?? null,
    language: p.language === "sv" ? "sv" : "en",
    accent: p.call_prep?.accent_color ?? null,
  };
}

export function conceptSlugFor(s: Pick<ConceptSource, "id" | "company" | "full_name">): string {
  const base = (s.company || s.full_name || "").toLowerCase().normalize("NFD")
    .replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  return base || s.id.slice(0, 8);
}
export function conceptDirFor(s: Pick<ConceptSource, "id" | "company" | "full_name">): string {
  return path.join(HOME, "Documents/Claude", `concept-${conceptSlugFor(s)}`);
}

export function conceptSlug(p: EmailProspect): string {
  return conceptSlugFor({ id: p.id, company: p.company, full_name: p.full_name ?? p.email });
}
export function conceptDir(p: EmailProspect): string { return conceptDirFor(sourceFromProspect(p)); }

function norm(s: string): string {
  return (s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}
function walkMd(dir: string, acc: string[] = []): string[] {
  let entries: fs.Dirent[] = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkMd(full, acc);
    else if (e.name.endsWith(".md")) acc.push(full);
  }
  return acc;
}

/** Find a Call-1 transcript in the Fathom meetings vault (best match, most recent). */
export function findCallTranscriptFor(
  who: { full_name: string | null; company: string | null }
): { transcript: string; title: string; date: string } | null {
  const name = norm(who.full_name ?? "");
  const first = name.split(" ")[0] ?? "";
  const company = norm(who.company ?? "");
  let best: { raw: string; title: string; date: string } | null = null;
  for (const file of walkMd(MEETINGS)) {
    let raw: string;
    try { raw = fs.readFileSync(file, "utf8"); } catch { continue; }
    const fm = parseFrontmatter(raw) as { title?: string; date?: string; speakers?: string[]; participants?: string[] };
    const speakers = [...(fm.speakers ?? []), ...(fm.participants ?? [])].map(norm);
    const title = norm(fm.title ?? "");
    const nameHit = !!name && speakers.some((s) => s && (s.includes(name) || name.includes(s)));
    const firstHit = first.length > 2 && speakers.some((s) => s.split(" ").includes(first));
    const companyHit = !!company && (title.includes(company) || speakers.some((s) => s.includes(company)));
    if (!(nameHit || firstHit || companyHit)) continue;
    const date = String(fm.date ?? "");
    if (!best || date > best.date) best = { raw, title: fm.title ?? "", date };
  }
  if (!best) return null;
  return { transcript: extractTranscript(best.raw, 38000), title: best.title, date: best.date };
}

export function findCallTranscript(p: EmailProspect) {
  return findCallTranscriptFor({ full_name: p.full_name, company: p.company });
}

/** Local finished clip files staged for this prospect (from the Studio step), if any. */
export function findClipFiles(p: { id: string }): string[] {
  const dir = path.join(RECORDINGS, p.id, "clips");
  const alt = path.join(RECORDINGS, p.id);
  for (const d of [dir, alt]) {
    try {
      const mp4s = fs.readdirSync(d).filter((f) => /\.mp4$/i.test(f) && !/^recording\./i.test(f)).sort();
      if (mp4s.length) return mp4s.map((f) => path.join(d, f));
    } catch { /* skip */ }
  }
  return [];
}

// ── copy (chrome) not written by the AI — set by language ────────────────────
const CHROME = {
  sv: {
    nav: [
      { label: "Läget", href: "#situation" }, { label: "Planen", href: "#plan" },
      { label: "Arbetsprov", href: "#work" }, { label: "Vad du får", href: "#deliver" },
    ],
    ctaPrimary: "Boka ett samtal", ctaSecondary: "Se vad vi byggt",
    eyebrows: { overview: "Vad det här handlar om", situation: "Steg 1 · Läget", plan: "Planen, så fort du säger ja", work: "Steg 3 · Arbetsprov", deliver: "Delen av dealen" },
    overviewSteps: ["Var ni står idag", "Hur vi ändrar det", "Ett arbetsprov — era klipp", "Vad ni får", "Nästa steg"],
    ctaTitle: "Ska vi ta det vidare?", ctaButton: "Boka ett samtal",
    workNoteReal: "Klippen ovan kommer från vårt samtal — er ton, era ord, redo att läggas upp.",
  },
  en: {
    nav: [
      { label: "The situation", href: "#situation" }, { label: "The plan", href: "#plan" },
      { label: "Work sample", href: "#work" }, { label: "What you get", href: "#deliver" },
    ],
    ctaPrimary: "Book a call", ctaSecondary: "See what we built",
    eyebrows: { overview: "What this is about", situation: "Step 1 · The situation", plan: "The plan, once you say yes", work: "Step 3 · Work sample", deliver: "Part of the deal" },
    overviewSteps: ["Where you stand today", "How we change that", "A work sample — your clips", "What you get", "Next steps"],
    ctaTitle: "Shall we take it further?", ctaButton: "Book a call",
    workNoteReal: "The clips above are from our conversation — your voice, your words, ready to post.",
  },
};

interface RawConcept {
  hero_headline?: string; hero_sub?: string;
  situation_title?: string; situation_intro?: string; pains?: { title?: string; body?: string }[]; situation_closer?: string;
  plan_title?: string; plan_intro?: string; phases?: { tag?: string; title?: string; body?: string }[]; vision?: string;
  work_intro?: string;
  deliver_title?: string; deliver_body?: string; bullets?: string[];
  reel_labels?: string[];
}

/** Generate the concept-page content object for a prospect from their Call-1 transcript. */
export async function generateConceptContent(p: EmailProspect, transcript: string, reelCount = 3): Promise<ConceptContent> {
  return generateConceptContentFor(sourceFromProspect(p), transcript, reelCount);
}

/**
 * The real generator.
 *
 * `blueprint` is the Brand Blueprint markdown when one exists (lib/prospect-assets.ts). When it does,
 * it becomes the PRIMARY input and the page presents thinking that already happened — which is the
 * point of building the assets first. Without one the page falls back to writing from the transcript
 * alone, which works but is shallower.
 */
export async function generateConceptContentFor(
  s: ConceptSource,
  transcript: string,
  reelCount = 3,
  blueprint?: string | null
): Promise<ConceptContent> {
  const p = {
    full_name: s.full_name, company: s.company, title: null as string | null,
    website: s.website, company_domain: null as string | null,
  };
  const lang: "sv" | "en" = s.language === "sv" ? "sv" : "en";
  const first = (s.full_name ?? "").trim().split(/\s+/)[0] || (s.full_name ?? "");
  const co = s.company ?? s.full_name ?? "your brand";
  const accent = s.accent || "#2E9E6B";
  const ch = CHROME[lang];

  const prompt =
`You write a personalized "custom concept" one-page sales site for Adam Bjöörn (Bjoorn Ventures, short-form content agency). This is shown to a founder on the SECOND call, after Adam already did a recorded interview/discovery call with them and made clips. Model: Alessandro's Abelify page. Tone: confident, editorial, specific to THEM. NEVER write "this isn't a pitch / no strings / no pressure" — confident, not defensive. Language: ${lang === "sv" ? "SWEDISH" : "ENGLISH"}.

# Adam's offer / voice
${messageContext().slice(0, 4000)}

# The prospect
Name: ${p.full_name} · Company: ${co} · Role: ${p.title ?? "?"} · Site: ${p.website ?? "?"}

${blueprint ? `# THEIR BRAND BLUEPRINT — this is the primary source
The strategy below was already written for them. The page PRESENTS this thinking; it does not invent
new strategy. Pull the narrative, the USPs, the pillars, the phases and the timeline from here, and
compress them into page copy. Where the blueprint and the transcript disagree, the blueprint wins.

${blueprint.slice(0, 30000)}
` : ""}
# The Call-1 transcript (their REAL words — pull the pains, goals, gap from HERE)
${transcript ? transcript.slice(0, 30000) : "(no transcript found — write plausible, specific copy for their niche instead)"}

Write the page copy. In headlines, wrap ONE emphasis word in *asterisks* (renders as serif italic).
Return ONLY this JSON:
{
 "hero_headline": "big statement about their potential, ~8-12 words, one *word* emphasized",
 "hero_sub": "2-3 sentences: this shows why they sell under their value today, what Adam already built, and where it goes",
 "situation_title": "'Sound familiar?' style question headline",
 "situation_intro": "1 sentence",
 "pains": [{"title":"...","body":"..."}]  (exactly 4, pulled from the transcript — their real situation),
 "situation_closer": "1 sentence: these are all solvable marketing problems",
 "plan_title": "headline with one *word* emphasized",
 "plan_intro": "1-2 sentences",
 "phases": [{"tag":"short label","title":"...","body":"1 sentence"}]  (exactly 4: foundation → build → run → quarter),
 "vision": "one-line vision headline with one *word* emphasized",
 "work_intro": "2-3 sentences introducing the clips made from your call",
 "deliver_title": "headline with one *word* emphasized",
 "deliver_body": "1-2 sentences",
 "bullets": ["...", "...", "...", "..."]  (4 concrete deliverables),
 "reel_labels": ["${first} × ${co} #1 · ...", "...", "..."]  (${reelCount} short clip labels)
}${JSON_CONTRACT}`;

  let g: RawConcept = {};
  try { g = extractJson<RawConcept>(await runClaude({ prompt, noMcp: true, timeoutMs: 120_000 })); } catch { g = {}; }

  const pains = (g.pains ?? []).slice(0, 4).map((x) => ({ title: x.title ?? "", body: x.body ?? "" })).filter((x) => x.title);
  const phases = (g.phases ?? []).slice(0, 4).map((x, i) => ({ n: String(i + 1).padStart(2, "0"), tag: x.tag ?? "", title: x.title ?? "", body: x.body ?? "" })).filter((x) => x.title);
  const labels = (g.reel_labels ?? []).slice(0, reelCount);
  const reels = Array.from({ length: reelCount }, (_, i) => ({ src: `/reels/clip-${i + 1}.mp4`, label: labels[i] || `${first} × ${co} #${i + 1}` }));

  return {
    lang,
    brand: { name: co, accent, forName: first, site: p.website ?? p.company_domain ?? undefined },
    bookingUrl: CAL,
    agency: "Bjoorn Ventures",
    nav: ch.nav,
    hero: {
      badge: lang === "sv" ? `För ${first} · personligt och konfidentiellt` : `For ${first} · personal and confidential`,
      headline: g.hero_headline || (lang === "sv" ? `Du har byggt ${co}. Nu ska rätt människor *se* det.` : `You built ${co}. Now the right people need to *see* it.`),
      sub: g.hero_sub || "",
      ctaPrimary: ch.ctaPrimary, ctaSecondary: ch.ctaSecondary,
    },
    overview: { eyebrow: ch.eyebrows.overview, title: lang === "sv" ? `Allt vi förberett för ${co}, i fem steg.` : `Everything we prepared for ${co}, in five steps.`, steps: ch.overviewSteps },
    situation: { eyebrow: ch.eyebrows.situation, title: g.situation_title || (lang === "sv" ? "Känner du igen dig?" : "Sound familiar?"), intro: g.situation_intro || "", pains: pains.length ? pains : defaultPains(lang, co), closer: g.situation_closer || "" },
    plan: { eyebrow: ch.eyebrows.plan, title: g.plan_title || (lang === "sv" ? "Först fundamentet. Sedan *räckvidden*." : "First the foundation. Then the *reach*."), intro: g.plan_intro || "", phases: phases.length ? phases : defaultPhases(lang), vision: g.vision || "" },
    work: { eyebrow: ch.eyebrows.work, title: lang === "sv" ? "Vi har redan *byggt*." : "We've already *built*.", intro: g.work_intro || "", reels, note: ch.workNoteReal },
    deliver: { eyebrow: ch.eyebrows.deliver, title: g.deliver_title || (lang === "sv" ? "Vi pratar inte om marknadsföring. Vi har redan *levererat*." : "We don't talk about marketing. We've already *delivered*."), body: g.deliver_body || "", bullets: (g.bullets ?? []).slice(0, 4).filter(Boolean) },
    cta: { title: ch.ctaTitle, sub: lang === "sv" ? `Ett kort samtal där vi går igenom idéerna för ${co} och nästa steg.` : `A short call where we go through the ideas for ${co} and next steps.`, button: ch.ctaButton },
    footer: lang === "sv" ? `Byggt för ${co} av Bjoorn Ventures` : `Built for ${co} by Bjoorn Ventures`,
  };
}

function defaultPains(lang: "sv" | "en", co: string) {
  return lang === "sv"
    ? [{ title: "Ni säljer under ert värde.", body: `Det ni faktiskt gör kommer inte fram.` }, { title: "Content blir aldrig av.", body: "Idén finns, tiden inte." }, { title: "Er story ligger i träda.", body: "Det som bygger förtroende berättas ingenstans." }, { title: "Ni konkurrerar på pris.", body: "Utan varumärke blir allt en förhandling." }]
    : [{ title: "You sell under your value.", body: `What you actually do never comes across.` }, { title: "Content never happens.", body: "The idea is there, the time isn't." }, { title: "Your story lies fallow.", body: "What builds trust is told nowhere." }, { title: "You compete on price.", body: "Without a brand, everything is a negotiation." }];
}
function defaultPhases(lang: "sv" | "en") {
  return lang === "sv"
    ? [{ n: "01", tag: "Fundament", title: "Insamling & röst", body: "Vi samlar material och hittar er ton." }, { n: "02", tag: "Uppbyggnad", title: "Paketera & validera", body: "Profiler, sidor och budskap." }, { n: "03", tag: "Drift", title: "Innehåll i tempo", body: "Kort content varje vecka." }, { n: "04", tag: "Kvartal", title: "Review & utblick", body: "Siffror och nästa våg." }]
    : [{ n: "01", tag: "Foundation", title: "Assets & voice", body: "We gather material and find your tone." }, { n: "02", tag: "Build", title: "Package & validate", body: "Profiles, pages and messaging." }, { n: "03", tag: "Run", title: "Content at pace", body: "Short content every week." }, { n: "04", tag: "Quarter", title: "Review & outlook", body: "Numbers and the next wave." }];
}

/** Serialize the content object into a valid content.ts file. */
export function serializeContent(content: ConceptContent): string {
  return `import type { Content } from "./content-types";\nexport type { Content } from "./content-types";\n\n// Auto-generated by the outreach dashboard from the Call-1 transcript. Edit freely.\nexport const content: Content = ${JSON.stringify(content, null, 2)};\n`;
}

/** Copy the template → concept-<slug>, write content.ts, wire in any staged clips. Returns the dir. */
export function scaffoldConcept(
  p: Pick<ConceptSource, "id" | "company" | "full_name">,
  content: ConceptContent,
  clipFiles: string[]
): string {
  const out = conceptDirFor(p);
  if (!fs.existsSync(TEMPLATE)) throw new Error(`concept template missing at ${TEMPLATE}`);
  // Never blow away a scaffold that's already been edited by hand. The content file is rewritten
  // below either way, so a rebuild refreshes the copy without losing custom sections — that matters
  // because the Clientco page grew sections the template doesn't have.
  fs.cpSync(TEMPLATE, out, {
    recursive: true,
    force: false,
    filter: (src) => !/\/(node_modules|\.next|\.git|out)(\/|$)/.test(src),
  });
  fs.writeFileSync(path.join(out, "lib", "content.ts"), serializeContent(content));
  const reelsDir = path.join(out, "public", "reels");
  fs.mkdirSync(reelsDir, { recursive: true });
  clipFiles.slice(0, content.work.reels.length).forEach((src, i) => {
    try { fs.copyFileSync(src, path.join(reelsDir, `clip-${i + 1}.mp4`)); } catch { /* skip */ }
  });
  return out;
}
