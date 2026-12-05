// Rule enforcement for generated email copy.
//
// Reading one good example proves nothing about the other 469. Every rule below exists because the
// model actually broke it during the 2026-08-04 build: it asserted what was on a prospect's Instagram
// (twice), claimed the video was already recorded, returned bodies as one unbroken block, drifted off
// the assigned angle, and wrote 114-word emails against a 70-word ceiling. A violation is invisible in
// a spot check and obvious to the recipient.
//
// Used by generateEmailCopy: violations trigger ONE regeneration with the failures fed back; anything
// still failing is kept but flagged on `warnings` so the dashboard can mark it for a human read.

import type { EmailLanguage } from "./email-types";

export interface StepLimits { minWords: number; maxWords: number }

/** Per-step word budgets. E2 is deliberately the shortest — it twists the knife once and stops. */
export const STEP_LIMITS: StepLimits[] = [
  { minWords: 40, maxWords: 75 }, // E1 — the fear + the offer
  { minWords: 22, maxWords: 50 }, // E2 — one new consequence, nothing else
  { minWords: 30, maxWords: 75 }, // E3 — the close
];

/**
 * Brand E2 carries the portfolio link plus a CTA, so it needs a little more room than the service
 * version, which carries nothing but one sentence.
 */
export const BRAND_STEP_LIMITS: StepLimits[] = [
  // E1's floor is lower than the service segment's 40. The brand E1 is hook + one fixed offer
  // sentence + one fixed ask, and the deterministic fallback lands at ~33 words by design — the
  // floor is here to catch a model returning a stub, not to pad honest copy. The prompt still
  // asks for 50-70.
  { minWords: 30, maxWords: 75 },
  { minWords: 22, maxWords: 60 }, // E2 carries the portfolio link + CTA, so a little more room
  // E3's floor is 25, not the service segment's 30: the brand close is three flat beats and lands
  // at ~28 words when it's good. Flagging good terse copy would train Adam to ignore warnings, and
  // the warnings are the only thing standing between him and a confidently wrong email.
  { minWords: 25, maxWords: 75 },
];

export const MAX_PREVIEW_CHARS = 90;
export const MAX_SUBJECT_CHARS = 45;

/** Phrases that must never appear in EITHER segment. Matched case-insensitively. */
const BANNED_UNIVERSAL: { pattern: RegExp; why: string }[] = [
  // Defensive disclaimers — Adam's standing rule: never announce what it isn't.
  { pattern: /inte vara påträngande|utan att du behöver|förutsättningslös|inga krav|inget sälj|gratis såklart|utan risk|riskfritt|no strings|no pressure|no obligation/i,
    why: "defensive disclaimer (announces what it isn't)" },
  // Claiming the video exists — a lie he'd have to manage from message one.
  { pattern: /jag har spelat in|videon är klar|har gjort en (kort )?video|i've (already )?recorded|the video is ready/i,
    why: "claims the video already exists" },
  // Past tense in the close reads as withdrawing before they've answered.
  { pattern: /jag ville visa|jag ville bara|i wanted to show/i, why: "past tense — reads as retreating; use 'jag vill'" },
  // Spam triggers on a 3-week-old cold domain.
  { pattern: /garanterat|garanterar|exklusiv|hemlig(a|t)?\b|revolutioner|bäst i sverige|100%/i, why: "spam-trigger word" },
  // Announcing the research instead of proving it. Adam's rule: quote their words, attribute them
  // to the industry, never say you read their website.
  { pattern: /ni skriver|det står på er (sajt|hemsida)|står på (er|eran) (sajt|hemsida)|enligt er (sajt|hemsida|webbplats)|sajten säger|på er hemsida står|your site says|it says on your website/i,
    why: "attributes the quote to their website — quote the words, credit the industry" },
  // Unverifiable assertions about what is or isn't on their accounts (recurred twice).
  { pattern: /syns (knappt|ingenstans|inte)|bara en följ-knapp|ni är osynliga|ni postar (sällan|aldrig)|ert flöde är/i,
    why: "asserts something about their accounts that can't be verified" },
];

/** Service segment only: this reader doesn't believe social media matters, so its words are noise. */
const BANNED_SERVICE: { pattern: RegExp; why: string }[] = [
  // NOTE: "digital närvaro" is deliberately allowed, and bare "engagemang" was removed — in Swedish
  // it ordinarily means dedication/commitment, so it fired on a prospect's own quoted site copy
  // ("Hundraprocentigt engagemang") rather than on jargon.
  { pattern: /\breels?\b|\bcontent\b|engagemangsgrad|algoritm|personligt varumärke|storytelling|viralt|organiskt|räckvidd|synas online|marknadsföringsstrategi/i,
    why: "marketing jargon — audience doesn't believe in social media yet" },
];

/**
 * Brand segment only. The inversion: this reader runs marketing for a living, so "kampanj",
 * "produktion", "sortiment" and "lansering" are the CORRECT words and are not banned. What kills
 * the email here is agency-pitch language, leading on AI, or leading on cost.
 */
const BANNED_BRAND: { pattern: RegExp; why: string }[] = [
  { pattern: /nästa nivå|next level|skräddarsydd|helhetslösning|tailored|seamless|cutting.?edge|game.?changer|boosta|maximera|unlock|elevate|leverage|i dagens digitala landskap|kraften i/i,
    why: "agency-pitch language — write like a peer, not a pitch deck" },
  { pattern: /vi på bjöörn|vi på bjoorn|at bjöörn ventures we|at bjoorn ventures we/i,
    why: "opens in your world, not theirs" },
  // AI is HOW it's made, never the promise.
  { pattern: /med ai kan (ni|du)|ai-genererade bilder|the power of ai|kraften i ai|ai-driven/i,
    why: "leads on AI — AI is the method, not the offer" },
  // The locked positioning constraint: volume is the pitch, cost is never the headline.
  { pattern: /billigare än|utan att betala|spara pengar|sparar (ni|du) pengar|halva priset|cheaper than|save money|without paying for|fraction of the cost|kostar mindre än/i,
    why: "leads on cost saving — prices Adam against a day rate; lead on volume" },
  // Never criticise the work they commissioned and approved.
  { pattern: /era (produkt)?bilder (är|håller|ser)|dåliga bilder|bilderna håller inte|your (product )?photos (are|look)|poor quality images/i,
    why: "criticises photography they chose and approved" },
  // Asserting the STATE of their existing imagery. The model bent the no-assertion rule this way on
  // 2 of 3 samples in the first live run ("de flesta får aldrig en egen kampanjbild, bara en
  // packshot", "still runs on stills built for a catalogue"). It is unverifiable — we can see a
  // website and three Instagram numbers, nothing about their asset library — and a confidently
  // wrong claim reads exactly like a right one. Category truths ("det mesta ett varumärke vill visa
  // hinner aldrig fotograferas") stay legal; claims about THIS brand do not.
  // No \b before "bild" — the observed violation was "…får aldrig en egen kampanjbild", where the
  // noun is a compound. Swedish compounds are why a naive word-boundary rule misses the real case.
  { pattern: /\b(de flesta av dem|många av dem|resten av (dem|sortimentet|kollektionen))\b[^.]*\b(får|har)\b[^.]*bild/i,
    why: "asserts the state of their existing imagery — unverifiable" },
  { pattern: /bara (en |ett )?packshot|endast packshots|saknar (kampanj)?bilder|har inga (kampanj)?bilder/i,
    why: "asserts the state of their existing imagery — unverifiable" },
  // `photos?\b` deliberately does NOT match "photographed" — "never gets photographed" as a truth
  // about the category is legal copy and is used in the deterministic fallback.
  { pattern: /(still )?runs on stills|built for a (printed )?catalogue|only (has|have) packshots|never gets? (a )?(campaign )?(images?|photos?|shots?)\b/i,
    why: "asserts the state of their existing imagery — unverifiable" },
  // "riktiga bilder" / "real photography" implies what they already have isn't real. Same class as
  // criticising their photography, and it slipped past the first pass of that rule.
  { pattern: /riktiga bilder|riktig fotografering|real (campaign )?(images|photography)|proper (images|photography)/i,
    why: "implies their existing imagery isn't real — criticises work they approved" },
  // Announcing that it's free. "gratis att titta på" turned up in a live sample: it is the same
  // defensive reflex as "no strings" — it argues the offer is safe instead of letting it be good.
  { pattern: /\bgratis\b|kostnadsfri|utan kostnad|free of charge|\bno cost\b|at no charge/i,
    why: "announces that it's free — defensive; let the offer stand on its own" },
];

/** Allowed only in the final email, where making the reply effortless matters more. */
const YES_NO = /ja eller nej|yes or no/i;

export interface Violation { step: number; rule: string }

export type ValidateProfile = "service" | "brand";

export interface ValidateOptions {
  /** Which segment's rules to apply. Defaults to "service" so existing callers are unaffected. */
  profile?: ValidateProfile;
  /** 1-based step allowed to contain a URL. Brand E2 carries the portfolio link by design. */
  linkAllowedOnStep?: number;
  /** Exact sentences email 1 must contain (the offer + the ask), per segment. */
  requiredInStep1?: { pattern: RegExp; rule: string }[];
}

function words(s: string): number {
  return s.split(/\s+/).filter(Boolean).length;
}

/** The inbox preview is literally the first non-empty line of a plain-text body. */
export function previewLine(body: string): string {
  return body.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
}

export function validateSteps(
  steps: { subject: string; body: string }[],
  lang: EmailLanguage,
  approvedOpeners: Set<string> = new Set(),
  opts: ValidateOptions = {},
): Violation[] {
  const v: Violation[] = [];
  const push = (step: number, rule: string) => v.push({ step, rule });

  const profile = opts.profile ?? "service";
  const banned = [...BANNED_UNIVERSAL, ...(profile === "brand" ? BANNED_BRAND : BANNED_SERVICE)];
  const stepLimits = profile === "brand" ? BRAND_STEP_LIMITS : STEP_LIMITS;

  steps.forEach((s, i) => {
    const n = i + 1;
    const body = s.body ?? "";
    const subject = (s.subject ?? "").replace(/^re:\s*/i, "");
    const preview = previewLine(body);
    const limits = stepLimits[i] ?? stepLimits[0];

    // Length
    const w = words(body);
    if (w > limits.maxWords) push(n, `body is ${w} words, max ${limits.maxWords}`);
    if (w < limits.minWords) push(n, `body is only ${w} words, min ${limits.minWords}`);

    // Subject
    if (subject.length > MAX_SUBJECT_CHARS) push(n, `subject is ${subject.length} chars, max ${MAX_SUBJECT_CHARS}`);
    if (subject !== subject.toLowerCase()) push(n, "subject must be lowercase");

    // Preview / first line
    if (preview.length > MAX_PREVIEW_CHARS) push(n, `first line is ${preview.length} chars, max ${MAX_PREVIEW_CHARS} (it IS the inbox preview)`);
    // Angle-owned opening lines (email 1's preview, email 2's first block) are Adam-approved copy and
    // may legitimately be two short sentences — only flag lines the model wrote itself.
    if (!approvedOpeners.has(preview) && (preview.match(/[.!?]/g) ?? []).length > 1) {
      push(n, "first line must be ONE sentence");
    }
    if (/^(hej|hi|hello|god morgon)\b/i.test(preview)) push(n, "greeting on line 1 wastes the preview");

    // Formatting
    if (!/\n\s*\n/.test(body.trim())) push(n, "body is one block — needs blank lines between beats");

    // Links never belong in a cold touch — except the one step that is designed to carry proof.
    if (/https?:\/\//i.test(body) && n !== opts.linkAllowedOnStep) push(n, "contains a link");

    // Banned phrases
    for (const b of banned) if (b.pattern.test(body)) push(n, b.why);

    // Sign-off. The `lost` angle dropped "/Adam" from emails 2 and 3 in the 2026-08-04 spread —
    // an unsigned cold email reads as automated.
    if (!/(^|\n)\s*(\/Adam|— Adam|- Adam)\s*$/i.test(body.trimEnd())) push(n, "missing the /Adam sign-off");

    // yes/no framing is the close only
    if (YES_NO.test(body) && n !== 3) push(n, "yes/no framing is only allowed in email 3");
  });

  // Required beats. The service segment promises a walkthrough of what it already looked at; the
  // brand segment promises three campaign images — different sentences, so the caller supplies them.
  const e1 = steps[0]?.body ?? "";
  const required = opts.requiredInStep1 ?? [
    { pattern: /gått igenom|been through/i, rule: "missing the 'I've already looked' line" },
    { pattern: lang === "sv" ? /vill du ha den\?/i : /want it\?/i, rule: "missing the exact ask" },
  ];
  for (const r of required) if (!r.pattern.test(e1)) push(1, r.rule);

  const e3 = steps[2]?.body ?? "";
  if (!/sista mejlet|sista mailet|last email/i.test(e3)) push(3, "missing the 'last email' opener");
  if (!YES_NO.test(e3)) push(3, "missing the yes/no close");

  // Emails 2 and 3 must not simply re-run email 1's argument.
  const sig = (s: string) => new Set(s.toLowerCase().replace(/[^a-zåäö\s]/g, " ").split(/\s+/).filter((x) => x.length > 5));
  const overlap = (a: Set<string>, b: Set<string>) => {
    const shared = [...a].filter((x) => b.has(x)).length;
    return shared / Math.max(1, Math.min(a.size, b.size));
  };
  if (steps[1] && overlap(sig(e1), sig(steps[1].body)) > 0.5) push(2, "too similar to email 1 — must add a new consequence");
  if (steps[1] && steps[2] && overlap(sig(steps[1].body), sig(e3)) > 0.55) push(3, "too similar to email 2");

  return v;
}

export function describeViolations(v: Violation[]): string {
  return v.map((x) => `- email ${x.step}: ${x.rule}`).join("\n");
}
