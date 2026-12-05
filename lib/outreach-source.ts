// Sourcing, landing in `contacts` instead of `email_prospects`.
//
// WHY THIS MODULE EXISTS
//
// lib/source-run.ts already knows how to source: seven modes, six Apify actors, the rotation
// cursors that stop a re-run re-scraping the same slice of the grid. None of that is re-implemented
// here and none of it should be. The ONLY thing this module changes is the destination of the rows:
// `insertProspects()` becomes `upsertContact()`.
//
// That single substitution is the whole point of the unified model, and it fixes two things at once:
//
//   DEDUPE HAPPENS ONCE. insertProspects() dedupes on email and nothing else, per table. So the same
//   founder found by the Google Maps crawl (info@ at the company) and by the LinkedIn email finder
//   (her personal address) became two rows running two cadences, and nothing joined them.
//   upsertContact() resolves email → LinkedIn URL → company domain + surname and MERGES, so the
//   second sighting fills in the blanks on the first instead of starting a parallel sequence.
//
//   SUPPRESSION HAPPENS ONCE. Every sourcing engine used to be responsible for remembering that
//   email_suppression exists. Now no engine is: upsertContact() checks it on the way in and lands a
//   suppressed address inert (status 'unsubscribed', hold 'paused', NO plan materialised), so a
//   bounced address cannot be resurrected by a re-import no matter which actor found it again.
//
// THE ON-SAVE LINKEDIN RESOLUTION
//
// After the inserts, every newly created contact gets resolveLinkedIn(). This is Adam's "prepare the
// connection the moment I get the lead" requirement: the connect touch is materialised unanchored at
// save time, and by the time it comes due on day 5 the profile URL is already on the row, so working
// it is one click instead of a two-hop Apify round-trip standing between him and the queue.
//
// It runs AFTER all the inserts, sequentially, each one wrapped: a lookup that hangs or 401s must
// cost that one contact its URL, never the run its rows. resolveLinkedIn() already records a failure
// as linkedin_status='failed' rather than swallowing it, which leaves the connect touch in place
// carrying a "find the profile" prompt — work that needs a human, not a step that vanished.
//
// COST NOTE: sourcing is the only paid step in the pipeline, and the LinkedIn resolution adds two
// Apify hops per created contact on top of it. Pass `resolveLinkedIn: false` for a cheap top-up run
// that only fills the pool; the connect touches then resolve lazily when they are worked.

import { supabaseAdmin, fetchAllPages } from "@/lib/supabase";
import { upsertContact, resolveLinkedIn, suppressedEmails, type NewContact } from "@/lib/contacts";
import { startEmailLane } from "@/lib/touches";
import { apifyToken } from "@/lib/apify-token";
import { SourceInputError, type SourceRequest } from "@/lib/source-run";
import {
  sourceFromApollo, sourceFromGoogleMaps, sourceLinkedInWithEmails,
  sourceFromDomains, sourceFromMetaAds, type SourceResult,
} from "@/lib/email-source";
import { sourceBrands, sourceFromRegistry } from "@/lib/brand-source";
import { rotatingGmapsSearches, GMAPS_SECTOR_KEYS, GMAPS_CATEGORIES } from "@/lib/email-targeting";
import { rotatingRegistrySearches, REGISTRY_SECTOR_KEYS } from "@/lib/brand-registry";
import { rotatingBrandSearches, rotatingBrandKeywords, sectorKeysFor, BRAND_SECTOR_KEYS } from "@/lib/brand-targeting";
import { rotatingQueries, SECTOR_KEYS } from "@/lib/targeting";
import type { NewProspect } from "@/lib/email-prospects";
import type { ContactSegment } from "@/lib/types";

export { SourceInputError };

export type OutreachSourceMode =
  | "gmaps" | "linkedin" | "meta_ads" | "brands" | "registry" | "domains" | "apollo";

export interface OutreachSourceOpts extends SourceRequest {
  /** Resolve every created contact's LinkedIn profile on save. Default true — see the header. */
  resolveLinkedIn?: boolean;
  /** LinkedIn headcount buckets (HEADCOUNT_CODES). Defaults to 11-200; `[]` disables. Free filter. */
  companyHeadcount?: string[];
  /** Titles excluded at the source. Free filter. */
  excludeJobTitles?: string[];
}

export interface OutreachSourceResult {
  /** People the engines returned, after their own in-batch dedupe. */
  found: number;
  /** New rows in `contacts`. */
  created: number;
  /** Sightings that merged into a contact we already had. */
  merged: number;
  /** Of `found`, how many addresses are on email_suppression (they land inert, never mailed). */
  suppressed: number;
  mode: string;
  /** Created contacts whose LinkedIn profile URL is now on the row. */
  linkedinResolved: number;
  /** Created contacts whose lookup failed — linkedin_status='failed', connect touch still queued. */
  linkedinFailed: number;
  /** Created contacts with an address and no profile URL whose email lane was started. */
  emailLaneStarted: number;
  /** Of `found`, how many arrived with NO email — kept, and workable on LinkedIn alone. */
  withoutEmail: number;
  /** LinkedIn engine: profiles the search returned that we already had, so were never enriched. */
  knownSkipped: number;
  /** Upserts that threw. Non-fatal by construction; one bad row must not lose the run. */
  errors: number;
  rawCount: number;
  withEmail: number;
  searches: string[];
  /** Brand/registry engines only: the enrichment + affordability-gate stats. */
  brand?: Record<string, unknown>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Rotation cursors
// ─────────────────────────────────────────────────────────────────────────────
//
// Kept in the same shape and the same table as lib/source-run.ts, under a DIFFERENT `kind`.
// Reading falls back to the legacy 'email_source' cursor so the first contacts-based run picks up
// where the last email_prospects run stopped — the Swedish service grid is ~81% exhausted, and
// restarting it from zero would spend real money re-scraping places we already have. Writing goes
// to the new kind so the two paths can run side by side during cutover without one rewinding the
// other's position.

interface Cursors {
  gmaps?: number;
  linkedin?: Record<string, number>;
  /** Which SECTOR GROUP is next in the rotation (the term cursor lives in `linkedin`). */
  liSector?: number;
  /** Which GEO is next in the rotation. Widens the grid past LinkedIn's ~1000-result search cap. */
  liGeo?: number;
  /** pageKey → epoch ms when that query ran dry. Skipped until PARK_DAYS have passed. */
  liParked?: Record<string, number>;
  /**
   * Per-QUERY page cursors for the LinkedIn engine, keyed by pageKeyFor(sector, geo, term).
   * `linkedin` above only rotates which TERM is searched; without this the run always bought
   * page 1 of that term. See the note in sourceLinkedInWithEmails().
   */
  liPages?: Record<string, number>;
  meta?: number;
  brandAds?: number;
  brandMaps?: number;
  registry?: number;
}

/** Days a dry query sits out of the rotation before it is offered again. */
const PARK_DAYS = 30;

/**
 * The geo ring for the LinkedIn engine. Sweden first (broadest), then the cities that carry the
 * density — each is its own result set with its own ~1000-result cap, so the ring is what keeps
 * new people arriving after the national search is walked out.
 */
const LINKEDIN_GEOS = ["Sweden", "Stockholm", "Göteborg", "Malmö", "Uppsala", "Västerås", "Linköping"];

const RUN_KIND = "outreach_source";
const LEGACY_RUN_KIND = "email_source";

async function cursorsFrom(kind: string): Promise<Cursors | null> {
  const { data } = await supabaseAdmin
    .from("agent_runs").select("output").eq("kind", kind)
    .order("started_at", { ascending: false }).limit(1);
  try {
    const parsed = JSON.parse(data?.[0]?.output ?? "{}");
    return (parsed.cursors as Cursors) ?? null;
  } catch {
    return null;
  }
}

async function readCursors(): Promise<Cursors> {
  return (await cursorsFrom(RUN_KIND)) ?? (await cursorsFrom(LEGACY_RUN_KIND)) ?? {};
}

async function writeRun(mode: string, cursors: Cursors, stats: Record<string, unknown>): Promise<void> {
  await supabaseAdmin.from("agent_runs").insert({
    kind: RUN_KIND,
    status: "done",
    completed_at: new Date().toISOString(),
    output: JSON.stringify({ mode, cursors, ...stats }),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Prospect → Contact
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Which rubric and which copy this person gets.
 *
 * `brand` is stamped by the brand engines themselves (lib/brand-source), so it is authoritative
 * whenever it is present. Otherwise: the LinkedIn engine returns individual humans found by ICP
 * search, which is the `person` funnel; everything else is a business found by an address crawl,
 * which is the original `service` funnel. Deciding it HERE rather than at scoring time means the
 * segment travels with the row and a re-score cannot silently pick a different rubric.
 */
function segmentFor(p: NewProspect, mode: string): ContactSegment {
  if (p.segment === "brand") return "brand";
  if (mode === "linkedin") return "person";
  return "service";
}

function toContact(p: NewProspect, mode: string): NewContact {
  const fullName = p.full_name ?? [p.first_name, p.last_name].filter(Boolean).join(" ") ?? null;
  return {
    full_name: fullName || null,
    first_name: p.first_name ?? null,
    last_name: p.last_name ?? null,
    title: p.title ?? null,
    company: p.company ?? null,
    company_domain: p.company_domain ?? null,
    org_number: p.org_number ?? null,
    website: p.website ?? null,
    location: p.location ?? null,
    country: p.country ?? null,
    industry: p.industry ?? null,
    language: p.language ?? null,

    email: p.email ?? null,
    linkedin_url: p.linkedin_url ?? null,
    instagram_handle: p.instagram_handle ?? null,
    phone: p.phone ?? null,

    // Everything scoring and copy later read out of the row. `raw` carries adCount (the Meta Ad
    // Library budget signal), `signals` the Instagram numbers, `registry` the Allabolag filing —
    // the three inputs the brand rubric refuses to let the model guess at.
    raw: (p.raw as Record<string, unknown> | null) ?? null,
    signals: p.signals ?? null,
    registry: p.registry ?? null,

    segment: segmentFor(p, mode),
    // The LANE, not the fit grade. Everything sourced starts standard; high_value is a promotion
    // Adam makes by hand, and nothing automated may write this field.
    tier: "standard",
    source: p.source,
    status: "new",
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// The engines
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Run one sourcing mode. Every scraping call below is the EXISTING function, called with the
 * existing arguments — this function owns mode dispatch and cursor arithmetic and nothing else.
 */
async function runEngine(
  body: OutreachSourceOpts,
  mode: string,
  cursors: Cursors
): Promise<{ src: SourceResult; searches: string[]; brand: Record<string, unknown> | null }> {
  let searches: string[] = [];
  let brand: Record<string, unknown> | null = null;
  let src: SourceResult;

  if (mode === "gmaps") {
    const perRun = Math.min(Math.max(body.perRun ?? 3, 1), 12);
    const maxPer = Math.min(Math.max(body.maxItems ?? 15, 1), 60);
    if (body.searchTerms?.length && body.location) {
      src = await sourceFromGoogleMaps({ searchTerms: body.searchTerms, location: body.location, maxPerSearch: maxPer });
      searches = body.searchTerms.map((t) => `${t} @ ${body.location}`);
    } else {
      const { searches: grid, nextCursor } = rotatingGmapsSearches(body.sectors ?? GMAPS_SECTOR_KEYS, perRun, cursors.gmaps ?? 0);
      const all: SourceResult = { prospects: [], rawCount: 0, withEmail: 0 };
      for (const s of grid) {
        const r = await sourceFromGoogleMaps({
          searchTerms: [s.term], location: s.city, maxPerSearch: maxPer,
          countryCode: s.country, language: s.lang, seed: { lang: s.lang, country: s.country, sector: s.sector },
        });
        all.prospects.push(...r.prospects);
        all.rawCount += r.rawCount;
        all.withEmail += r.withEmail;
        searches.push(`${s.term} @ ${s.city}`);
      }
      cursors.gmaps = nextCursor;
      src = all;
    }
  } else if (mode === "linkedin") {
    const perRun = Math.min(Math.max(body.perRun ?? 2, 1), 6);
    // ⚠ ONE GEO IS A CEILING, NOT A SETTING. LinkedIn stops paging a search at roughly a thousand
    // results, so "Sweden" caps every term at ~40 pages however many people actually match. The
    // same term asked city by city returns different result sets, each with its own cap, which is
    // the only way to reach people past the national ceiling. One geo per run, in rotation, so the
    // run size never changes — the grid gets wider, not more expensive.
    const geoRing = body.geos?.length ? body.geos : LINKEDIN_GEOS;
    const geoIdx = ((cursors.liGeo ?? 0) % geoRing.length + geoRing.length) % geoRing.length;
    const geos = [geoRing[geoIdx]];
    cursors.liGeo = (geoIdx + 1) % geoRing.length;
    // ⚠ THE DEFAULT USED TO BE ["finance"] AND ONLY ["finance"].
    //
    // Nothing passes `sectors` on the automatic path — the hourly refill calls this with a mode and
    // nothing else — so every unattended run for months searched one sector group of a catalogue of
    // five, walking the same term list in a circle. The connect gate wants credibility businesses,
    // and four of the five groups are exactly that. Rotating the GROUP as well as the term is what
    // turns "the same finance people again" into a pool the gate can actually pass.
    const sectors = body.sectors?.length ? body.sectors : SECTOR_KEYS;
    const liCursors = cursors.linkedin ?? {};
    const liPages = cursors.liPages ?? {};
    const queries: {
      keywords: string; jobTitles?: string[]; location?: string; sector_group?: string;
      pageKey?: string; startPage?: number;
    }[] = [];
    // One group per run, in rotation, so a run stays the size it was: the sector cursor picks whose
    // turn it is, the term cursor inside that group picks where in its list to resume.
    const groupIdx = ((cursors.liSector ?? 0) % sectors.length + sectors.length) % sectors.length;
    const sector = sectors[groupIdx];
    cursors.liSector = (groupIdx + 1) % sectors.length;
    {
      // ⚠ SKIP THE TERMS THAT ARE EXHAUSTED. A query whose next page came back empty has no more
      // people to give in this geo, and buying its page 1 again is precisely the "I found a lot of
      // people, they were all already in my system" run. runOutreachSource() parks such a query
      // below; a parked one is passed over until the cooling period is up and LinkedIn's index has
      // moved on. If EVERYTHING in the group is parked the run proceeds anyway — sourcing nothing
      // is worse than sourcing a thin page — and the parks expire on their own.
      const parked = cursors.liParked ?? {};
      const cutoff = Date.now() - PARK_DAYS * 86_400_000;
      const isParked = (k?: string) => !!k && (parked[k] ?? 0) > cutoff;

      const all = rotatingQueries(sector, geos, liCursors[sector] ?? 0, Number.MAX_SAFE_INTEGER, {}, liPages);
      const live = all.queries.filter((q) => !isParked(q.pageKey));
      const take = (live.length ? live : all.queries).slice(0, perRun);
      queries.push(...take.map((q) => ({
        keywords: q.keywords, jobTitles: q.jobTitles, location: q.location, sector_group: q.sector_group,
        pageKey: q.pageKey, startPage: q.startPage,
        // The whole ring is Swedish, city or country. Without this, everyone found in Stockholm
        // lands as `en` and the connect gate refuses them as foreign.
        lang: "sv" as const,
      })));
      // Resume after the last term actually taken, so the next run does not re-offer it.
      const lastIdx = all.queries.findIndex((q) => q.pageKey === take[take.length - 1]?.pageKey);
      liCursors[sector] = lastIdx >= 0 ? (lastIdx + 1) % all.queries.length : all.nextIdx;
    }
    cursors.linkedin = liCursors;
    cursors.liPages = liPages;
    // Headcount and title exclusions are FREE filters applied by LinkedIn before the per-profile
    // charge. Passing them narrows the pool to companies with substance AND lowers the bill; the
    // defaults live in email-source.ts. `companyHeadcount: []` disables the filter deliberately.
    src = await sourceLinkedInWithEmails({
      queries,
      maxItemsPerQuery: Math.min(Math.max(body.maxItems ?? 25, 1), 50),
      companyHeadcount: body.companyHeadcount,
      excludeJobTitles: body.excludeJobTitles,
      // The outreach lane lands in `contacts`, where email is one channel among several and the
      // LinkedIn URL is identity enough. Requiring an address here threw away half of every paid
      // search — on the only channel that has ever booked a call. See lib/email-source.ts.
      requireEmail: false,
      // The outreach lane's identity is the LinkedIn URL, so "known" is a contact carrying it.
      // One `in` query per run against a column that is already unique-indexed.
      known: async (urls) => {
        // ⚠ MATCH ON THE SLUG, NOT THE URL. The same person is stored with and without a trailing
        // slash, with locale prefixes and with tracking query strings, so an `in (…)` on the raw
        // URL matches almost nothing and every profile reads as new. One column of ~3.3k rows is
        // a cheaper read than the enrichment calls a missed match would buy.
        const slugOf = (u: string | null | undefined) =>
          u ? (u.match(/linkedin\.com\/in\/([^/?#]+)/i)?.[1]?.toLowerCase() ?? null) : null;
        const rows = await fetchAllPages<{ linkedin_url: string | null }>((f, t) =>
          supabaseAdmin.from("contacts").select("linkedin_url").not("linkedin_url", "is", null).range(f, t));
        const have = new Set(rows.map((r) => slugOf(r.linkedin_url)).filter((x): x is string => !!x));
        return new Set(urls.map(slugOf).filter((sl): sl is string => !!sl && have.has(sl)));
      },
    });
    searches = queries.map((q) => `${q.keywords} · ${q.location}`);
  } else if (mode === "meta_ads") {
    const perRun = Math.min(Math.max(body.perRun ?? 3, 1), 10);
    const cc = (body.countryCode || "SE").toUpperCase();
    const langByCc: Record<string, string> = { SE: "sv" };
    const keywords: string[] = [];
    for (const key of (body.sectors?.length ? body.sectors : GMAPS_SECTOR_KEYS)) {
      const g = GMAPS_CATEGORIES[key];
      if (g) for (const term of g.terms) keywords.push(term);
    }
    if (!keywords.length) throw new SourceInputError("no sector keywords");
    const start = ((cursors.meta ?? 0) % keywords.length + keywords.length) % keywords.length;
    const take = Math.min(perRun, keywords.length);
    const batch: string[] = [];
    for (let k = 0; k < take; k++) batch.push(keywords[(start + k) % keywords.length]);
    cursors.meta = (start + take) % keywords.length;
    src = await sourceFromMetaAds({
      keywords: batch, countryCode: cc,
      maxAdsPerKeyword: Math.min(Math.max(body.maxItems ?? 40, 1), 200),
      seed: { country: cc, lang: langByCc[cc] },
    });
    searches = batch.map((k) => `${k} (ads, ${cc})`);
  } else if (mode === "brands") {
    const perRun = Math.min(Math.max(body.perRun ?? 3, 1), 10);
    const cc = (body.countryCode || "SE").toUpperCase();
    const sectors = body.sectors?.length
      ? body.sectors
      : (body.brandSegment ? sectorKeysFor(body.brandSegment) : BRAND_SECTOR_KEYS);

    const kw = rotatingBrandKeywords(sectors, perRun, cursors.brandAds ?? 0);
    cursors.brandAds = kw.nextCursor;
    const maps = rotatingBrandSearches(sectors, perRun, cursors.brandMaps ?? 0);
    cursors.brandMaps = maps.nextCursor;

    const r = await sourceBrands({
      adKeywords: kw.keywords.length ? { keywords: kw.keywords, sector: kw.sectors[0], countryCode: cc } : undefined,
      searches: maps.searches,
      maxPerSearch: Math.min(Math.max(body.maxItems ?? 15, 1), 60),
      maxAdsPerKeyword: Math.min(Math.max(body.maxAds ?? 40, 1), 200),
      enrich: body.enrich !== false,
      people: body.people !== false,
    });
    brand = {
      withInstagram: r.withInstagram, withPhone: r.withPhone,
      droppedSameDomain: r.droppedSameDomain, withRegistry: r.withRegistry,
      droppedUnaffordable: r.droppedUnaffordable.length,
      unaffordableSample: r.droppedUnaffordable.slice(0, 8),
      people: r.people ?? null,
    };
    src = r;
    searches = [
      ...kw.keywords.map((k) => `${k} (ads, ${cc})`),
      ...maps.searches.map((s) => `${s.term} @ ${s.city}`),
    ];
  } else if (mode === "registry") {
    const perRun = Math.min(Math.max(body.perRun ?? 4, 1), 12);
    const sectors = body.sectors?.length ? body.sectors : REGISTRY_SECTOR_KEYS;
    const { searches: grid, nextCursor } = rotatingRegistrySearches(sectors, perRun, cursors.registry ?? 0);
    cursors.registry = nextCursor;
    const r = await sourceFromRegistry({
      searches: grid,
      perPage: Math.min(Math.max(body.maxItems ?? 25, 1), 50),
      pages: Math.min(Math.max(body.pages ?? 2, 1), 5),
      enrich: body.enrich !== false,
      people: body.people !== false,
    });
    brand = {
      withInstagram: r.withInstagram, withPhone: r.withPhone,
      droppedSameDomain: r.droppedSameDomain, withRegistry: r.withRegistry,
      droppedUnaffordable: r.droppedUnaffordable.length,
      unaffordableSample: r.droppedUnaffordable.slice(0, 8),
      people: r.people ?? null,
    };
    src = r;
    searches = grid.map((s) => `${s.keyword} @ ${s.county}`);
  } else if (mode === "domains") {
    if (!body.domains?.length) throw new SourceInputError("domains are required");
    src = await sourceFromDomains(body.domains);
  } else if (mode === "apollo") {
    if (!body.apolloUrl) throw new SourceInputError("apolloUrl is required");
    src = await sourceFromApollo({ apolloUrl: body.apolloUrl, maxItems: Math.min(Math.max(body.maxItems ?? 50, 1), 500) });
  } else {
    throw new SourceInputError(`unknown mode: ${mode}`);
  }

  return { src, searches, brand };
}

// ─────────────────────────────────────────────────────────────────────────────
// The entry point
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Source people into `contacts`.
 *
 * Sequence, and the order is load-bearing:
 *   1. preflight the Apify token, so a stale credential fails before any cursor advances,
 *   2. run the engine (paid),
 *   3. upsert every person one at a time — one bad row must not lose a batch we already paid for,
 *   4. resolve LinkedIn for the created ones, sequentially, each one isolated,
 *   5. persist the cursors, so a re-run marches forward rather than re-scraping the same slice.
 */
export async function runOutreachSource(opts: OutreachSourceOpts = {}): Promise<OutreachSourceResult> {
  const mode = opts.mode ?? "gmaps";

  // Every mode except a hand-typed domain list spends Apify credits. Checking the token up front
  // turns "the run produced nothing and burned the cursor" into an immediate, readable error.
  apifyToken();

  const cursors = await readCursors();
  const { src, searches, brand } = await runEngine(opts, mode, cursors);
  const prospects = src.prospects;

  // ── advance the per-query page cursors ─────────────────────────────────────
  // Done here rather than inside the engine so it happens exactly once, on the same object that
  // gets written to `agent_runs` below: a query that returned people moves on to the page after
  // the one it just bought, and a query that returned nothing rewinds to page 1 rather than
  // paying to walk further into an exhausted term.
  if (src.pageOutcomes?.length) {
    const pages = cursors.liPages ?? (cursors.liPages = {});
    const parked = cursors.liParked ?? (cursors.liParked = {});
    for (const o of src.pageOutcomes) {
      if (o.found > 0) {
        pages[o.pageKey] = o.startPage + o.pagesTaken;
        delete parked[o.pageKey];        // it produced people; it is not exhausted after all
      } else {
        // Dry. Rewind to page 1 AND park it, so the rotation stops offering it until the index has
        // had time to change. Without the park, rewinding is what re-buys the same first page.
        pages[o.pageKey] = 1;
        parked[o.pageKey] = Date.now();
      }
    }
  }

  // Reporting only — the suppression DECISION is made inside upsertContact() and nowhere else.
  // This is a single batched read so the run can say "4 of these are dead addresses" instead of
  // silently landing four inert rows nobody can account for.
  const suppressedSet = prospects.length
    ? await suppressedEmails(prospects.map((p) => p.email).filter((e): e is string => !!e))
    : new Set<string>();

  let created = 0;
  let merged = 0;
  let errors = 0;
  const createdIds: string[] = [];

  for (const p of prospects) {
    try {
      const res = await upsertContact(toContact(p, mode));
      if (res.created) {
        created++;
        // A suppressed contact is parked with no plan, so there is no connect touch to prepare and
        // no reason to spend two Apify hops on a person we may never contact again.
        if (!res.contact.linkedin_url && !res.contact.hold) createdIds.push(res.contact.id);
      } else if (res.merged) {
        merged++;
      }
    } catch {
      errors++;
    }
  }

  // ── the on-save LinkedIn resolution ──
  // Sequential and individually isolated: this is a network lookup per contact, and the whole point
  // of doing it here is that it must never be able to hold up the rest of the run.
  let linkedinResolved = 0;
  let linkedinFailed = 0;
  if (opts.resolveLinkedIn !== false) {
    for (const id of createdIds) {
      try {
        const r = await resolveLinkedIn(id);
        if (r.ok) linkedinResolved++;
        else linkedinFailed++;
      } catch {
        // resolveLinkedIn already wrote linkedin_status='failed' before re-throwing, so the connect
        // touch survives carrying a "find the profile" prompt. Nothing further to do here.
        linkedinFailed++;
      }
    }
  }

  // ── the email-only lane ──
  //
  // Runs AFTER the LinkedIn resolution, and that order is the whole point: resolveLinkedIn() may
  // have just found a profile URL, in which case this person belongs to the LinkedIn lane and
  // startEmailLane() correctly declines. What is left is someone with an address and no profile,
  // and until now their email steps were materialised undated and no code path ever dated them —
  // they were sourced, counted, and never contacted. Email is a channel, not a consolation prize.
  let emailLaneStarted = 0;
  for (const id of createdIds) {
    try { if (await startEmailLane(id)) emailLaneStarted++; } catch { /* one contact, never the run */ }
  }

  const result: OutreachSourceResult = {
    found: prospects.length,
    created,
    merged,
    suppressed: prospects.filter((p) => p.email && suppressedSet.has(p.email.toLowerCase())).length,
    mode,
    linkedinResolved,
    linkedinFailed,
    emailLaneStarted,
    withoutEmail: prospects.filter((p) => !p.email).length,
    // The number that says whether a run bought new people or re-bought old ones.
    knownSkipped: src.knownSkipped ?? 0,
    errors,
    rawCount: src.rawCount,
    withEmail: src.withEmail,
    searches,
    ...(brand ? { brand } : {}),
  };

  await writeRun(mode, cursors, {
    found: result.found, created, merged, suppressed: result.suppressed,
    linkedinResolved, linkedinFailed, errors, rawCount: src.rawCount,
  });

  return result;
}
