// Who is allowed into the day's connection-request queue.
//
// WHY THIS IS A HARD GATE AND NOT A SORT
//
// Every connection request is a LinkedIn profile load, and cumulative profile loads are what has
// restricted this account six times (see lib/limits.ts). The day's allowance is therefore a fixed,
// small budget — 8 → 15 → 25 on the post-restriction ramp. A budget that small cannot be spent on
// "probably fine": whoever is at the top of that list IS the outreach, and everyone below the line
// is not getting contacted today either way. Sorting the unqualified to the bottom still lets them
// in on a slow day. So they are excluded.
//
// WHAT THE EVIDENCE ACTUALLY SAYS (measured 2026-09-03 over the whole LinkedIn lane: 564 requested,
// 520 connected, 41 positive, 7 booked)
//
//   * SCORE IS NOT A QUALIFICATION. Every one of the 41 positives and all 7 bookings came from
//     contacts with NO score and NO score_tier. The 56 scored contacts in the lane have produced
//     zero. That is partly confounded — the scored cohort is newer and has had less time to reply —
//     but "score tier A converts like tier C" was already the finding of the weekly research loop,
//     and at n=56 a zero against an expected ~4.4 is not encouraging. Either way, score is not
//     evidence of fit, so it is not used here, and `byPromise` no longer sorts on it: with
//     `score_tier ?? "Z"` the unscored population — the one that produces every win — sorted LAST.
//
//   * THE WINNERS SHARE A SHAPE. Jarlen capital, Company B5A2, Fintech Capital Sweden, Falk
//     Capital, M&A Advisory, Rai Wealth Management, Grant & Partners, Fairquest Rekrytering,
//     Human Capital, Made for Sales, Strategista, Venture Cup, Connect Sverige. Finance, advisory,
//     consulting, recruiting, sales, property, and the startup ecosystem — businesses where the
//     PERSON'S OWN CREDIBILITY IS THE PRODUCT. That is precisely who a LinkedIn banner and a
//     personal-profile offer is for, so the correlation is a mechanism, not a coincidence.
//     By sector_group where it is populated: professional_services 16.7%, real_estate 12.1%,
//     finance 10.4%, against premium_trades 4.8% and luxury 0/24.
//
//   * SECTOR_GROUP CANNOT BE THE GATE. It is null for 368 of the 380 people in the current pool.
//     The regex below reads company + title instead, which are populated.
//
//   * EVERY WIN IS SWEDISH. 403 of 428 sends and all 41 positives. The English cohort has produced
//     nothing, and the DM template is written in Swedish anyway.
//
//   * BRAND SEGMENT DOES NOT BELONG IN THIS LANE. The banner is a personal-profile asset; a DTC
//     brand's decision-maker is not the buyer for it, and Adam's own position (2026-09-03) is that
//     the brand ICP needs visuals made in their identity, which cannot be templated. 136 of the 380
//     in the pool are segment='brand' — they are held for that lane, not fed to this one.

import type { Affordability } from "@/lib/affordability";
import { organicFit, organicRank, type OrganicFit } from "@/lib/organic-fit";

// The old CREDIBILITY_BUSINESS regex lived here. It asked the wrong question — see the note on
// the gate below — and its Swedish-stem lesson moved with it into lib/organic-fit.ts.

export interface Qualifiable {
  company: string | null;
  title: string | null;
  headline?: string | null;
  language: "sv" | "en" | null;
  segment: string | null;
  linkedin_url: string | null;
  /** Where the row came from. The strongest single predictor in the data — see DEAD_SOURCES. */
  source: string | null;
  /** The rubric's hard stop: a competitor, or not a real business. See lib/outreach-scoring.ts. */
  disqualified?: boolean | null;
  /** Filed Allabolag accounts against Adam's band. Optional — a caller that has not looked it up
   *  yet gets exactly the behaviour it had before affordability existed. */
  affordability?: Affordability | null;
  /** Filed Allabolag record. `industry` is what lib/organic-fit.ts classifies on. */
  registry?: { industry?: string | null } | null;
  /** The sector group that sourced them, or LinkedIn's own industry string. */
  industry?: string | null;
}

/**
 * Sources that have earned a connection request, and the ones that have not.
 *
 * ⚠ PROVENANCE BEATS SHAPE, AND THE FIRST VERSION OF THIS GATE MISSED IT ENTIRELY. It filtered on
 * language, segment and business type and produced a "qualified" queue that was 69/72
 * `apollo_import` — the cold-email list. Adam spotted it by feel ("these are just my old cold email
 * list, but LinkedIn now") before the numbers were run. They said this, over every connect request
 * ever sent:
 *
 *     apify_search    222 sent → 22 positive (9.9%)  2 booked
 *     screenshot      179 sent → 16 positive (8.9%)  2 booked
 *     manual          120 sent →  3 positive (2.5%)  3 booked
 *     apollo_import    63 sent →  0 positive (0.0%)  0 booked
 *     mcp_search       20 sent →  0 positive (0.0%)  0 booked
 *
 * 0 for 63 is not noise: at apify_search's rate those 63 owed about six positives. And it was not a
 * shortage — 191 untouched apify_search people were sitting behind them in the queue, losing to an
 * alphabetical sort.
 *
 * A bought list and a searched list are different KINDS of person, not different vintages of the
 * same one: Apollo sells whoever matches a filter, while the Apify searches were built around what
 * Adam was actually looking for. On LinkedIn — where the message opens "I made you a banner" — that
 * difference is the whole thing.
 */
const DEAD_SOURCES = new Set(["apollo_import", "mcp_search"]);

// ⚠ meta_ads (4 requests) and gmaps (2) WERE in this set and should not have been. They were
// blacklisted on a combined "0 positives from 83 requests" — but 64 of those 83 were apollo_import
// and 20 were mcp_search. Four data points and two data points are not evidence of anything, and a
// rule that blocks a source before it has been tried can never learn that it works. It cost nothing
// today (neither has a single untouched Swedish contact with a profile URL) which is exactly why it
// would have gone unnoticed until it mattered. Twenty requests is the floor for a verdict here.

/** LinkedIn headline — the `title` for most sourced rows, so either is read. */
const headlineOf = (c: Qualifiable) => (c.headline ?? c.title ?? "").trim();

// Businesses whose people he refuses on sight: clinics, trades, law firms, big banks/insurers, public bodies.
const ICP_NOPE =
  /(advokat|\blaw\b|jurist|legal|tandläk|tandvård|dental|dentist|arkitekt|architect|klinik|clinic|plastikkirurg|plastic surg|hudterapeut|hudvård|\bskin|derma|estetisk|aesthetic|frisör|salong|\bspa\b|psykolog|psycholog|terapeut|naprapat|optiker|sparbank|handelsbanken|skandia|if insurance|länsförsäkring|\bkommun\b|göteborgs stad|business region|\balmi\b|\bregion )/i;
// The person has to own the decision — marketing staff at If or Skandia were all Nos.
const ICP_ROLE_NO = /(marketing|marknad|communication|kommunikation|brand manager|head of brand|analyst|analytiker|coordinator|koordinator|assistent|assistant|projektledare|specialist|recruiter\b)/i;
const ICP_OWNER = /(founder|grundare|owner|ägare|innehavare|partner|delägare|\bvd\b|\bceo\b|chief executive|managing director|investor|investerare|chairman|ordförande|styrelse|board|fund manager|portfolio manager|head of m&a|business angel|affärsängel)/i;
// The original ICP: capital, PE/VC, wealth, M&A, real-estate investment, advisory.
const ICP_BUSINESS = /(kapital|capital|invest|wealth|förmögenhet|förvalt|asset management|equity|venture|\bvc\b|m&a|corporate finance|fond|fund|family office|private bank|finans|financ|fintech|fastighet|real estate|property|properties|advisory|rådgiv|executive search|board|styrelse|angel)/i;
// A detailed headline is the free signal that they actually use LinkedIn. Connections and banner
// would be better, but `profile_snapshot` exists on almost nobody and fetching it costs Apify credits.
const hasDetailedHeadline = (h: string) => h.length >= 45 || /[|•·]/.test(h);

function originalIcp(c: Qualifiable): Qualification {
  const h = headlineOf(c);
  const text = `${c.company ?? ""} ${h}`;
  if (ICP_NOPE.test(text)) return { ok: false, reason: "clinic, trade, law firm or big institution — not the ICP" };
  if (ICP_ROLE_NO.test(h) && !/(founder|grundare|\bceo\b|\bvd\b|partner|owner|ägare)/i.test(h)) {
    return { ok: false, reason: "employee, not the decision-maker" };
  }
  if (!ICP_OWNER.test(h)) return { ok: false, reason: "not a founder, partner, owner or investor" };
  if (!ICP_BUSINESS.test(text)) return { ok: false, reason: "not capital, advisory or real-estate investment" };
  if (!hasDetailedHeadline(h)) return { ok: false, reason: "thin headline — probably not on LinkedIn" };
  return { ok: true, reason: null };
}

export interface Qualification {
  ok: boolean;
  /** Why they were refused, in the words the board should show. Null when they qualify. */
  reason: string | null;
}

/**
 * Note on `linkedin_url`: a missing profile is NOT a disqualification — it is different work
 * ("find their profile"), and the board already renders those separately with their own reason.
 * It is checked here so a caller can ask one question and get the whole answer.
 */
export function qualifiesForConnect(c: Qualifiable): Qualification {
  if (c.disqualified) {
    return { ok: false, reason: "hard disqualifier — a competitor, or not a real business" };
  }
  if (c.source && DEAD_SOURCES.has(c.source)) {
    return { ok: false, reason: `sourced from ${c.source} — 0 positives from 83 requests across these sources` };
  }
  if (c.segment === "brand") {
    return { ok: false, reason: "brand segment — belongs to the brand lane, not the banner lane" };
  }
  if (c.language !== "sv") {
    return { ok: false, reason: "not Swedish — every reply and every booking so far has been" };
  }
  // ⚠ BACK TO THE ORIGINAL ICP (2026-09-13). The 2026-09-10 organic-fit gate filled Connect today
  // with skin clinics, plastic surgeons, dentists and architects. Adam clicked No on them. Everyone he
  // actually SENT to was a founder, partner or investor in capital, advisory or real-estate
  // investment, and the positive replies come from people with a detailed headline (4.9% vs 1.5%).
  // So the rule below is built from his own clicks. Tested against them: it passes 4 of the 85
  // people he said No to.
  const icp = originalIcp(c);
  if (!icp.ok) return icp;
  // ⚠ AFFORDABILITY IS A HARD GATE ON THIS LANE AND A HARD GATE NOWHERE ELSE.
  //
  // A `rejected` state means FILED ACCOUNTS put the company outside Adam's band (10–200 MSEK,
  // 5–100 staff — lib/brand-registry.ts). That is measured fact, not a model's impression, and it
  // is the difference between a company that can defend 600k/år internally and one that either has
  // no budget line at all or has an agency of record and a procurement process. Spending one of
  // 8–25 daily profile loads on either is the day's outreach thrown away.
  //
  // `unknown` is NOT refused. Allabolag is Swedish-only and a company can be real, solvent and too
  // young to have filed; refusing unknowns would have emptied this queue to zero on the day the
  // gate shipped. Unknowns are allowed through and RANKED BELOW confirmed ones by connectRank()
  // below, which is the right shape for a scarce budget: the evidence decides the order, and the
  // cut-off does the rest.
  if (c.affordability?.state === "rejected") {
    return { ok: false, reason: `outside the band — ${c.affordability.reason ?? "filed accounts say so"}` };
  }
  if (!c.linkedin_url) {
    return { ok: false, reason: "no LinkedIn profile — find it first" };
  }
  return { ok: true, reason: null };
}

/**
 * Where a qualified person sits in today's list. LOWER IS BETTER.
 *
 * This is the one place a sort is allowed to stand in for a gate, and only because the two
 * populations are both legitimate: a company with filed accounts inside the band is a better use
 * of a scarce profile load than one we simply have not been able to check, but the unchecked one
 * is not disqualified and gets the slots the confirmed ones do not fill.
 *
 * ⚠ STILL NOT score_tier. Every positive reply and every booking in this lane has come from
 * contacts with no score at all (see the header), so the grade stays out of the order. Filed
 * accounts are a different kind of thing from a rubric: they are facts about the company rather
 * than a judgement about the person.
 */
export function connectRank(a: { state: Affordability["state"] } | null | undefined): number {
  return a?.state === "confirmed" ? 0 : 1;
}

/**
 * The full order of today's list. LOWER IS BETTER.
 *
 * Deliverability first, money second — and that order is the whole point. A tier-A business Adam
 * has not been able to check the accounts of is a better use of a request than a verified-in-band
 * company he cannot grow: the first might become a client, the second can only become a call that
 * goes nowhere. Nine calls booked, zero clients (2026-08-17) is what happens when the queue is
 * sorted the other way round.
 */
export function connectOrder(c: Qualifiable): number {
  return organicRank(organicFit(c)) * 2 + connectRank(c.affordability);
}

/** The classification behind a card's ordering, for rendering it. */
export function connectFit(c: Qualifiable): OrganicFit {
  return organicFit(c);
}

/** True when they may enter TODAY's connect list. */
export const isConnectQualified = (c: Qualifiable): boolean => qualifiesForConnect(c).ok;
