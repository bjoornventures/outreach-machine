// Cold email copy for the BRAND segment.
//
// Different reader, different offer, different rules from lib/email-copy.ts:
//
//   Service funnel  → a 55-year-old broker who does NOT believe social media matters. Every idea
//                     has to be translated into "more customers ring you". Marketing words banned.
//   Brand funnel    → a marketing decision-maker at a product brand. They already believe in
//                     marketing; it is literally their job. Explaining that content matters insults
//                     them. What they don't have is CAPACITY — assets, in volume, on time.
//
// So the vocabulary ban inverts: "kampanj", "produktion", "material", "lansering", "sortiment" are
// now the correct words, and the thing to avoid is agency-pitch language.
//
// TWO LOCKED CONSTRAINTS, both from the plan:
//   1. LEAD ON VOLUME, NOT COST SAVING. "We replace your photoshoot budget" prices Adam against a
//      photographer's day rate. "30 campaign assets a month instead of two shoots a year" prices
//      him against a marketing retainer. Cost may appear as the reason it's affordable — never as
//      the headline, and never in email 1.
//   2. PROOF LANDS ON TOUCH 2, NOT TOUCH 1. Adam chose second-touch personalisation to keep AI
//      credit spend under $100/mo. Email 1 makes the offer with no link; email 2 carries the
//      portfolio URL. Per-brand image generation happens only after a reply.

import { runClaude, extractJson, JSON_CONTRACT } from "./claude";
import { OPTOUT, emailTotalSteps, BRAND_EMAIL_GAPS } from "./email-sequence";
import { fetchSite } from "./email-callprep";
import { pickBrandAngle, variantFor } from "./brand-angles";
import { signalSentence, type BrandSignals } from "./brand-signals";
import { validateSteps, describeViolations } from "./email-validate";
import type { EmailProspect, EmailGenerated, EmailLanguage } from "./email-types";

const N_STEPS = emailTotalSteps(BRAND_EMAIL_GAPS); // 3

/** Where the spec portfolio lives. Set BRAND_PORTFOLIO_URL once the page is deployed. */
export function portfolioUrl(): string | null {
  return process.env.BRAND_PORTFOLIO_URL?.trim() || null;
}

// The offer, as one sentence, in Adam's register. Concrete deliverable, no adjectives doing sales
// work. "Ser ut" not "skulle kunna se ut" — he is offering to show, not to speculate.
const OFFER: Record<EmailLanguage, string> = {
  sv: "Jag kan göra tre kampanjbilder på en av era produkter så ni ser hur det ser ut.",
  en: "I can make three campaign images of one of your products so you can see how it looks.",
};

const ASK: Record<EmailLanguage, string> = {
  sv: "Vill du se dem?",
  en: "Want to see them?",
};

// The fallback's turn beat. Deliberately a truth about the CATEGORY, never a claim about them —
// the fallback fires when the model is unavailable, so it has no site copy to ground a specific
// observation in, and a confidently wrong observation is worse than a general one.
const TURN: Record<EmailLanguage, string> = {
  sv: "Det mesta ett varumärke vill visa hinner aldrig fotograferas.",
  en: "Most of what a brand wants to show never gets photographed.",
};

const CTA2: Record<EmailLanguage, string> = {
  sv: "Säg till om du vill ha tre på er produkt.",
  en: "Say the word if you want three of your own product.",
};

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Swedish ONLY for companies actually based in Sweden — everything else gets English.
 *
 * ⚠ DO NOT trust `country` on the brand segment. The Ad Library seeds it from the country the ADS
 * RAN IN, not where the company is, so on 2026-08-18 it stamped "SE" on Passenger Clothing (UK),
 * Company 2A44 (.co.uk), Company 5543 (US), Company 0141 (.dk) and Atelier Choux (Paris) —
 * and all 26 brand sequences went out written in Swedish. A Swedish email to a UK brand dies on
 * line one, so the signals below are ordered by how hard they are to fake.
 *
 * Note Denmark/Norway/Finland resolve to ENGLISH: Adam writes Swedish and English, and a Danish
 * brand is not a Swedish-speaking one.
 */
export function brandLanguage(
  p: Pick<EmailProspect, "country" | "company_domain" | "website" | "email" | "location" | "registry" | "source">
): EmailLanguage {
  // 1. An Allabolag record is proof of a Swedish-registered company. Nothing beats it.
  if (p.registry) return "sv";

  // 2. A .se domain (site or email address) is registrant-verified and effectively unfakeable.
  const hosts = [p.company_domain, p.website, (p.email ?? "").split("@")[1]]
    .filter((x): x is string => !!x)
    .map((x) => x.toLowerCase());
  if (hosts.some((h) => /(^|\.)se$|\.se(\/|$|:)/.test(h.replace(/^https?:\/\//, "").split("/")[0]))) return "sv";

  // 3. A non-Swedish ccTLD is a positive signal it is NOT Swedish, whatever `country` claims.
  if (hosts.some((h) => /\.(uk|co\.uk|dk|no|fi|de|fr|nl|at|es|it|pl|us|ca|au|nz)$/.test(h.split("/")[0]))) return "en";

  // 4. Google Maps searched an actual Swedish city, so its location is real (unlike the Ad Library's).
  if (p.source === "gmaps" && /stockholm|göteborg|gothenburg|malmö|malmo|uppsala|sverige|sweden/i.test(p.location ?? "")) {
    return "sv";
  }

  // 5. Default to English. Getting it wrong this way is survivable; the reverse is not.
  return "en";
}

function guessLanguage(p: EmailProspect): EmailLanguage {
  return brandLanguage(p);
}

/** Same deterministic repair as the service generator: a body with no blank lines gets one per sentence. */
function ensureParagraphs(body: string): string {
  const text = body.replace(/\r/g, "").trim();
  if (/\n\s*\n/.test(text)) return text;
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const out: string[] = [];
  for (const line of lines) {
    if (/^[/—-]\s*Adam/i.test(line)) { out.push(line); continue; }
    const parts = line.match(/[^.!?]+[.!?]*\s*/g) ?? [line];
    for (const s of parts) { const t = s.trim(); if (t) out.push(t); }
  }
  return out.join("\n\n");
}

function brandBlock(p: EmailProspect): string {
  return [
    p.company && `Brand: ${p.company}`,
    p.full_name && `Contact: ${p.full_name}`,
    p.title && `Role: ${p.title}`,
    p.industry && `Category: ${p.industry}`,
    (p.website || p.company_domain) && `Website: ${p.website || p.company_domain}`,
    p.location && `Location: ${p.location}`,
    p.instagram_handle && `Instagram: @${p.instagram_handle}`,
  ].filter(Boolean).join("\n");
}

/** Deterministic backbone — used when the model is unavailable, and as the per-step fallback. */
export function brandFallbackSteps(
  lang: EmailLanguage, hook: string, subject: string, e2: string
): { subject: string; body: string }[] {
  const link = portfolioUrl();
  const sign = lang === "sv" ? "/Adam" : "— Adam";
  const re = `Re: ${subject}`;
  const seeIt = lang === "sv"
    ? (link ? `Så här ser det ut för fyra andra nordiska varumärken: ${link}` : "Jag har gjort samma sak för fyra andra nordiska varumärken.")
    : (link ? `Here's what it looks like for four other Nordic brands: ${link}` : "I've done the same for four other Nordic brands.");

  return [
    {
      // No opt-out line here: composeStep() appends it at SEND time on step 1. Baking it in would
      // put it after the sign-off, so /Adam is no longer the last line — which is exactly the
      // "unsigned cold email" shape the validator exists to catch.
      subject,
      body: `${hook}\n\n${TURN[lang]}\n\n${OFFER[lang]}\n\n${ASK[lang]}\n\n${sign}`,
    },
    {
      subject: re,
      body: `${e2}\n\n${seeIt}\n\n${CTA2[lang]}\n\n${sign}`,
    },
    {
      subject: re,
      body: lang === "sv"
        ? `Sista mejlet från mig.\n\nJag vill visa hur era produkter ser ut när de får riktiga kampanjbilder, utan att ni bokar en fotografering.\n\nAllt jag behöver är ett ja eller nej.\n\n${sign}`
        : `Last email from me.\n\nI want to show you what your products look like with real campaign imagery, without booking a shoot.\n\nAll I need is a yes or no.\n\n${sign}`,
    },
  ];
}

export async function generateBrandCopy(p: EmailProspect): Promise<EmailGenerated> {
  const lang = guessLanguage(p);
  const angle = pickBrandAngle(p.industry, p.email || p.id);
  const v = variantFor(angle, lang);
  const link = portfolioUrl();

  const signals = (p.signals as unknown as BrandSignals) ?? null;
  const factLine = signalSentence(signals, lang);

  const fb = brandFallbackSteps(lang, v.preview, v.subject, v.e2);
  const base: EmailGenerated = {
    value_snippet: v.preview,
    language: lang,
    steps: fb,
    generated_at: new Date().toISOString(),
  };

  // Ground beat 2 in their real site copy. Without it the model invents a plausible-sounding
  // observation, and a wrong observation reads exactly as confident as a right one.
  const { text: site } = await fetchSite(p.website || p.company_domain);

  const prompt =
`You write cold outreach for Adam Bjöörn (Bjoorn Ventures). His offer to BRANDS: AI-produced campaign visuals — product, lifestyle, editorial — made in the brand's own visual identity, plus organic distribution of that output. It removes the photoshoot from the critical path, and nobody from the company has to appear on camera.

# The prospect
${brandBlock(p)}

# Their website copy (ground your specifics in THIS — do not go beyond it)
${site ? site.slice(0, 3000) : "(site unreachable — see the no-evidence rule below)"}

${factLine ? `# Their real Instagram numbers (scraped, TRUE — you may use these)\n${factLine}\n` : "# No Instagram data was scraped — do NOT assert anything about their social accounts.\n"}

# WHO IS READING THIS — the single most important constraint
A marketing lead, brand manager, or a founder who still runs marketing, at a Nordic product brand. **They already believe marketing matters — it is their job.** Explaining that video works, that content drives sales, or that they should post more is condescending and gets you deleted. They are not short of belief. They are short of MATERIAL: every campaign waits on a shoot, the channels eat more than production can make, and half the range never gets photographed at all.

Write to a competent peer with a capacity problem, not to a sceptic who needs converting.

**BANNED — agency-pitch language:** "ta er till nästa nivå", "skräddarsydd", "helhetslösning", "vi hjälper varumärken att", "boosta", "maximera", "driva tillväxt", "engagemang" as a goal, "storytelling", "brand awareness", "synlighet", "kraften i", "i dagens digitala landskap", "game changer", "unlock", "elevate", "leverage", "seamless", "tailored", "cutting-edge", "next level". Also banned: any sentence beginning "Vi på Bjoorn Ventures" / "At Bjoorn Ventures we".

**BANNED — the AI angle as a headline.** Never open on "med AI kan ni…", "AI-genererade bilder", "the power of AI". AI is HOW it's made, not what they buy. It may appear once, plainly, as a method — never as the promise.

**BANNED — cost saving as the pitch.** Never lead with saving money, replacing the photographer, cutting the budget, "utan att betala för studio", "cheaper than a photoshoot", or any price comparison. It prices Adam against a day rate. Volume and speed are the promise; cost is allowed to be *implied* by not needing a studio, never stated as the benefit. **Email 1 must not mention money at all.**

# THE STANDARD — copy the SHAPE and REGISTER, not the content
Every block is ONE thought. Short sentences. No block runs past three lines. Dry — no adjectives doing sales work, no enthusiasm, no hedging ("säkert", "kanske", "faktiskt"). It never argues for its own value; it names a constraint and offers something concrete.

# THE ANGLE FOR THIS PROSPECT — use it, do not invent another one
Subject line (use EXACTLY, do not reword): ${v.subject}
First line of the body (use EXACTLY, verbatim, as the opening line): ${v.preview}
The constraint they actually live inside: ${angle.fear}

Beats 2 and 3 must stay on THAT constraint. Do not drift to a softer or more general version of it.

# THE SUBJECT + FIRST LINE ARE ONE UNIT
Plain-text email, so the inbox shows the subject and then the first line of the body as preview, side by side.
- **NO GREETING.** Never "Hej <name>," / "Hi <name>," — the greeting would become the preview text and waste the most valuable line in the email.
- The subject and first line are given above and are FIXED. Do not reword either.

# Write a 3-email sequence in ${lang === "sv" ? "SWEDISH" : "ENGLISH"}

## Email 1 — 50-70 WORDS, HARD CEILING 70. No link. No numbers about their account unless supplied above.
Beats, in order:
1. **The hook line** — exactly the first line given above.
2. **The turn.** One or two lines making that constraint specific to THIS brand, using their website copy. What it costs them in practice.
   **STRUCTURAL RULE for this beat — check it before you return:** no sentence may have "ni / era / ert / you / your / <their brand name>" as the subject of a claim about pictures, photography, assets or what has been shot. You may name their products, ranges and categories freely; you may state what is true of the CATEGORY; you may ask a question. You may not describe the state of their pictures. If your sentence would need a photo audit to verify, rewrite it as a question. ${factLine ? "You may use the scraped Instagram numbers here, plainly, without comment or judgement." : "You have no social data — do not assert anything about their accounts."}
3. **The offer — use this sentence EXACTLY, verbatim:** "${OFFER[lang]}"
4. **The ask, exactly:** "${ASK[lang]}"
Sign "${lang === "sv" ? "/Adam" : "— Adam"}". No link, no attachment, no P.S.

## Email 2 (day 3) — 40-60 words. THREE BLOCKS. This is where the proof lands.
**Block 1 — use this line EXACTLY, verbatim, as the opening line:** ${v.e2}
**Block 2 — the proof.** ${link
  ? `One short line, then the link on its own line, exactly: ${link}\nDescribe it as work done for other Nordic brands. Do NOT claim they are clients — say what it is: campaign images made for real brands.`
  : `One short line describing that Adam has produced this for other Nordic brands. There is NO link available — do not invent a URL.`}
**Block 3 — the CTA, always present, exactly:** "${CTA2[lang]}"
Email 2's only job is to twist the constraint once from a different side, then show the work. It is not a summary and not a second pitch.

## Email 3 (day 12) — max 70 words. The last email.
Beats: (1) "${lang === "sv" ? "Sista mejlet från mig." : "Last email from me."}" — flat, no apology, no "I don't want to be pushy". (2) Restate concretely what they are passing on, in the PRESENT tense ("Jag vill visa…", never "Jag ville visa…"). (3) Close with EXACTLY this line and nothing after it before the signature: "${lang === "sv" ? "Allt jag behöver är ett ja eller nej." : "All I need is a yes or no."}"
**NO COMPETITOR LINE.** Never "andra varumärken gör redan det här" or any variant — unverifiable, and "sista mejlet" already carries the urgency. No fake scarcity, no invented deadline, no expiring offer.

# RULES — violating any of these ruins the email
- **NEVER INVENT FACTS.** No follower counts, view counts, revenue, awards, client names, campaign names, or product names unless they appear in the website copy or the scraped numbers above.
- **YOU CANNOT SEE THEIR INSTAGRAM${factLine ? " BEYOND THE THREE NUMBERS GIVEN ABOVE" : ""}.** Never describe their feed, their photography, their posting habits, or what their content looks like. Never "era bilder är alla på vit bakgrund", never "ni postar sällan". They know exactly what they have; one wrong detail and the whole email reads as a bot.
- **NEVER CRITICISE THEIR CURRENT WORK.** They chose that photographer and approved those images. Frame everything as capacity — what they can't get to — never as quality. "Det som aldrig hinner fotograferas" is right; "era produktbilder håller inte" is fatal.
- **NEVER ASSERT THE STATE OF THEIR EXISTING IMAGERY.** You can see their website and (sometimes) three Instagram numbers. You CANNOT see their asset library, their photo budget, or which products have been shot. Never claim what they do or don't have.

> RIGHT: "Det mesta ett varumärke vill visa hinner aldrig fotograferas." (true of the category)
> RIGHT: "Vad händer med de produkter som aldrig hinner fotograferas?" (a question — cannot be wrong)
> WRONG: "De flesta av era plagg får aldrig en egen kampanjbild, bara en packshot."
> WRONG: "Halva ert sortiment saknar bilder."
> WRONG: "Your shelf still runs on stills built for a catalogue."

The wrong versions are guesses dressed as facts. If one of them is wrong — and you have no way to know — the entire email reads as a bot and the brand is gone permanently. You may name their range, their products and their categories from the website copy; you may NOT characterise the pictures of them.
- **HOW TO POINT AT A GAP WITHOUT ASSERTING ONE:** phrase it as a question, or as a truth about the category.
- **CONFIDENT, NOT DEFENSIVE.** Never "this isn't a pitch", "no strings", "no pressure", "helt gratis", "utan förpliktelser", "jag vill inte vara påträngande" or any variant. Never announce what it isn't.
- **NO CREDIBILITY CLAIMS.** Never cite client results, revenue, view counts, or a mentor's name. ${link ? "The portfolio link in email 2 is the only proof, and it is described as work, not as clients." : "There is no proof asset available — the email runs on the offer alone."}
- **THE IMAGES DO NOT EXIST YET.** Always future or conditional — "Jag kan göra…", "I can make…". NEVER "jag har gjort tre bilder på er produkt" / "the images are ready". It is a lie and it contradicts the ask in the same email.
- **NO SPAM-TRIGGER WORDS:** garanterat/guaranteed, exklusiv/exclusive, revolutionerande, "helt gratis", "bäst i Sverige", "#1", "riskfritt", ALL CAPS words, multiple exclamation marks.
- **FORMATTING: blank line between every beat.** 4-5 short paragraphs separated by \\n\\n, never one running block.
- Subjects: lowercase, max 45 chars, no hype, no emojis. Follow-ups reuse "Re: <same subject>" so the thread stays one conversation.
- Plain human ${lang === "sv" ? "Swedish — natural, spoken, not translated-from-English" : "English"}. Short sentences. One idea per line.
- **3rd-5th grade reading level.** Short words, short sentences. Write like you're talking to one person you respect.

Return ONLY this JSON:
{"language":"${lang}","value_snippet":"<beats 1+2 of email 1>","steps":[{"subject":"...","body":"..."},{"subject":"...","body":"..."},{"subject":"...","body":"..."}]}${JSON_CONTRACT}`;

  // Generate, validate, give the model ONE chance to fix its own violations. Reading one good
  // sample says nothing about the next hundred — the rules have to be enforced per email.
  const protectedLines = new Set([v.preview, v.e2, OFFER[lang], ASK[lang], CTA2[lang]]);
  // Brand rules: the portfolio link is legitimate on email 2 only, and email 1 must carry the exact
  // offer + ask sentences rather than the service segment's "I've been through your presence" line.
  const vopts = {
    profile: "brand" as const,
    linkAllowedOnStep: link ? 2 : undefined,
    requiredInStep1: [
      { pattern: new RegExp(escapeRe(OFFER[lang]), "i"), rule: "missing the exact offer sentence" },
      { pattern: new RegExp(escapeRe(ASK[lang]), "i"), rule: "missing the exact ask" },
    ],
  };
  let raw = "";
  try {
    raw = await runClaude({ prompt, noMcp: true, timeoutMs: 90_000 });
    const check = extractJson<{ steps?: { subject?: string; body?: string }[] }>(raw);
    const checkSteps = (check.steps ?? []).map((x, i) => ({
      subject: (x.subject ?? fb[i]?.subject ?? "").trim(),
      body: ensureParagraphs(x.body ?? fb[i]?.body ?? ""),
    }));
    if (checkSteps.length === N_STEPS) {
      const violations = validateSteps(checkSteps, lang, protectedLines, vopts);
      if (violations.length) {
        const retry = `${prompt}\n\n# YOUR PREVIOUS ATTEMPT BROKE THESE RULES — fix every one, change nothing else\n${describeViolations(violations)}`;
        raw = await runClaude({ prompt: retry, noMcp: true, timeoutMs: 90_000 });
      }
    }
  } catch { /* fall through to the parse below, which falls back to the template */ }

  try {
    const parsed = extractJson<{ language?: string; value_snippet?: string; steps?: { subject?: string; body?: string }[] }>(raw);
    const outLang: EmailLanguage = parsed.language === "sv" || parsed.language === "en" ? parsed.language : lang;
    const hook = (parsed.value_snippet ?? "").trim();
    const aiSteps = (parsed.steps ?? []).slice(0, N_STEPS).map((s, i) => ({
      subject: (s.subject ?? fb[i].subject).trim(),
      body: ensureParagraphs(s.body ?? fb[i].body),
    }));
    const stepsValid = aiSteps.length === N_STEPS && aiSteps.every((s) => s.subject && s.body.length > 15);
    if (hook.length > 15 || stepsValid) {
      const finalHook = hook.length > 15 ? hook : base.value_snippet;
      const finalSteps = stepsValid ? aiSteps : fb;
      const remaining = validateSteps(finalSteps, outLang, protectedLines, vopts);
      return {
        value_snippet: finalHook,
        warnings: remaining.length ? remaining.map((r) => `email ${r.step}: ${r.rule}`) : undefined,
        language: outLang,
        steps: finalSteps,
        model: "sonnet",
        generated_at: new Date().toISOString(),
      };
    }
  } catch { /* fall through to deterministic copy */ }

  return base;
}

// NOTE: sending reuses composeStep() from email-copy.ts unchanged — it appends the same opt-out and
// the same byte-identical signature, and both segments share OPTOUT/SIGNATURE. A second compose
// path would be one more place for the signature to drift.
