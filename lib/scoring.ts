import { qualifyScore, type Qualification } from "./qualify";
import { runClaude, extractJson, JSON_CONTRACT } from "./claude";
import { scoringContext } from "./templates";
import type { EnrichedLead } from "./enrich";
import type { Lead, ScoreBreakdown } from "./supabase";
import { getSettings } from "./leads";

const DEFAULT_WEIGHTS = {
  social_presence: 18, profile_packaging: 15, buying_power: 15, role: 14,
  company_size: 10, business_model: 10, content_potential: 9, industry_expertise: 9,
} as const;

const CATEGORIES = Object.keys(DEFAULT_WEIGHTS) as (keyof typeof DEFAULT_WEIGHTS)[];

// Stage-1 qualification: a FREE ($0, no Apify) heuristic pre-filter run BEFORE enrichment, so we
// don't pay to deep-score obvious no-fits. Conservative — only drops clear off-ICP titles; anything
// ambiguous passes through to the full rubric. Keeps qualify-before-connect cheap.
const PREFILTER_DROP_RE =
  /\b(student|intern(ship|e)?|trainee|praktik(ant)?|studerande|open to work|#?opentowork|seeking (new|a|work|opportun)|job[- ]?seeker|looking for (work|a new|my next|opportun)|unemployed|arbetssökande|aspiring|assistant|receptionist|talent acquisition|recruiter|rekryter(are|ing)|headhunter|talangförvärv)\b/i;

// DO NOT widen this filter without testing it against the qualified-lead history first.
// Two attempts to catch more here were built, measured and rejected:
//   • An LLM gate on the cached profile: 56% FALSE DROPS on leads the rubric had qualified (it read
//     the ICP sector list as an allowlist and rejected real-estate, M&A and healthcare founders).
//     Constrained to quoted-evidence rules it reached 0% false drops but caught only 8% — not worth
//     a `claude -p` spawn per lead.
//   • A competitor/recruitment regex: across the full history it saved $0.11 and destroyed 3 real
//     leads (e.g. a wealth-management founder at a fund company, caught on "Executive Search" in his
//     headline).
// The lesson: the disqualification reasons that dominate (sector 39%, role 21%) are judgement calls
// that need company data, so they can't be caught cheaply up front. The paid waste is deferred in
// the pipeline instead — see the posts-deferral in scoreBatch, which cuts cost with the SAME rubric
// making the SAME call, and therefore adds no false-drop risk at all.
export function prescoreLead(lead: Lead): { drop: boolean; reason: string } {
  const hay = `${lead.headline ?? ""} ${lead.company ?? ""}`;
  if (PREFILTER_DROP_RE.test(hay)) {
    return { drop: true, reason: "Pre-filter: off-ICP title (student / job-seeker / recruiter / support role)." };
  }
  return { drop: false, reason: "" };
}

export interface ScoreResult {
  total: number;                 // 0–100, weighted
  breakdown: ScoreBreakdown;     // weighted points per category
  raw: Record<string, number>;  // 0–10 per category as returned by the LLM
  disqualified: boolean;
  reason: string;
}

/**
 * Score one enriched lead with the 8-category OPPORTUNITY-weighted rubric.
 * The LLM returns a 0–10 per category (already accounting for inverse categories);
 * weights from settings are applied here so they stay tunable without re-prompting.
 */
export async function scoreLead(lead: Lead, e: EnrichedLead, extra?: CompanyFacts): Promise<ScoreResult> {
  const settings = await getSettings().catch(() => null);
  const weights = { ...DEFAULT_WEIGHTS, ...(settings?.score_weights ?? {}) };

  const prompt = `You are scoring a LinkedIn lead for Adam's done-for-you organic social media service.
Use the ICP/positioning context to judge fit. Score each of the 8 categories 0–10.

Two categories reward OPPORTUNITY, not strength — that is the point of the "your content
underperforms, here's free value" pitch:
- social_presence (THE key signal): Adam's PERFECT prospect posts RELATIVELY OFTEN but gets
  WEAK engagement/reach — clearly committed to content, but it's not working, so his service is
  an ideal fit. Score by the posts/week + engagement signals below:
    10 = posts often (≈weekly or more) with LOW engagement/reach → active but underperforming (PERFECT).
    7  = posts often with solid/strong engagement (committed; some room to scale).
    4  = posts only occasionally / sporadically (weak content habit).
    2  = dormant / essentially never posts (no content habit → poor fit), OR already posting often
         AND crushing engagement (doesn't need help).
- profile_packaging: 10 = no/weak banner + weak photo + vague headline; 2 = already polished.

The other six (higher = better fit):
- buying_power: premium money sector + established + wealthy geo.
- role: Tier-1 owner/founder/C-level = high; marketing buyer = mid; non-decision-maker = low.
- company_size: sweet spot ~5–20 employees; score LOW for >30 (too big) but do NOT disqualify on size alone; a solo company (exactly 1 employee) is a hard disqualifier (below).
- business_model: high-ticket, trust/relationship-sold (where organic social moves sales).
- content_potential: visual/story-rich, showable work.
- industry_expertise: genuine specialist/authority worth amplifying.

HARD DISQUALIFIERS (set disqualified=true, total still computed): not a decision-maker, off-ICP
sector, low-pay/non-English-non-Swedish geography, marketing/media agency, solo company (exactly
1 employee — no team to serve).
⛔ COMPANY SIZE IS NEVER A DISQUALIFIER. A large company (many employees / >30 / enterprise) must
NOT set disqualified=true — it ONLY earns a low company_size score. Never write a disqualified reason
about the company being "too big" / "too large" / "too many employees".

## ICP / positioning context
${scoringContext()}

## Lead
name: ${lead.full_name}
headline: ${e.headline ?? lead.headline ?? "(none)"}
about: ${(e.about ?? "").slice(0, 800)}
followers: ${e.followerCount ?? "?"} | connections: ${e.connectionsCount ?? "?"}
has_photo: ${e.hasPhoto} | has_banner: ${e.hasBanner}
location: ${e.locationText ?? "?"} (${e.countryCode ?? "?"})
company: ${e.currentCompany ?? lead.company ?? "?"}
company_employees: ${e.companyEmployeeCount ?? "?"}
company_industries: ${e.companyIndustries.join(", ") || "?"}
company_website: ${e.companyWebsite ?? "?"}
posting: ${e.postsSkipped
  ? "(NOT FETCHED — the posting history has not been purchased for this pass, either because the lead is already structurally disqualified or because this is the cheap first pass. ABSENCE OF DATA IS NOT ABSENCE OF POSTING: score social_presence 5/neutral and do NOT read this as 'dormant' or hold it against them. Judge the hard disqualifiers (role, sector, agency, solo company) normally — those don't depend on posting.)"
  : `${e.postCount} posts found; ~${e.postsPerWeek ?? "?"} posts/week; most recent ${e.mostRecentPostDaysAgo ?? "?"} days ago; avg engagement ${e.avgEngagement ?? "?"} (LOW engagement + frequent posting = ideal)`}
recent_post_samples: ${e.recentPostSamples.map((s) => `"${s}"`).join(" | ") || "(none)"}

Return JSON: { "scores": { ${CATEGORIES.map((c) => `"${c}": <0-10>`).join(", ")} },
"disqualified": <bool>, "reason": "<one concise sentence>" }${JSON_CONTRACT}`;

  const result = await runClaude({ prompt, noMcp: true });
  const parsed = extractJson<{ scores: Record<string, number>; disqualified: boolean; reason: string }>(result);

  const raw: Record<string, number> = {};
  const breakdown: ScoreBreakdown = {};
  let total = 0;
  // Facts beat judgement for the two categories we actually measure. `null` = we know nothing,
  // so the model's own score stands — see CompanyFacts below.
  const facts: CompanyFacts = {
    headcount: e.companyEmployeeCount ?? null,
    revenueKsek: extra?.revenueKsek ?? null,
    qualification: extra?.qualification ?? null,
  };
  const hardSize = companySizeScore(facts);
  const hardBuying = buyingPowerScore(facts);

  for (const c of CATEGORIES) {
    const override = c === "company_size" ? hardSize : c === "buying_power" ? hardBuying : null;
    const s = override !== null
      ? Math.max(0, Math.min(10, override))
      : Math.max(0, Math.min(10, Number(parsed.scores?.[c] ?? 0)));
    raw[c] = s;
    const w = weights[c] ?? DEFAULT_WEIGHTS[c];
    const pts = (s / 10) * w;
    breakdown[c] = Math.round(pts * 10) / 10;
    total += pts;
  }
  // Adam's rule, enforced in code: company SIZE (too big / too many employees) must NEVER
  // disqualify — it only lowers company_size. The model sometimes ignores the prompt, so if the DQ
  // reason is about size AND carries no OTHER disqualifier, un-disqualify (keep the low score). A
  // solo 1-employee company is a separate, valid disqualifier and stays.
  let disqualified = !!parsed.disqualified;
  const reason = parsed.reason ?? "";
  const sizeDQ = /too (big|large|many)|large (compan|team|org|enterprise|firm)|enterprise|too corporate|too established|\b\d{2,}\s*\+?\s*(employee|people|staff|headcount)|company (is )?too (big|large)|scale too/i.test(reason);
  const otherDQ = /decision[- ]?maker|not the right|off[- ]?icp|wrong (industry|sector|niche)|not.*(industry|niche|icp).*fit|\bagency\b|marketing\/media|solo|\b1[- ]?(employee|person)\b|one[- ]?person|freelanc|student|retired|non[- ]?english|non[- ]?swedish|low[- ]?pay/i.test(reason);
  const isSolo = (e.companyEmployeeCount ?? 0) === 1;
  if (disqualified && sizeDQ && !otherDQ && !isSolo) disqualified = false;

  return { total: Math.round(total), breakdown, raw, disqualified, reason };
}

/**
 * ── DETERMINISTIC OVERRIDES ────────────────────────────────────────────────────────────────────
 *
 * Two of the eleven categories are questions of fact, not judgement, and the model has been
 * guessing at both from a self-written LinkedIn headline. `lib/scoring.ts` said so itself: "the
 * disqualification reasons that dominate (sector 39%, role 21%) are judgement calls that need
 * company data". We now have that data — headcount from the search filter, revenue from the
 * registry, and a read of the company's own homepage — so these two are scored from it.
 *
 * The pattern is the one `lib/brand-scoring.ts` already proves: scraped facts win over model
 * judgement per category, and `null` HANDS THE CATEGORY BACK to the model rather than faking a
 * zero. A company we know nothing about must not be scored as if we know it is bad.
 */
export interface CompanyFacts {
  /** Verified employee count, if any source gave us one. */
  headcount?: number | null;
  /** Registry revenue in kSEK (Allabolag), if the company is Swedish and was found. */
  revenueKsek?: number | null;
  /** The free homepage qualification, when one has been run. */
  qualification?: Qualification | null;
}

/**
 * Company size, 0-10. Adam's band, unchanged: the sweet spot is ~5-20 people, above 30 the
 * gatekeepers appear, and a solo company scores near zero WITHOUT disqualifying (the DQ for solo
 * is applied separately, above). Falls back to the homepage read when no number is known.
 */
export function companySizeScore(f: CompanyFacts): number | null {
  const n = f.headcount ?? null;
  if (n !== null && n > 0) {
    if (n === 1) return 0;
    if (n <= 4) return 4;
    if (n <= 20) return 10;   // owner-led and reachable — the profile behind every booked call
    if (n <= 50) return 8;
    if (n <= 200) return 5;
    if (n <= 500) return 3;
    return 1;
  }
  const t = f.qualification?.team;
  if (!t || t === "unclear") return null;   // unknown ≠ bad; the model keeps this one
  return t === "solo" ? 0 : t === "small" ? 6 : 8;
}

/**
 * Buying power, 0-10. Verified revenue outranks everything; headcount is the proxy when there is
 * no registry row (most non-Swedish companies); the homepage's buying signals are the last resort.
 *
 * The revenue band is the one already tuned in `lib/brand-registry.ts` — 10-200 MSEK is where a
 * company can sign a five-figure engagement without a procurement process.
 */
export function buyingPowerScore(f: CompanyFacts): number | null {
  const rev = f.revenueKsek ?? null;
  if (rev !== null && rev > 0) {
    const msek = rev / 1000;
    if (msek < 2) return 2;
    if (msek < 10) return 6;
    if (msek <= 200) return 10;  // the band brand-registry already targets
    return 7;                    // bigger still has money, but procurement gets in the way
  }
  const n = f.headcount ?? null;
  if (n !== null && n > 0) {
    if (n === 1) return 1;
    if (n <= 4) return 4;
    if (n <= 200) return 8;
    return 7;
  }
  const q = f.qualification;
  if (!q) return null;
  const s = qualifyScore(q);
  return s;   // already null when the qualification says nothing
}
