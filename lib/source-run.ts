// The sourcing engine. Lifted out of app/api/email/source/route.ts so BOTH callers can reach it:
// the Source button (the route, now a thin wrapper) and the autopilot's top-up step (lib/email-day).
// Before this split the rotation cursors and every mode lived inside the HTTP handler, which is why
// the cron could send and score but never refill the pool — it simply had no way in.

import { supabaseAdmin } from "./supabase";
import { insertProspects } from "./email-prospects";
import { sourceFromApollo, sourceFromGoogleMaps, sourceLinkedInWithEmails, sourceFromDomains, sourceFromMetaAds, type SourceResult } from "./email-source";
import { rotatingGmapsSearches, GMAPS_SECTOR_KEYS, GMAPS_CATEGORIES } from "./email-targeting";
import { sourceBrands, sourceFromRegistry } from "./brand-source";
import { rotatingRegistrySearches, REGISTRY_SECTOR_KEYS } from "./brand-registry";
import { rotatingBrandSearches, rotatingBrandKeywords, sectorKeysFor, BRAND_SECTOR_KEYS, type BrandSegment } from "./brand-targeting";
import { rotatingQueries } from "./targeting";

export interface SourceRequest {
  mode?: string; sectors?: string[]; geos?: string[]; perRun?: number; maxItems?: number;
  apolloUrl?: string; searchTerms?: string[]; location?: string; domains?: string[];
  countryCode?: string;
  // brand mode
  brandSegment?: BrandSegment; maxAds?: number; enrich?: boolean; pages?: number; people?: boolean;
}

/** Thrown for a bad request so the route can answer 400 instead of 500. */
export class SourceInputError extends Error {}

// ── rotation cursors (persisted on the latest email_source agent_run's output) ──
interface Cursors {
  gmaps?: number; linkedin?: Record<string, number>; meta?: number;
  // Brand segment keeps its OWN cursors: the service grid is ~81% exhausted in Sweden, and
  // inheriting a burnt cursor would start the new segment mid-grid for no reason.
  brandAds?: number; brandMaps?: number; registry?: number;
}
async function readCursors(): Promise<Cursors> {
  const { data } = await supabaseAdmin
    .from("agent_runs").select("output").eq("kind", "email_source")
    .order("started_at", { ascending: false }).limit(1);
  try { return JSON.parse(data?.[0]?.output ?? "{}").cursors ?? {}; } catch { return {}; }
}
async function writeRun(mode: string, cursors: Cursors, result: { inserted: number; rawCount: number }): Promise<void> {
  await supabaseAdmin.from("agent_runs").insert({
    kind: "email_source", status: "done", completed_at: new Date().toISOString(),
    output: JSON.stringify({ mode, cursors, ...result }),
  });
}

const empty = { inserted: 0, duplicates: 0, suppressed: 0, invalid: 0 };

// POST /api/email/source { mode, ... } — pull NEW prospects (with emails) via Apify + insert them.
// Modes: gmaps (Google Maps) · linkedin (ICP search + email finder) · apollo (legacy URL) · domains.

export interface SourceRunResult {
  inserted: number; duplicates: number; suppressed: number; invalid: number;
  rawCount: number; withEmail: number; searches: string[];
  [k: string]: unknown;
}

/**
 * Pull NEW prospects (with emails) via Apify and insert them.
 * Modes: gmaps · linkedin · meta_ads · brands · registry · domains · apollo.
 */
export async function runSource(body: SourceRequest): Promise<SourceRunResult> {
  const mode = body.mode ?? "gmaps";
  const cursors = await readCursors();

  let src: SourceResult;
  let usedSearches: string[] = [];
  let brandStats: Record<string, unknown> | null = null;

  if (mode === "gmaps") {
    const perRun = Math.min(Math.max(body.perRun ?? 3, 1), 12);
    const maxPer = Math.min(Math.max(body.maxItems ?? 15, 1), 60);
    // Manual override (specific term + city) OR rotate through the category×city grid.
    if (body.searchTerms?.length && body.location) {
      src = await sourceFromGoogleMaps({ searchTerms: body.searchTerms, location: body.location, maxPerSearch: maxPer });
      usedSearches = body.searchTerms.map((t) => `${t} @ ${body.location}`);
    } else {
      const { searches, nextCursor } = rotatingGmapsSearches(body.sectors ?? GMAPS_SECTOR_KEYS, perRun, cursors.gmaps ?? 0);
      const all: SourceResult = { prospects: [], rawCount: 0, withEmail: 0 };
      for (const s of searches) {
        const r = await sourceFromGoogleMaps({
          searchTerms: [s.term], location: s.city, maxPerSearch: maxPer,
          countryCode: s.country, language: s.lang, seed: { lang: s.lang, country: s.country, sector: s.sector },
        });
        all.prospects.push(...r.prospects); all.rawCount += r.rawCount; all.withEmail += r.withEmail;
        usedSearches.push(`${s.term} @ ${s.city}`);
      }
      cursors.gmaps = nextCursor;
      src = all;
    }
  } else if (mode === "linkedin") {
    const perRun = Math.min(Math.max(body.perRun ?? 2, 1), 6);
    const geos = body.geos?.length ? body.geos : ["Sweden"];
    const sectors = body.sectors?.length ? body.sectors : ["finance"];
    const liCursors = cursors.linkedin ?? {};
    const queries: { keywords: string; jobTitles?: string[]; location?: string; sector_group?: string }[] = [];
    for (const sector of sectors) {
      const { queries: qs, nextIdx } = rotatingQueries(sector, geos, liCursors[sector] ?? 0, perRun);
      queries.push(...qs.map((q) => ({ keywords: q.keywords, jobTitles: q.jobTitles, location: q.location, sector_group: q.sector_group })));
      liCursors[sector] = nextIdx;
    }
    cursors.linkedin = liCursors;
    src = await sourceLinkedInWithEmails({ queries, maxItemsPerQuery: Math.min(Math.max(body.maxItems ?? 25, 1), 50) });
    usedSearches = queries.map((q) => `${q.keywords} · ${q.location}`);
  } else if (mode === "meta_ads") {
    // Meta Ad Library: find active advertisers (budget signal) → enrich emails. Keywords come from the
    // selected sectors' category terms; rotate through them so re-runs surface new advertisers.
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
      keywords: batch, countryCode: cc, maxAdsPerKeyword: Math.min(Math.max(body.maxItems ?? 40, 1), 200),
      seed: { country: cc, lang: langByCc[cc] },
    });
    usedSearches = batch.map((k) => `${k} (ads, ${cc})`);
  } else if (mode === "brands") {
    // BRAND segment (pivot 2026-08-17). Meta Ad Library first (brands with ads running = proven
    // budget), Google Maps second (physical presence + the phone number the day-5 touch needs),
    // then one batched Instagram scrape for the numbers the email quotes back at them.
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
    brandStats = {
      withInstagram: r.withInstagram, withPhone: r.withPhone,
      droppedSameDomain: r.droppedSameDomain, withRegistry: r.withRegistry,
      droppedUnaffordable: r.droppedUnaffordable.length,
      unaffordableSample: r.droppedUnaffordable.slice(0, 8),
      // Named decision-makers + their LinkedIn profiles (lib/brand-people).
      people: r.people ?? null,
    };
    src = r;
    usedSearches = [
      ...kw.keywords.map((k) => `${k} (ads, ${cc})`),
      ...maps.searches.map((s) => `${s.term} @ ${s.city}`),
    ];
  } else if (mode === "registry") {
    // Allabolag: the only engine that qualifies on AFFORDABILITY before spending anything.
    const perRun = Math.min(Math.max(body.perRun ?? 4, 1), 12);
    const sectors = body.sectors?.length ? body.sectors : REGISTRY_SECTOR_KEYS;
    const { searches, nextCursor } = rotatingRegistrySearches(sectors, perRun, cursors.registry ?? 0);
    cursors.registry = nextCursor;
    const r = await sourceFromRegistry({
      searches,
      perPage: Math.min(Math.max(body.maxItems ?? 25, 1), 50),
      pages: Math.min(Math.max(body.pages ?? 2, 1), 5),
      enrich: body.enrich !== false,
      people: body.people !== false,
    });
    brandStats = {
      withInstagram: r.withInstagram, withPhone: r.withPhone,
      droppedSameDomain: r.droppedSameDomain, withRegistry: r.withRegistry,
      droppedUnaffordable: r.droppedUnaffordable.length,
      unaffordableSample: r.droppedUnaffordable.slice(0, 8),
      // Named decision-makers + their LinkedIn profiles (lib/brand-people).
      people: r.people ?? null,
    };
    src = r;
    usedSearches = searches.map((s) => `${s.keyword} @ ${s.county}`);
  } else if (mode === "domains") {
    if (!body.domains?.length) throw new SourceInputError("domains are required");
    src = await sourceFromDomains(body.domains);
  } else if (mode === "apollo") {
    if (!body.apolloUrl) throw new SourceInputError("apolloUrl is required");
    src = await sourceFromApollo({ apolloUrl: body.apolloUrl, maxItems: Math.min(Math.max(body.maxItems ?? 50, 1), 500) });
  } else {
    throw new SourceInputError(`unknown mode: ${mode}`);
  }

  const result = src.prospects.length ? await insertProspects(src.prospects) : { ...empty };
  await writeRun(mode, cursors, { inserted: result.inserted, rawCount: src.rawCount });
  return { ...result, rawCount: src.rawCount, withEmail: src.withEmail, searches: usedSearches, ...(brandStats ?? {}) };
}
