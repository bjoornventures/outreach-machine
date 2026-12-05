// Sourcing for the BRAND segment.
//
// Order matters, cheapest-signal-first, because sourcing is the only paid step:
//
//   1. Meta Ad Library (PRIMARY) — brands with ads running in the Nordics right now. This is the
//      single best budget signal money can buy: it proves they already pay for marketing, and the
//      ad count feeds ad_spend in the rubric directly. Reuses sourceFromMetaAds().
//   2. Google Maps (SECONDARY) — brands with a physical presence, and the only source that hands
//      over a PHONE NUMBER. The day-5 phone touch is the biggest untried lever in the whole plan,
//      and it costs nothing per call, so a Maps lead is worth more than its email alone suggests.
//   3. Instagram enrichment — handle from the brand's own site ($0), then ONE batched actor run for
//      every handle in the batch. Produces the three numbers the email quotes back at them.
//
// Company-level dedupe is enforced here as well as on email: three contacts at one brand across
// three actors would otherwise become three unrelated rows working the same company.

import type { NewProspect } from "./email-prospects";
import { supabaseAdmin } from "./supabase";
import { sourceFromGoogleMaps, sourceFromMetaAds, type SourceResult } from "./email-source";
import { findInstagramHandle, fetchBrandSignals, type BrandSignals } from "./brand-signals";
import { lookupCompany, searchRegistry, type RegistrySearch, type RegistryRecord } from "./brand-registry";
import { sourceFromDomains as domainEmails } from "./email-source";
import { attachDecisionMakers, type AttachPeopleResult } from "./brand-people";
import type { BrandSearch } from "./brand-targeting";

export interface BrandSourceResult extends SourceResult {
  /** Decision-maker enrichment — see lib/brand-people. Null when the step was skipped. */
  people?: AttachPeopleResult | null;
  withInstagram: number;
  withPhone: number;
  droppedSameDomain: number;
  /** Companies dropped by the Allabolag affordability gate, with why — the filter must be inspectable. */
  droppedUnaffordable: { name: string; reason: string }[];
  withRegistry: number;
}

type Rec = Record<string, unknown>;

function domainOf(p: NewProspect): string | null {
  if (p.company_domain) return p.company_domain.toLowerCase();
  const w = p.website;
  if (!w) return null;
  const m = w.match(/^(?:https?:\/\/)?(?:www\.)?([^/\s]+)/i);
  return m ? m[1].toLowerCase() : null;
}

/** Phone from a Google Maps record — the field name varies across actor builds. */
function phoneOf(p: NewProspect): string | null {
  const raw = (p.raw ?? {}) as Rec;
  for (const k of ["phone", "phoneUnformatted", "phoneNumber", "internationalPhoneNumber"]) {
    const v = raw[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

/** Domains already in the table, so a re-run doesn't re-enrich brands we're already working. */
async function knownDomains(domains: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (!domains.length) return out;
  // Chunked — a long IN() list is what silently truncated at 1000 rows last time.
  for (let i = 0; i < domains.length; i += 100) {
    const chunk = domains.slice(i, i + 100);
    const { data } = await supabaseAdmin
      .from("email_prospects").select("company_domain").in("company_domain", chunk);
    for (const r of (data ?? []) as { company_domain: string | null }[]) {
      if (r.company_domain) out.add(r.company_domain.toLowerCase());
    }
  }
  return out;
}

/**
 * Attach Instagram handle + scraped signals. Handle discovery is a plain fetch of each brand's own
 * homepage ($0, concurrency-capped so we don't open 40 sockets at once); the metrics scrape is ONE
 * actor run for the whole batch. A brand whose handle can't be found keeps everything else — it
 * just scores lower on content_gap and gets an email with no numbers in it.
 */
async function enrichInstagram(prospects: NewProspect[]): Promise<void> {
  const CONCURRENCY = 5;
  // Google Maps already returns `instagrams` from its own contact crawl, so only brands that
  // arrived without one (i.e. from the Ad Library) need the site fetch.
  const queue = prospects.filter((p) => !p.instagram_handle);
  const workers = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    for (;;) {
      const p = queue.shift();
      if (!p) return;
      try {
        p.instagram_handle = await findInstagramHandle(p.website ?? p.company_domain ?? null);
      } catch { p.instagram_handle = null; }
    }
  });
  await Promise.all(workers);

  const handles = prospects.map((p) => p.instagram_handle).filter((h): h is string => !!h);
  if (!handles.length) return;

  let signals: Map<string, BrandSignals>;
  try {
    signals = await fetchBrandSignals(handles);
  } catch {
    // A failed metrics scrape must not throw away a batch we already paid to source.
    return;
  }
  for (const p of prospects) {
    const h = p.instagram_handle?.toLowerCase();
    if (!h) continue;
    const s = signals.get(h);
    if (s) p.signals = s as unknown as Record<string, unknown>;
  }
}

/** Stamp segment + brand metadata onto a raw prospect from one of the shared actors. */
function asBrand(p: NewProspect, seed: { sector?: string; segment?: string; lang?: string; country?: string }): NewProspect {
  return {
    ...p,
    segment: "brand",
    industry: seed.sector ?? p.industry ?? null,
    country: p.country ?? seed.country ?? null,
    language: (p.language ?? (seed.lang === "sv" ? "sv" : "en")) as NewProspect["language"],
    phone: p.phone ?? phoneOf(p),
    raw: { ...((p.raw as Rec) ?? {}), brand_segment: seed.segment ?? null, brand_sector: seed.sector ?? null },
  };
}

/**
 * THE AFFORDABILITY GATE.
 *
 * Every prior outreach run qualified on job title and follower count, and filled the pipeline with
 * people who were never going to pay. Swedish AB financials are public, so this is a lookup rather
 * than a guess: look each company up in Allabolag, keep only the ones inside the revenue/headcount
 * band, and record WHY the rest were dropped.
 *
 * Companies with no Allabolag record (foreign, or too young to have filed) are KEPT but left
 * unqualified — the LLM rubric still gets a say, and a young Swedish brand shouldn't be deleted for
 * not having filed yet. Only a company we can positively prove is outside the band gets dropped.
 */
async function applyAffordabilityGate(
  prospects: NewProspect[]
): Promise<{ kept: NewProspect[]; dropped: { name: string; reason: string }[] }> {
  const kept: NewProspect[] = [];
  const dropped: { name: string; reason: string }[] = [];

  for (const p of prospects) {
    const name = p.company?.trim();
    if (!name) { kept.push(p); continue; }
    // County narrows the search and cuts false matches; Maps gives us a city, Allabolag wants a län.
    const county = COUNTY_BY_CITY[(p.location ?? "").split(",")[0]?.trim() ?? ""];
    try {
      const res = await lookupCompany(name, county);
      if (res.verdict === "rejected") {
        dropped.push({ name, reason: res.reason ?? "outside the band" });
        continue;
      }
      if (res.record) {
        p.registry = res.record as unknown as Record<string, unknown>;
        p.org_number = res.record.orgnr;
        // The registry knows the real trading name and often a site we didn't have.
        if (!p.website && res.record.home_page) p.website = res.record.home_page;
        if (!p.phone && res.record.phone) p.phone = res.record.phone;
      }
      kept.push(p);
    } catch {
      // A registry hiccup must never bin a lead we already paid to source.
      kept.push(p);
    }
  }
  return { kept, dropped };
}

/**
 * Source FROM the registry — the only engine that qualifies on affordability before spending
 * anything. Search (industry keyword × county), keep only companies inside the band, then find an
 * email behind whatever website the registry gave us.
 *
 * Trade-off, measured 2026-08-17: this guarantees they can pay but says nothing about whether
 * they're a consumer brand — "möbler" returns contract manufacturers alongside furniture brands.
 * Brand fit is the LLM rubric's job ($0 via claude -p), which runs next in the pipeline.
 */
export async function sourceFromRegistry(opts: {
  searches: RegistrySearch[];
  perPage?: number;
  startPage?: number;
  pages?: number;
  enrich?: boolean;
  /** Decision-maker lookup (2 Apify hops per brand, bounded). Default on. */
  people?: boolean;
}): Promise<BrandSourceResult> {
  const qualified: { r: RegistryRecord; sector: string }[] = [];
  const dropped: { name: string; reason: string }[] = [];
  let scanned = 0;

  for (const s of opts.searches) {
    try {
      const res = await searchRegistry({
        keyword: s.keyword, county: s.county,
        perPage: opts.perPage ?? 25,
        // Page 1 holds the band for narrow keywords and the giants for broad ones, so always start
        // at 1 and let the band filter do the work — measured, not assumed.
        startPage: opts.startPage ?? 1,
        pages: opts.pages ?? 2,
      });
      scanned += res.scanned;
      for (const r of res.qualified) qualified.push({ r, sector: s.sector });
      dropped.push(...res.rejected);
    } catch { /* one bad keyword must not kill the run */ }
  }

  // Only companies with a website can be researched, emailed or pitched.
  const withSite = qualified.filter((q) => q.r.home_page);
  const domains = [...new Set(withSite.map((q) => domainOfUrl(q.r.home_page!)).filter((d): d is string => !!d))];
  const emails = domains.length ? await domainEmails(domains) : { prospects: [], rawCount: 0, withEmail: 0 };

  const byDomain = new Map<string, string>();
  for (const p of emails.prospects) if (p.company_domain && p.email) byDomain.set(p.company_domain, p.email);

  const prospects: NewProspect[] = [];
  for (const { r, sector } of withSite) {
    const domain = domainOfUrl(r.home_page!);
    const email = r.email ?? (domain ? byDomain.get(domain) : undefined);
    if (!email) continue;
    prospects.push({
      email,
      full_name: null, first_name: null, last_name: null, title: null,
      company: r.name,
      company_domain: domain ?? null,
      website: r.home_page,
      linkedin_url: null,
      location: [r.municipality, r.county].filter(Boolean).join(", ") || null,
      country: "SE",
      language: "sv",
      industry: sector,
      source: "allabolag",
      segment: "brand",
      phone: r.phone,
      instagram_handle: null,
      registry: r as unknown as Record<string, unknown>,
      org_number: r.orgnr,
      raw: { brand_sector: sector, allabolag_url: r.allabolag_url },
    });
  }

  // Company-level dedupe against what's already in the table.
  const orgSeen = new Set(prospects.map((p) => p.company_domain).filter((d): d is string => !!d));
  const existing = await knownDomains([...orgSeen]);
  const fresh = prospects.filter((p) => !p.company_domain || !existing.has(p.company_domain));

  if (opts.enrich !== false && fresh.length) await enrichInstagram(fresh);

  // The human behind the registry record — a named decision-maker with a LinkedIn profile to connect
  // to, instead of the info@ the site footer gave us.
  let people: AttachPeopleResult | null = null;
  if (opts.people !== false && fresh.length) people = await attachDecisionMakers(fresh);

  return {
    prospects: fresh,
    people,
    rawCount: scanned,
    withEmail: fresh.length,
    withInstagram: fresh.filter((p) => p.instagram_handle).length,
    withPhone: fresh.filter((p) => p.phone).length,
    withRegistry: fresh.length, // every registry-sourced brand has its financials by construction
    droppedSameDomain: prospects.length - fresh.length,
    droppedUnaffordable: dropped,
  };
}

function domainOfUrl(url: string): string | null {
  const m = url.match(/^(?:https?:\/\/)?(?:www\.)?([^/\s]+)/i);
  return m ? m[1].toLowerCase() : null;
}

/** Maps/Ad-Library give a city; Allabolag filters by län. Only the ones we actually search. */
const COUNTY_BY_CITY: Record<string, string> = {
  Stockholm: "Stockholm",
  Gothenburg: "Västra Götaland",
  Göteborg: "Västra Götaland",
  "Malmö": "Skåne",
  Malmo: "Skåne",
  Uppsala: "Uppsala",
};

/**
 * Source brands. `searches` come from rotatingBrandSearches (Maps) and `adKeywords` from
 * rotatingBrandKeywords (Ad Library); the caller owns the cursors so re-runs march forward.
 * Pass `enrich: false` to skip the Instagram scrape when you only want to fill the funnel cheaply.
 * `gate: false` skips the Allabolag affordability check (cheaper, but that check is the whole point).
 */
export async function sourceBrands(opts: {
  searches?: BrandSearch[];
  adKeywords?: { keywords: string[]; sector?: string; countryCode?: string };
  maxPerSearch?: number;
  maxAdsPerKeyword?: number;
  enrich?: boolean;
  gate?: boolean;
  /** Decision-maker lookup (2 Apify hops per brand, bounded). Default on. */
  people?: boolean;
}): Promise<BrandSourceResult> {
  const collected: NewProspect[] = [];
  let rawCount = 0;

  // ── 1. Meta Ad Library — the budget signal ──
  if (opts.adKeywords?.keywords.length) {
    const cc = (opts.adKeywords.countryCode || "SE").toUpperCase();
    const r = await sourceFromMetaAds({
      keywords: opts.adKeywords.keywords,
      countryCode: cc,
      maxAdsPerKeyword: opts.maxAdsPerKeyword ?? 40,
      seed: { country: cc, lang: cc === "SE" ? "sv" : "en", sector: opts.adKeywords.sector },
    });
    rawCount += r.rawCount;
    for (const p of r.prospects) {
      collected.push(asBrand(p, { sector: opts.adKeywords.sector, country: cc, lang: cc === "SE" ? "sv" : "en" }));
    }
  }

  // ── 2. Google Maps — physical presence + phone numbers ──
  for (const s of opts.searches ?? []) {
    const r = await sourceFromGoogleMaps({
      searchTerms: [s.term],
      location: s.city,
      maxPerSearch: opts.maxPerSearch ?? 15,
      countryCode: s.country,
      language: s.lang,
      // A brand with no website can't be researched, scraped or pitched — drop it at source
      // rather than pay to enrich it. Free filter.
      website: "withWebsite",
      seed: { lang: s.lang, country: s.country, sector: s.sector },
    });
    rawCount += r.rawCount;
    for (const p of r.prospects) {
      collected.push(asBrand(p, { sector: s.sector, segment: s.segment, lang: s.lang, country: s.country }));
    }
  }

  // ── company-level dedupe: within the batch, then against the table ──
  const before = collected.length;
  const seen = new Set<string>();
  const batchUnique: NewProspect[] = [];
  for (const p of collected) {
    const d = domainOf(p);
    // No domain = we cannot tell it apart from an existing record; keep it, email dedupe still applies.
    if (!d) { batchUnique.push(p); continue; }
    if (seen.has(d)) continue;
    seen.add(d);
    p.company_domain = d;
    batchUnique.push(p);
  }
  const existing = await knownDomains([...seen]);
  const fresh = batchUnique.filter((p) => !p.company_domain || !existing.has(p.company_domain));
  const droppedSameDomain = before - fresh.length;

  // ── 3. Affordability gate (before enrichment — never pay to enrich a company that can't pay) ──
  const gated = opts.gate === false
    ? { kept: fresh, dropped: [] as { name: string; reason: string }[] }
    : await applyAffordabilityGate(fresh);

  // ── 4. Instagram enrichment (paid, batched, last — only on brands that cleared the gate) ──
  if (opts.enrich !== false && gated.kept.length) await enrichInstagram(gated.kept);

  // ── 5. The human. Turns info@ into a named decision-maker with a LinkedIn profile to connect to. ──
  let people: AttachPeopleResult | null = null;
  if (opts.people !== false && gated.kept.length) people = await attachDecisionMakers(gated.kept);

  return {
    prospects: gated.kept,
    people,
    rawCount,
    withEmail: gated.kept.length,
    withInstagram: gated.kept.filter((p) => p.instagram_handle).length,
    withPhone: gated.kept.filter((p) => p.phone).length,
    withRegistry: gated.kept.filter((p) => p.registry).length,
    droppedSameDomain,
    droppedUnaffordable: gated.dropped,
  };
}
