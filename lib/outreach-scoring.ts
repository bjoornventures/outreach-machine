// Scoring, on `contacts`. One entry point, three rubrics, one write path.
//
// WHY THIS MODULE EXISTS
//
// There were three scorers, one per table, and each call site had to KNOW which one to call:
// lib/scoring.ts (8 categories, LinkedIn leads), lib/email-scoring.ts (5 categories, email
// prospects) and lib/brand-scoring.ts (7 categories, brands). email-scoring.ts already had to
// hand-dispatch to brand-scoring.ts on `p.segment === "brand"` for exactly this reason, with the
// comment "dispatching here rather than at each call site means anything added later gets the right
// rubric without having to remember to ask". This module finishes that thought: `contact.segment`
// decides, and no caller ever picks a rubric again.
//
// WHAT IT DELIBERATELY DOES NOT DO: rewrite the rubrics.
//
// Every weight, every prompt, every hard disqualifier below is the EXISTING function, called
// through an adapter. Copying three tuned prompts into a fourth file would have produced two
// versions of each rubric within a week — the identical failure that put five cadence engines and
// five copies of the email templates into this codebase in the first place. The rubrics stay where
// they are; this file owns dispatch, tiering and the write.
//
// TWO PROPERTIES THAT MUST SURVIVE, AND DO, BECAUSE THE ADAPTER CARRIES THE RAW COLUMNS:
//
//   ad_spend and buying_power are NOT model judgement. scoreBrand() computes them from
//   `raw.adCount` (Meta Ad Library, paid for) and `registry` (filed Allabolag accounts), and
//   content_gap from `signals` (the scraped Instagram numbers). Those are the three facts the model
//   would otherwise hallucinate and the three the email quotes back at the brand, so the adapter
//   passes all three columns through untouched and the overrides in scoreBrand() still fire.
//
//   A failure scores 50/B, it does not disqualify. In July, 421 of 653 disqualifications were
//   infrastructure failures rather than fit judgements — an outage silently deleted two thirds of a
//   month's pipeline. Both delegated scorers already fall back to a neutral 50; the person rubric
//   does not, so this module catches for it.
//
// ⚠ `score_tier` IS NOT `tier`.
//
// `score_tier` is the A/B/C FIT GRADE this module writes. `contacts.tier` is the LANE
// (standard | high_value) that decides which cadence a contact runs, and it is Adam's to set —
// promoteToHighValue() is the only thing allowed to write it. They were one column on
// email_prospects (`tier` held A/B/C) and separating them is half the reason 0019 exists. Nothing
// in this file may write `tier`; scorePatch() below is the enforcement point.

import { scoreProspect } from "@/lib/email-scoring";
import { scoreBrand } from "@/lib/brand-scoring";
import { scoreLead } from "@/lib/scoring";
import { storedQualification, qualifyCompany } from "@/lib/qualify";
import { ensureAffordability } from "@/lib/affordability";
import { updateContact } from "@/lib/contacts";
import type { Contact } from "@/lib/types";
import type { EmailProspect } from "@/lib/email-types";
import type { Lead } from "@/lib/supabase";
import type { EnrichedLead } from "@/lib/enrich";

export type ScoreTier = "A" | "B" | "C";

export interface ContactScore {
  score: number;
  tier: ScoreTier;
  reason: string;
  breakdown: Record<string, number>;
  /** Carried through from the rubric. Written to `contacts.disqualified`, never to the lane. */
  disqualified: boolean;
}

/**
 * The A/B/C bands, shared by all three rubrics.
 *
 * 70/45 is the split lib/email-scoring.ts and lib/brand-scoring.ts already use. The LinkedIn rubric
 * never had bands of its own — it returned a bare 0-100 and the UI thresholded it — so it inherits
 * these rather than getting invented ones. All three rubrics normalise to 0-100 by construction
 * (0-10 per category × weights summing to 100), so one band table is correct for all of them.
 */
export function tierFor(total: number): ScoreTier {
  if (total >= 70) return "A";
  if (total >= 45) return "B";
  return "C";
}

// ─────────────────────────────────────────────────────────────────────────────
// Adapters
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A contact seen as an EmailProspect.
 *
 * The two delegated rubrics read a known, small subset of the row — the identity fields for the
 * prompt, and raw/signals/registry for the deterministic overrides. The columns line up one-for-one
 * with 0019 (which was modelled on email_prospects), so this is a projection rather than a
 * conversion, and the cast covers only the fields no rubric touches.
 */
function asProspect(c: Contact, segment: "service" | "brand"): EmailProspect {
  return {
    id: c.id,
    email: c.email ?? "",
    full_name: c.full_name,
    first_name: c.first_name,
    last_name: c.last_name,
    title: c.title,
    company: c.company,
    company_domain: c.company_domain,
    website: c.website,
    linkedin_url: c.linkedin_url,
    location: c.location,
    country: c.country,
    language: c.language,
    industry: c.industry,
    source: c.source,
    raw: c.raw,
    segment,
    instagram_handle: c.instagram_handle,
    phone: c.phone,
    signals: c.signals,
    registry: c.registry,
    org_number: c.org_number,
  } as unknown as EmailProspect;
}

/**
 * A contact seen as a Lead + its enrichment bundle, for the 8-category rubric.
 *
 * `profile_snapshot` is where the LinkedIn enrichment lands on a contact, so when a snapshot exists
 * it IS the EnrichedLead and is passed through whole. When it does not, the bundle is synthesised
 * with `postsSkipped: true` — which is not a fudge: the rubric's prompt has an explicit branch for
 * it that says, in as many words, "ABSENCE OF DATA IS NOT ABSENCE OF POSTING: score social_presence
 * 5/neutral and do NOT read this as dormant". The structural disqualifiers (role, sector, agency,
 * solo company) do not depend on posting and are still judged normally. That is exactly the
 * cheap-first-pass case the branch was written for, so an unenriched contact scores the way an
 * unenriched lead already does rather than being penalised for missing data.
 */
function asEnriched(c: Contact): EnrichedLead {
  const snap = c.profile_snapshot as Partial<EnrichedLead> | null;
  return {
    headline: snap?.headline ?? c.headline ?? c.title ?? null,
    about: snap?.about ?? null,
    followerCount: snap?.followerCount ?? null,
    connectionsCount: snap?.connectionsCount ?? null,
    hasPhoto: snap?.hasPhoto ?? false,
    hasBanner: snap?.hasBanner ?? false,
    countryCode: snap?.countryCode ?? c.country ?? null,
    locationText: snap?.locationText ?? c.location ?? null,
    currentCompany: snap?.currentCompany ?? c.company ?? null,
    postCount: snap?.postCount ?? 0,
    mostRecentPostDaysAgo: snap?.mostRecentPostDaysAgo ?? null,
    postsPerWeek: snap?.postsPerWeek ?? null,
    // The one field that changes how the prompt reads. True unless real posting data exists.
    postsSkipped: snap?.postsSkipped ?? (snap?.postCount == null),
    avgEngagement: snap?.avgEngagement ?? null,
    recentPostSamples: snap?.recentPostSamples ?? [],
    companyEmployeeCount: snap?.companyEmployeeCount ?? null,
    companyIndustries: snap?.companyIndustries ?? (c.industry ? [c.industry] : []),
    companyWebsite: snap?.companyWebsite ?? c.website ?? null,
    companyDescription: snap?.companyDescription ?? null,
    companyResolvedBy: snap?.companyResolvedBy ?? null,
    coverUrl: snap?.coverUrl ?? null,
    photoUrl: snap?.photoUrl ?? null,
  } as EnrichedLead;
}

function asLead(c: Contact): Lead {
  return {
    id: c.id,
    full_name: c.full_name ?? "",
    headline: c.headline ?? c.title ?? null,
    company: c.company,
    profile_url: c.linkedin_url,
  } as unknown as Lead;
}

// ─────────────────────────────────────────────────────────────────────────────
// Scoring
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Score one contact and persist the result.
 *
 * The rubric is chosen by `contact.segment` and by nothing else:
 *   brand   → lib/brand-scoring.ts   (7 categories: visual_fit 20, ad_spend 18, content_gap 18,
 *                                     buying_power 15, reachability 12, face_independence 10,
 *                                     brand_maturity 7)
 *   service → lib/email-scoring.ts   (5 categories: decision_maker 24, buying_power 24,
 *                                     business_model 20, content_fit 18, market_fit 14)
 *   person  → lib/scoring.ts         (8 categories: social_presence 18, profile_packaging 15,
 *                                     buying_power 15, role 14, company_size 10, business_model 10,
 *                                     content_potential 9, industry_expertise 9 — tunable from
 *                                     settings.score_weights, which scoreLead() reads itself)
 */
export async function scoreContact(contact: Contact): Promise<ContactScore> {
  // FREE QUALIFICATION FIRST. Read the company's own homepage and decide whether it is a real
  // business before the rubric judges a self-written LinkedIn headline. This is the step that was
  // missing: 0 of 2,482 LinkedIn leads carried a headcount or revenue figure, so "the company was
  // too small" could only ever be discovered after Adam had spent a connect on them.
  //
  // Costs nothing (one fetch + `claude -p`) and runs once per contact — a stored qualification is
  // never recomputed, so re-scoring is free too.
  const c0 = await ensureQualified(contact);

  // FILED ACCOUNTS SECOND. Allabolag revenue + headcount for Swedish companies, cached in
  // `registry_cache` so a company is paid for once ever (migration 0021). This is what turns
  // `buying_power` — 24 of the 100 points in the service rubric — from a model's read of a job
  // title into a fact: lib/scoring.ts and lib/brand-scoring.ts BOTH already prefer a real revenue
  // figure over their own judgement when one is present, and until now one almost never was
  // (11 of 3,334 contacts on 2026-09-08).
  //
  // It runs here rather than at source time on purpose: sourcing is the paid step and this would
  // add an Apify call to every row found, including the ones the rubric is about to throw away.
  // Scoring is already the point where we decide a contact is worth thinking about.
  const c = await ensureAffordability(c0);

  const result = await runRubric(c);
  await updateContact(c.id, scorePatch(c, result));
  return result;
}

/**
 * Run the free qualification if this contact has never had one, persist it on `raw.qualification`,
 * and hand back the contact carrying it. Never throws: a site that times out leaves the contact
 * exactly as it was, and the rubric falls back to model judgement for those two categories.
 */
async function ensureQualified(contact: Contact): Promise<Contact> {
  if (storedQualification(contact)) return contact;
  if (!contact.company && !contact.website && !contact.company_domain) return contact;

  try {
    const { domain, ...q } = await qualifyCompany(contact);
    const raw = { ...((contact.raw ?? {}) as Record<string, unknown>), qualification: q };
    const patch: Record<string, unknown> = { raw };
    // A domain we found for free is worth keeping — it is what the email lane and the banner both
    // need next, and finding it again later would repeat the work.
    if (domain && !contact.company_domain) patch.company_domain = domain;
    await updateContact(contact.id, patch as never);
    return { ...contact, raw, company_domain: (patch.company_domain as string) ?? contact.company_domain } as Contact;
  } catch (e) {
    console.error(`[score] qualification failed for "${contact.company ?? contact.id}": ${e instanceof Error ? e.message : e}`);
    return contact;
  }
}

async function runRubric(contact: Contact): Promise<ContactScore> {
  if (contact.segment === "brand") {
    const r = await scoreBrand(asProspect(contact, "brand"));
    return { score: r.total, tier: r.tier, reason: r.reason, breakdown: r.breakdown, disqualified: r.disqualified };
  }

  if (contact.segment === "person") {
    // scoreLead() throws on a model/parse failure rather than falling back — it was written for a
    // batch runner that logged and moved on. Here a throw would abort a whole batch, and worse, an
    // outage would look like a disqualification. Same neutral 50/B the other two rubrics use.
    try {
      // Facts we actually measured — headcount comes through asEnriched(); revenue and the free
      // homepage read are passed here so the rubric stops guessing at them. See CompanyFacts.
      const reg = (contact.registry ?? {}) as Record<string, unknown>;
      const revenueKsek = typeof reg.revenue_ksek === "number" ? reg.revenue_ksek : null;
      const r = await scoreLead(asLead(contact), asEnriched(contact), {
        revenueKsek,
        qualification: storedQualification(contact),
      });
      return {
        score: r.total,
        tier: tierFor(r.total),
        reason: r.reason,
        breakdown: r.breakdown as Record<string, number>,
        disqualified: r.disqualified,
      };
    } catch {
      return { score: 50, tier: "B", reason: "auto (scorer unavailable)", breakdown: {}, disqualified: false };
    }
  }

  const r = await scoreProspect(asProspect(contact, "service"));
  return { score: r.total, tier: r.tier, reason: r.reason, breakdown: r.breakdown, disqualified: r.disqualified };
}

/**
 * The patch. Explicitly typed as the four score columns plus `disqualified` and `status` so that
 * `tier` cannot be added to it by accident — the lane is not scoring's to touch.
 *
 * `status` only ever ratchets out of the pre-scoring states. A contact who has already replied,
 * booked or bounced keeps that status: re-scoring a booked call must not put them back into the
 * top of the funnel, and the whole sequence engine keys off CLOSED_CONTACT_STATUSES.
 */
function scorePatch(contact: Contact, r: ContactScore): Pick<
  Contact, "score" | "score_tier" | "score_reason" | "score_breakdown" | "disqualified"
> & Partial<Pick<Contact, "status">> {
  const rescorable = contact.status === "new" || contact.status === "enriching";
  return {
    score: r.score,
    score_tier: r.tier,
    score_reason: r.reason,
    score_breakdown: r.breakdown,
    disqualified: r.disqualified,
    ...(rescorable ? { status: "scored" as const } : {}),
  };
}

export interface ScoreBatchResult {
  contact_id: string;
  score?: ContactScore;
  error?: string;
}

/**
 * Score a list of contacts.
 *
 * SEQUENTIAL, on purpose. Each rubric is a `claude -p` spawn (~200 MB), and lib/claude.ts already
 * gates the whole process at two concurrent spawns — fanning out here would only queue behind that
 * gate while holding the memory. A per-contact failure is captured, not thrown: one unparseable
 * model response must not cost the other twenty-nine contacts their scores.
 */
export async function scoreContactBatch(
  contacts: Contact[],
  onProgress?: (done: number, total: number, current: Contact) => void
): Promise<ScoreBatchResult[]> {
  const out: ScoreBatchResult[] = [];
  for (let i = 0; i < contacts.length; i++) {
    const c = contacts[i];
    try {
      out.push({ contact_id: c.id, score: await scoreContact(c) });
    } catch (e) {
      out.push({ contact_id: c.id, error: e instanceof Error ? e.message : String(e) });
    }
    onProgress?.(i + 1, contacts.length, c);
  }
  return out;
}
