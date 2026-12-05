// Sourcing NEW prospects (with verified emails) via Apify — the scalable path beyond Adam's
// existing Apollo export. Adam pastes an Apollo *people-search URL* (his saved ICP filter) and an
// Apollo-scraper actor returns the matching people + emails. Actor + field names vary across
// Apify builds, so everything is mapped defensively and the actor id is configurable.
//
// COST NOTE: these actors charge per result — this is the only paid step in the email pipeline.
// It never runs on its own; only when Adam explicitly triggers a source run.

import { readFileSync } from "fs";
import type { NewProspect } from "./email-prospects";
import type { EmailLanguage } from "./email-types";
import { searchProfiles, HEADCOUNT_CODES, type ApifySearchProfile } from "./apify";
import { instagramHandleFromUrl } from "./brand-signals";
import { HOME } from "@/lib/runtime";

let cachedToken: string | null = null;
function apifyToken(): string {
  if (cachedToken) return cachedToken;
  if (process.env.APIFY_API_KEY) return (cachedToken = process.env.APIFY_API_KEY);
  if (process.env.APIFY_TOKEN) return (cachedToken = process.env.APIFY_TOKEN);
  try {
    const raw = readFileSync(`${HOME}/Documents/Claude/.env.api`, "utf8");
    for (const line of raw.split("\n")) {
      const m = line.match(/^\s*APIFY[A-Z_]*\s*=\s*(.*)\s*$/);
      if (m) return (cachedToken = m[1].replace(/^["']|["']$/g, "").trim());
    }
  } catch {}
  throw new Error("APIFY_API_KEY not set (env or the workspace .env.api)");
}

// Default Apollo scraper. Overridable via APOLLO_APIFY_ACTOR when Adam settles on the actor he
// keeps in his Apify account (e.g. code_crafter~apollo-io-scraper, jljajp~apollo-io-scraper).
const DEFAULT_ACTOR = process.env.APOLLO_APIFY_ACTOR || "code_crafter~apollo-io-scraper";

async function runActor<T = Record<string, unknown>>(actor: string, input: Record<string, unknown>): Promise<T[]> {
  const res = await fetch(
    `https://api.apify.com/v2/acts/${actor}/run-sync-get-dataset-items?token=${apifyToken()}`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) }
  );
  if (!res.ok) throw new Error(`Apify ${actor} HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T[];
}

// ── defensive field access ───────────────────────────────────────────────────
type Rec = Record<string, unknown>;
function str(v: unknown): string | null {
  if (typeof v === "string" && v.trim()) return v.trim();
  if (typeof v === "number") return String(v);
  return null;
}
function pick(o: Rec, ...keys: string[]): string | null {
  for (const k of keys) {
    const parts = k.split(".");
    let cur: unknown = o;
    for (const p of parts) cur = (cur && typeof cur === "object") ? (cur as Rec)[p] : undefined;
    const s = str(cur);
    if (s) return s;
  }
  return null;
}

function langFromCountry(country: string | null): EmailLanguage {
  const c = (country ?? "").toLowerCase();
  return c === "se" || c.includes("sweden") || c.includes("sverige") ? "sv" : "en";
}

/** Map one Apollo-scraper result to a prospect row. Returns null if there's no email. */
export function mapApolloItem(item: Rec): NewProspect | null {
  const email = pick(item, "email", "work_email", "personal_email", "emailAddress");
  if (!email || !email.includes("@")) return null;
  const country = pick(item, "country", "organization.country", "location.country");
  const website = pick(item, "organization.website_url", "website_url", "organization_website", "website");
  return {
    email: email.toLowerCase(),
    first_name: pick(item, "first_name", "firstName"),
    last_name: pick(item, "last_name", "lastName"),
    full_name: pick(item, "name", "full_name", "fullName"),
    title: pick(item, "title", "headline", "job_title"),
    company: pick(item, "organization_name", "organization.name", "company", "company_name"),
    company_domain: pick(item, "organization.primary_domain", "primary_domain", "domain"),
    website,
    linkedin_url: pick(item, "linkedin_url", "person.linkedin_url", "linkedinUrl"),
    location: [pick(item, "city"), pick(item, "state"), country].filter(Boolean).join(", ") || null,
    country,
    language: langFromCountry(country),
    industry: pick(item, "industry", "organization.industry"),
    source: "apollo_apify",
    raw: item,
  };
}

function domainFromWebsite(website: string | null): string | null {
  if (!website) return null;
  const m = website.match(/^(?:https?:\/\/)?(?:www\.)?([^/\s]+)/i);
  return m ? m[1].toLowerCase() : null;
}
function firstEmail(v: unknown): string | null {
  if (Array.isArray(v)) { for (const e of v) { const s = str(e); if (s && s.includes("@")) return s.toLowerCase(); } return null; }
  const s = str(v); return s && s.includes("@") ? s.toLowerCase() : null;
}

export interface SourceResult { prospects: NewProspect[]; rawCount: number; withEmail: number;
  /** Per-query page cursors, present only on the LinkedIn engine. See sourceLinkedInWithEmails(). */
  pageOutcomes?: PageOutcome[];
  /** Profiles the search returned that we already had, and therefore did not pay to enrich. */
  knownSkipped?: number }

/** What one search query consumed, so its cursor can be advanced (or rewound) for the next run. */
export interface PageOutcome { pageKey: string; startPage: number; pagesTaken: number; found: number }

// ── Google Maps → local businesses with emails (lukaskrivka/google-maps-with-contact-details) ──
const GMAPS_ACTOR = process.env.GMAPS_APIFY_ACTOR || "lukaskrivka~google-maps-with-contact-details";

/** Map one Google Maps place (with contact details) to a prospect. Returns null if no email. */
export function mapGmapsPlace(item: Rec, seed?: { lang?: string; country?: string; sector?: string }): NewProspect | null {
  const email = firstEmail(item.emails) ?? firstEmail(item.email);
  if (!email) return null;
  const website = pick(item, "website", "url", "website");
  const country = pick(item, "countryCode", "country") ?? seed?.country ?? null;
  const city = pick(item, "city");
  const state = pick(item, "state");
  const li = pick(item, "linkedIns.0", "linkedin", "linkedInUrl");
  return {
    email,
    full_name: null, // Maps gives the business, not a named person
    first_name: null,
    last_name: null,
    title: null,
    company: pick(item, "title", "name", "businessName"),
    company_domain: pick(item, "domain") ?? domainFromWebsite(website),
    website: website ?? null,
    linkedin_url: li,
    location: [city, state, country].filter(Boolean).join(", ") || pick(item, "address"),
    country,
    language: (seed?.lang as "sv" | "en") ?? (country === "SE" ? "sv" : "en"),
    industry: pick(item, "categoryName", "category") ?? seed?.sector ?? null,
    source: "gmaps",
    // The contact crawl hands these over for free — taking them here saves a per-brand HTTP fetch
    // (Instagram) and is the only source of a phone number anywhere in the pipeline.
    instagram_handle: instagramHandleFromUrl(pick(item, "instagrams.0")),
    phone: pick(item, "phone", "phoneUnformatted", "phones.0"),
    raw: item,
  };
}

/**
 * Run a Google Maps search (one location per run) and map places with emails to prospects.
 * `searchTerms` = category phrases (e.g. ["real estate agency"]); `location` = "Stockholm, Sweden".
 */
export async function sourceFromGoogleMaps(opts: {
  searchTerms: string[]; location: string; maxPerSearch?: number;
  language?: string; countryCode?: string; seed?: { lang?: string; country?: string; sector?: string };
  /** "withWebsite" drops places with no site — free, and a place with no site is useless to us. */
  website?: "allPlaces" | "withWebsite" | "withoutWebsite";
}): Promise<SourceResult> {
  const input: Record<string, unknown> = {
    searchStringsArray: opts.searchTerms,
    locationQuery: opts.location,
    maxCrawledPlacesPerSearch: Math.min(Math.max(opts.maxPerSearch ?? 20, 1), 200),
    language: opts.language ?? "en",
    website: opts.website ?? "allPlaces",
    // NOTE: `scrapeContacts` used to be set here. It is NOT a field on this actor and was silently
    // ignored — the website contact crawl (emails / instagrams / linkedIns) is built in and always
    // on. Removed 2026-08-17 so nobody trusts it again.
  };
  // ⚠ The actor's countryCode enum is LOWERCASE ("se", not "SE"). Uppercase 400s with
  // "Field input.countryCode must be equal to one of the allowed values". Our city grids store
  // ISO codes uppercase, so normalise here rather than at every call site.
  if (opts.countryCode) input.countryCode = opts.countryCode.toLowerCase();
  const items = await runActor<Rec>(GMAPS_ACTOR, input);
  const prospects = items.map((it) => mapGmapsPlace(it, opts.seed)).filter((p): p is NewProspect => !!p);
  return { prospects, rawCount: items.length, withEmail: prospects.length };
}

// ── LinkedIn ICP → email (harvestapi search → vulnv/linkedin-email-finder) ──
const LI_EMAIL_ACTOR = process.env.LINKEDIN_EMAIL_APIFY_ACTOR || "vulnv~linkedin-email-finder";

function normUrl(u: string | null | undefined): string | null {
  if (!u) return null;
  const m = String(u).match(/linkedin\.com\/in\/([^/?#]+)/i);
  return m ? m[1].toLowerCase() : String(u).toLowerCase();
}

/** Find emails for a list of LinkedIn profile URLs. Returns a map slug/url → email. */
export async function findLinkedInEmails(urls: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!urls.length) return out;
  const items = await runActor<Rec>(LI_EMAIL_ACTOR, { urls });
  for (const it of items) {
    const email = firstEmail(it.email) ?? firstEmail(it.emails) ?? firstEmail(it.workEmail);
    const url = pick(it, "linkedinUrl", "profileUrl", "url", "input", "linkedin_url", "publicProfileUrl");
    const key = normUrl(url);
    if (email && key) out.set(key, email);
  }
  return out;
}

/**
 * Source people from the LinkedIn ICP (harvestapi search) then attach emails via the finder.
 * `queries` come from the LinkedIn targeting rotation. Only people an email was found for are kept.
 */
/**
 * ICP FILTERING AT THE SOURCE.
 *
 * `searchProfiles` has accepted `companyHeadcount` and `excludeJobTitles` since Phase 0, and NO
 * CALLER HAS EVER PASSED THEM. Its own comment says why that matters: "the native filters below are
 * free — they narrow the result set BEFORE the $0.004/profile charge, unlike our post-hoc pre-filter
 * and rubric which pay first and drop after."
 *
 * So the pipeline has been paying to discover people at one-person companies and then dropping them
 * afterwards — which is exactly the failure Adam described: warm replies from businesses too small to
 * work with. Filtering at the source both improves the pool and cuts the discovery bill.
 *
 * Defaults are deliberate, not neutral: 11-200 employees (C, D) is the band where the founder still
 * answers their own messages and there is budget behind them, and the exclusions are the roles that
 * are never buyers.
 */
export const DEFAULT_HEADCOUNT = [HEADCOUNT_CODES.h11_50, HEADCOUNT_CODES.h51_200] as string[];
export const DEFAULT_EXCLUDE_TITLES = [
  "Student", "Intern", "Trainee", "Praktikant", "Assistant", "Recruiter", "Rekryterare",
  "Freelance", "Frilans", "Seeking", "Open to work", "Consultant at",
];

export async function sourceLinkedInWithEmails(opts: {
  /**
   * ⚠ `pageKey` / `startPage` ARE NOT DECORATION — THEY ARE THE ONLY THING THAT BUYS NEW PEOPLE.
   *
   * rotatingQueries() has always stamped every query with a `pageKey` and the page to resume from,
   * and this function used to drop both on the floor: it rebuilt the searchProfiles() call by hand
   * with query/location/titles/headcount and nothing else. So every automatic run bought page 1 of
   * the same term again. Measured 2026-09-08 on a live connect refill: 50 profiles found, 33
   * already in the database, 2 new — the lane was paying full price to re-buy people it had.
   *
   * They are forwarded now, and `pageOutcomes` reports back what each query actually consumed so
   * the caller can advance that query's cursor and the NEXT run starts where this one stopped.
   */
  queries: {
    keywords: string; jobTitles?: string[]; location?: string; sector_group?: string;
    pageKey?: string; startPage?: number; takePages?: number;
    /** The language to stamp on everyone this query finds. A Swedish city is still Sweden. */
    lang?: "sv" | "en";
  }[];
  maxItemsPerQuery?: number;
  /** Headcount buckets to keep. Defaults to 11-200; pass [] to disable the filter entirely. */
  companyHeadcount?: string[];
  excludeJobTitles?: string[];
  /**
   * Drop anyone whose email the finder could not resolve. TRUE for the email lane, which writes to
   * `email_prospects` and is keyed on the address. FALSE for the outreach lane, which writes to
   * `contacts` — see the note on the drop below.
   */
  requireEmail?: boolean;
  /**
   * "Which of these profiles do we already have?" — asked BEFORE the email finder runs.
   *
   * ⚠ THE SEARCH IS NOT THE ONLY THING THAT COSTS MONEY. The email finder is billed per URL, and
   * this function used to hand it every profile the search returned, including the ones already in
   * the database. Measured 2026-09-09: 14 of 23 profiles in one run were already known, so 60% of
   * that run's enrichment bill bought addresses for people Adam had had for weeks — and the run
   * reported them as "merged", which reads like harmless de-duplication rather than money spent.
   *
   * The caller decides what "known" means, because the two lanes have different tables. Omitted =
   * enrich everything, which is what this did before.
   */
  known?: (urls: string[]) => Promise<Set<string>>;
}): Promise<SourceResult> {
  const headcount = opts.companyHeadcount ?? DEFAULT_HEADCOUNT;
  const exclude = opts.excludeJobTitles ?? DEFAULT_EXCLUDE_TITLES;

  const people: { p: ApifySearchProfile; sector?: string; location?: string; lang?: string }[] = [];
  const pageOutcomes: PageOutcome[] = [];
  for (const q of opts.queries) {
    const pagesTaken = Math.max(1, q.takePages ?? 1);
    const found = await searchProfiles({
      query: q.keywords, location: q.location, jobTitles: q.jobTitles,
      maxItems: (opts.maxItemsPerQuery ?? 25) * pagesTaken,
      companyHeadcount: headcount.length ? headcount : undefined,
      excludeJobTitles: exclude.length ? exclude : undefined,
      takePages: q.takePages,
      startPage: q.startPage,
    });
    // A page that returns nothing is the end of that term's results, not a reason to keep paying
    // to walk further into an empty list: the caller reads `found === 0` and rewinds to page 1,
    // where LinkedIn's index will have moved on by the time the rotation comes back around.
    if (q.pageKey) {
      pageOutcomes.push({ pageKey: q.pageKey, startPage: q.startPage ?? 1, pagesTaken, found: found.length });
    }
    for (const p of found) people.push({ p, sector: q.sector_group, location: q.location, lang: q.lang });
  }
  // Build the URL list to look up.
  const urlOf = (p: ApifySearchProfile): string | null =>
    p.linkedinUrl || p.publicProfileUrl || p.profileUrl || p.url ||
    (p.publicIdentifier ? `https://www.linkedin.com/in/${p.publicIdentifier}` : null);
  const urls = [...new Set(people.map(({ p }) => urlOf(p)).filter((u): u is string => !!u))];
  // Already-known profiles still go through the mapping below — upsertContact() merges them and a
  // refreshed headline or employer is worth having — they just do not go through the paid finder.
  const knownUrls = opts.known ? await opts.known(urls) : new Set<string>();
  const fresh = urls.filter((u) => !knownUrls.has(normUrl(u) ?? u));
  const emails = await findLinkedInEmails(fresh);

  const prospects: NewProspect[] = [];
  for (const { p, sector, location, lang } of people) {
    const url = urlOf(p);
    const email = url ? emails.get(normUrl(url)!) : undefined;
    // ⚠ NO EMAIL IS NOT A REASON TO THROW SOMEONE AWAY.
    //
    // This was an unconditional `continue`, and it was silently capping the LinkedIn lane's whole
    // supply: the search actor returns a profile, the email finder fails to resolve an address for
    // maybe half of them, and every one of those was discarded — profiles we had already PAID for,
    // on the one channel that has ever produced a booking. Email is a bonus here, not the identity.
    // The caller decides: the email lane requires it (that table is keyed on the address), the
    // outreach lane does not, and a LinkedIn-only contact simply carries email_status 'unknown'
    // while its email touches skip until an address turns up.
    if (!email && opts.requireEmail !== false) continue;
    // Without an email the LinkedIn URL is the only identity this person has, so a row without one
    // is not a contact, it is a name — and upsertContact() would have no key to merge it on.
    if (!email && !url) continue;
    const company = p.companyName ?? p.currentPosition?.[0]?.companyName ?? null;
    prospects.push({
      email: email ?? null,
      full_name: (p.name ?? [p.firstName, p.lastName].filter(Boolean).join(" ")) || null,
      first_name: p.firstName ?? null,
      last_name: p.lastName ?? null,
      title: p.headline ?? p.currentPosition?.[0]?.position ?? null,
      company,
      company_domain: null,
      website: null,
      linkedin_url: url,
      location: location ?? null,
      country: location ?? null,
      // ⚠ THE CONNECT LANE READS `language` AND NOTHING ELSE SETS IT.
      //
      // This was `null`, and null is not a missing field here — it is a disqualification. The
      // connect pool (lib/track-board.ts) filters `contacts.language = 'sv'` in SQL and
      // qualifiesForConnect() refuses anyone who is not 'sv' ("every reply and every booking so
      // far has been Swedish"). So every person this actor found in Sweden landed in the database
      // invisible to the board that was supposed to work them, and no amount of sourcing could
      // refill the Connect Today column. The geo is the query we asked for — carry it.
      //
      // ⚠ AND A SWEDISH CITY IS SWEDEN. Testing the location text for "sweden" was right while the
      // only geo ever searched was "Sweden"; the moment the engine started rotating through
      // Stockholm, Göteborg and Malmö to get past LinkedIn's per-search result cap, every person it
      // found in those cities landed as `en` and was refused by the connect gate as "not Swedish".
      // 83 contacts on 2026-09-10. The caller knows what it asked for, so it says so: `lang` is the
      // query's own language, and the text test is only the fallback for callers that pass none.
      language: (lang as "sv" | "en" | undefined)
        ?? (location && /sweden|sverige/i.test(location) ? "sv" : "en"),
      industry: sector ?? null,
      source: "linkedin_email",
      raw: p as Rec,
    });
  }
  return { prospects, rawCount: people.length, withEmail: prospects.length, pageOutcomes,
    knownSkipped: urls.length - fresh.length };
}

// ── Meta / Facebook Ad Library → active advertisers (budget signal) → email ──
const META_ADS_ACTOR = process.env.META_ADS_APIFY_ACTOR || "curious_coder~facebook-ads-library-scraper";

/** Build a Facebook Ad Library keyword-search URL. */
export function adLibraryUrl(keyword: string, countryCode = "SE"): string {
  const q = encodeURIComponent(keyword);
  return `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=${countryCode}&q=${q}&search_type=keyword_unordered&media_type=all`;
}

/**
 * The exact `urls` payload the Ad Library actor expects: `[{ url }]`, never bare strings.
 * Extracted so the shape is unit-testable without spending Apify credits to find out.
 */
export function metaAdsUrls(keywords: string[], countryCode = "SE"): { url: string }[] {
  return keywords.map((k) => ({ url: adLibraryUrl(k, countryCode) }));
}

/** Pull a website domain out of an ad record (advertisers' ads usually link to their landing page). */
function domainFromAd(ad: Rec): string | null {
  const snap = (ad.snapshot ?? ad) as Rec;
  const candidates = [
    pick(snap, "link_url", "linkUrl"),
    pick(snap, "caption"),               // display domain, e.g. "acme.com"
    pick(ad, "link_url", "linkUrl"),
  ];
  for (const c of candidates) {
    const d = domainFromWebsite(c);
    // ignore facebook/instagram self-links
    if (d && !/facebook\.com|instagram\.com|fb\.me|l\.facebook/.test(d)) return d;
  }
  return null;
}

/**
 * Source via the Meta Ad Library: find businesses ACTIVELY running ads (they have budget + value
 * marketing), aggregate ads per advertiser, pull each advertiser's domain, then enrich domain→email.
 * `adCount` (ads currently running) is stored in raw and boosts the buying-power score.
 *
 * ⚠ GEO CAVEAT: the Ad Library's `country` is where the ad is SHOWN, not where the advertiser is
 * based. A country=SE search returns foreign brands advertising into Sweden (a live test surfaced
 * a US skincare brand). The brand rubric disqualifies non-Nordic companies, so they don't reach
 * outreach — but they are paid for at source and again at enrichment. Google Maps is the geo-clean
 * engine; treat Ad Library as the budget-signal engine and expect some spill.
 */
export async function sourceFromMetaAds(opts: {
  keywords: string[]; countryCode?: string; maxAdsPerKeyword?: number;
  seed?: { lang?: string; country?: string; sector?: string };
}): Promise<SourceResult> {
  // ⚠ `urls` uses Apify's `requestListSources` editor, so it takes {url} OBJECTS, not strings.
  // Passing strings returns HTTP 400 "Items in input.urls at positions [0,1,2] do not contain
  // valid URLs" — which is what this mode did on every run until 2026-08-17.
  const urls = metaAdsUrls(opts.keywords, opts.countryCode ?? "SE");
  const ads = await runActor<Rec>(META_ADS_ACTOR, {
    urls,
    // Per-URL cap. `count` is a GLOBAL cap and the actor's own docs say to leave it empty when
    // limiting per source — with several keywords in one run, a global cap starves the later ones.
    // ⚠ This cap is SOFT: a live run with limitPerSource=2 returned 30 items. Östlund is per
    // result, so treat it as a hint, not a budget guarantee, and keep keyword counts low.
    limitPerSource: Math.min(Math.max(opts.maxAdsPerKeyword ?? 40, 1), 300),
    scrapeAdDetails: true,
    "scrapePageAds.activeStatus": "active", // enum is all|active|inactive
  });

  // Aggregate by advertiser page → count ads (budget) + resolve a domain.
  const byPage = new Map<string, { name: string | null; domain: string | null; count: number }>();
  for (const ad of ads) {
    const pageId = pick(ad, "pageId", "page_id", "snapshot.page_id") ?? pick(ad, "pageName", "snapshot.page_name") ?? "";
    if (!pageId) continue;
    const entry = byPage.get(pageId) ?? { name: pick(ad, "pageName", "snapshot.page_name", "page_name"), domain: null, count: 0 };
    entry.count += 1;
    if (!entry.domain) entry.domain = domainFromAd(ad);
    if (!entry.name) entry.name = pick(ad, "pageName", "snapshot.page_name", "page_name");
    byPage.set(pageId, entry);
  }

  // Enrich the advertiser domains → emails.
  const advertisers = [...byPage.values()].filter((a) => a.domain);
  const domainToAds = new Map<string, { name: string | null; count: number }>();
  for (const a of advertisers) domainToAds.set(a.domain!, { name: a.name, count: a.count });
  const domains = [...domainToAds.keys()];

  const enriched = domains.length ? await sourceFromDomains(domains) : { prospects: [], rawCount: 0, withEmail: 0 };
  // Attach the ad-count + advertiser name to each enriched prospect (matched by domain).
  const prospects: NewProspect[] = enriched.prospects.map((p) => {
    const meta = p.company_domain ? domainToAds.get(p.company_domain) : undefined;
    return {
      ...p,
      company: p.company ?? meta?.name ?? null,
      country: p.country ?? opts.seed?.country ?? null,
      language: (opts.seed?.lang as "sv" | "en") ?? null,
      industry: p.industry ?? opts.seed?.sector ?? null,
      source: "meta_ads",
      raw: { ...(p.raw as Rec | null ?? {}), adCount: meta?.count ?? null, advertiser: meta?.name ?? null },
    };
  });
  return { prospects, rawCount: ads.length, withEmail: prospects.length };
}

// ── generic domain → emails (caprolok/website-email-phone-finder) ──
const DOMAIN_EMAIL_ACTOR = process.env.DOMAIN_EMAIL_APIFY_ACTOR || "caprolok~website-email-phone-finder";

/** Find emails behind a list of company domains. Returns prospects (business-level). */
export async function sourceFromDomains(domains: string[]): Promise<SourceResult> {
  if (!domains.length) return { prospects: [], rawCount: 0, withEmail: 0 };
  const items = await runActor<Rec>(DOMAIN_EMAIL_ACTOR, { domains });
  const prospects: NewProspect[] = [];
  for (const it of items) {
    const email = firstEmail(it.emails) ?? firstEmail(it.email);
    if (!email) continue;
    const domain = pick(it, "domain", "website", "url");
    prospects.push({
      email: email ?? null, full_name: null, first_name: null, last_name: null, title: null,
      company: pick(it, "companyName", "name", "title"), company_domain: domainFromWebsite(domain),
      website: domain, linkedin_url: null, location: null, country: null, language: null,
      industry: null, source: "apify_email", raw: it,
    });
  }
  return { prospects, rawCount: items.length, withEmail: prospects.length };
}

/**
 * Run an Apollo people-search via Apify. Pass the Apollo search URL (from Adam's saved filter) or
 * free-form input the actor understands. `maxItems` caps cost. Field name for the URL varies by
 * actor, so we send several common aliases.
 */
export async function sourceFromApollo(opts: {
  apolloUrl?: string;
  actorId?: string;
  maxItems?: number;
  extraInput?: Record<string, unknown>;
}): Promise<SourceResult> {
  const actor = opts.actorId || DEFAULT_ACTOR;
  const maxItems = opts.maxItems ?? 50;
  const input: Record<string, unknown> = { totalRecords: maxItems, maxItems, count: maxItems, ...opts.extraInput };
  if (opts.apolloUrl) {
    // Different actors read the search URL under different keys — send the common ones.
    input.url = opts.apolloUrl;
    input.searchUrl = opts.apolloUrl;
    input.startUrls = [{ url: opts.apolloUrl }];
  }
  const items = await runActor<Rec>(actor, input);
  const prospects = items.map(mapApolloItem).filter((p): p is NewProspect => !!p);
  return { prospects, rawCount: items.length, withEmail: prospects.length };
}
