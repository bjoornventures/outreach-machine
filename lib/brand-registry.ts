// Allabolag — the affordability gate.
//
// THE FILTER THAT WAS MISSING. Every previous outreach run qualified on job title, follower count
// and vibe, and produced a pipeline of people who were never going to pay 50k/mån. Swedish AB
// financials are public, so "can they afford me" is a lookup, not a guess.
//
// One search call returns revenue, profit, employees, org number, county, industry and the
// registered board contact. No second hop needed — the details actor is not required.
//
// ⚠ RESULTS COME BACK REVENUE-SORTED DESCENDING. Page 1 of any consumer-goods keyword is H&M,
// Boozt, Kappahl, Gant, Acne Studios — precisely the companies Adam has no business pitching.
// The qualified band lives further down, which is why `startPage` matters more here than in any
// other source we run.

import { supabaseAdmin as db } from "./supabase";
import { readFileSync } from "fs";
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

const ACTOR = process.env.ALLABOLAG_APIFY_ACTOR || "ecomscrape~allabolag-business-search-scraper-ppe";

/** Swedish counties the actor accepts, in the order worth working. */
export const COUNTIES = [
  "Stockholm", "Västra Götaland", "Skåne", "Uppsala", "Östergötland", "Halland", "Jönköping",
] as const;

export interface RegistryRecord {
  name: string;
  orgnr: string | null;
  /** Revenue in thousands of SEK, straight from the filing. 24612 = 24.6 MSEK. */
  revenue_ksek: number | null;
  profit_ksek: number | null;
  employees: number | null;
  county: string | null;
  municipality: string | null;
  industry: string | null;
  /** Registered board member / VD. A real human name, free, on 100% of records. */
  contact_name: string | null;
  contact_role: string | null;
  home_page: string | null;
  email: string | null;
  phone: string | null;
  accounts_date: string | null;
  allabolag_url: string | null;
}

/**
 * The affordability band, agreed with Adam 2026-08-17.
 *
 * Revenue 10–200 MSEK: 50k/mån is 600k/år. At 10 MSEK that's 6% of revenue — the top of what a
 * founder will defend internally. Above 200 MSEK they have an agency of record and a marketing
 * team who will read Adam as a threat rather than a supplier.
 *
 * Employees 5–100: below 5 there is usually no marketing budget line at all; above 100 there is an
 * in-house creative function and a procurement process.
 */
export const BAND = { minRevenueKsek: 10_000, maxRevenueKsek: 200_000, minEmployees: 5, maxEmployees: 100 };

function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const n = Number(v.replace(/\s/g, "").replace(",", "."));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}
function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

type Rec = Record<string, unknown>;

export function mapRegistry(item: Rec): RegistryRecord {
  const loc = (item.location ?? {}) as Rec;
  const ind = (item.current_industry ?? {}) as Rec;
  const cp = (item.contact_person ?? {}) as Rec;
  return {
    name: str(item.name) ?? str(item.legal_name) ?? "",
    orgnr: str(item.orgnr),
    revenue_ksek: num(item.revenue),
    profit_ksek: num(item.profit),
    employees: num(item.employees),
    county: str(loc.county),
    municipality: str(loc.municipality),
    industry: str(ind.name),
    contact_name: str(cp.name),
    contact_role: str(cp.role),
    home_page: str(item.home_page),
    email: str(item.email),
    phone: str(item.phone) ?? str(item.mobile),
    accounts_date: str(item.company_accounts_last_updated_date),
    allabolag_url: str(item.url),
  };
}

/** Does this company sit in the band Adam can actually sell to and get paid by? */
export function qualifies(r: RegistryRecord): boolean {
  if (r.revenue_ksek === null || r.employees === null) return false;
  return (
    r.revenue_ksek >= BAND.minRevenueKsek &&
    r.revenue_ksek <= BAND.maxRevenueKsek &&
    r.employees >= BAND.minEmployees &&
    r.employees <= BAND.maxEmployees
  );
}

/** Why a company failed the gate — shown in the dashboard so the filter is inspectable, not magic. */
export function rejectReason(r: RegistryRecord): string | null {
  if (r.revenue_ksek === null || r.employees === null) return "no filed accounts";
  if (r.revenue_ksek > BAND.maxRevenueKsek) return `too big (${Math.round(r.revenue_ksek / 1000)} MSEK)`;
  if (r.revenue_ksek < BAND.minRevenueKsek) return `too small (${Math.round(r.revenue_ksek / 1000)} MSEK)`;
  if (r.employees > BAND.maxEmployees) return `too many staff (${r.employees})`;
  if (r.employees < BAND.minEmployees) return `too few staff (${r.employees})`;
  return null;
}

/** Strip legal suffixes and punctuation so "Brodway & Son Aktiebolag" ≈ "Broadway & Sons". */
function normName(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/\b(ab|aktiebolag|handelsbolag|hb|kb|publ|group|sverige|sweden)\b/g, " ")
    .replace(/[^a-zåäöéü0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 2);
}

/**
 * Guard against the fuzzy-search mismatch. Allabolag's keyword search happily returned
 * "Wellton and Wellton AB" for "We got cookies" — a confidently wrong record, which is the same
 * failure that produced the wrong-company banner. Require real token overlap before believing a
 * company's financials belong to the brand we're looking at.
 */
export function nameMatches(query: string, candidate: string): boolean {
  const a = normName(query);
  const b = normName(candidate);
  if (!a.length || !b.length) return false;
  const setB = new Set(b);
  // Count a token as shared if it matches exactly or one is a prefix of the other (≥4 chars),
  // which covers Swedish spelling drift like "Brodway" vs "Broadway".
  const shared = a.filter((t) => setB.has(t) || b.some((u) => (t.length >= 4 || u.length >= 4) && (t.startsWith(u) || u.startsWith(t)))).length;
  return shared / Math.min(a.length, b.length) >= 0.5;
}

async function runSearch(input: Rec): Promise<Rec[]> {
  const res = await fetch(
    `https://api.apify.com/v2/acts/${ACTOR}/run-sync-get-dataset-items?token=${apifyToken()}`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) }
  );
  if (!res.ok) throw new Error(`Apify ${ACTOR} HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as Rec[];
}

export interface RegistrySearchResult {
  qualified: RegistryRecord[];
  rejected: { name: string; reason: string }[];
  scanned: number;
}

/**
 * Search one (keyword × county) and return only companies inside the band.
 *
 * `startPage` is the important knob: page 1 is always the giants, so a run that starts at page 1
 * spends its budget confirming that H&M is too big. Start at 2–3 for any consumer-goods keyword.
 */
export async function searchRegistry(opts: {
  keyword: string;
  county: string;
  perPage?: number;
  startPage?: number;
  pages?: number;
}): Promise<RegistrySearchResult> {
  const qualified: RegistryRecord[] = [];
  const rejected: { name: string; reason: string }[] = [];
  let scanned = 0;

  const pages = Math.min(Math.max(opts.pages ?? 1, 1), 6);
  const start = Math.max(opts.startPage ?? 2, 1);

  for (let i = 0; i < pages; i++) {
    const items = await runSearch({
      keyword: opts.keyword,
      country: opts.county,
      page: start + i,
      max_items_per_url: Math.min(Math.max(opts.perPage ?? 25, 1), 50),
    });
    if (!items.length) break;
    scanned += items.length;
    for (const it of items) {
      const r = mapRegistry(it);
      if (!r.name) continue;
      if (qualifies(r)) qualified.push(r);
      else rejected.push({ name: r.name, reason: rejectReason(r) ?? "unknown" });
    }
  }
  return { qualified, rejected, scanned };
}

export interface CompanyLookup {
  record: RegistryRecord | null;
  verdict: "qualified" | "rejected" | "no_match" | "unverified";
  reason: string | null;
}

/**
 * Look a known company up by name and decide whether it clears the affordability band.
 * Used to gate brands that arrived from Google Maps or the Ad Library, where we have a real
 * company name but no financials.
 *
 * Returns "unverified" rather than a verdict when the best candidate's name doesn't actually match
 * — better to send an unqualified email than to price a pitch off another company's accounts.
 */
export async function lookupCompany(name: string, county?: string): Promise<CompanyLookup> {
  // Never pay to ask the same question twice. See migration 0021: companies repeat constantly
  // (several people at one employer, a re-score of the pool), and a miss is worth caching as much
  // as a hit — a company with no Swedish record is the one that would otherwise be re-queried
  // forever. Cache failures are swallowed: this must never be the reason a lookup fails.
  const key = normName(name).join(" ");
  if (key) {
    const { data } = await db.from("registry_cache").select("record,verdict,reason").eq("name_key", key).maybeSingle();
    if (data) {
      return {
        record: (data.record as RegistryRecord | null) ?? null,
        verdict: data.verdict as CompanyLookup["verdict"],
        reason: (data.reason as string | null) ?? null,
      };
    }
  }

  const result = await lookupCompanyUncached(name, county);

  if (key) {
    await db.from("registry_cache").upsert({
      name_key: key,
      org_number: result.record?.orgnr ?? null,
      record: result.record as unknown as Record<string, unknown> | null,
      verdict: result.verdict,
      reason: result.reason,
      looked_up_at: new Date().toISOString(),
    }, { onConflict: "name_key" }).then(
      ({ error }) => { if (error) console.warn(`[registry] cache write failed for "${name}": ${error.message}`); },
      () => {},
    );
  }
  return result;
}

async function lookupCompanyUncached(name: string, county?: string): Promise<CompanyLookup> {
  const items = await runSearch({
    keyword: name,
    ...(county ? { country: county } : {}),
    max_items_per_url: 5,
    page: 1,
  });
  if (!items.length) return { record: null, verdict: "no_match", reason: "no Allabolag record" };

  const mapped = items.map(mapRegistry).filter((r) => r.name);
  const match = mapped.find((r) => nameMatches(name, r.name));
  if (!match) {
    return { record: null, verdict: "unverified", reason: `no name match (best: ${mapped[0]?.name ?? "—"})` };
  }
  return qualifies(match)
    ? { record: match, verdict: "qualified", reason: null }
    : { record: match, verdict: "rejected", reason: rejectReason(match) };
}

/**
 * D2C / consumer-brand search terms, in Swedish, because Allabolag indexes Swedish industry names.
 *
 * ⚠ Keyword choice decides the whole list. "konfektion" looks right and returns workwear and
 * promotional-clothing suppliers (Blåkläder, Z-Profil, Medtryck) — B2B printers, not brands anyone
 * shoots a campaign for. The terms below are the ones that describe a company that SELLS ITS OWN
 * PRODUCT to consumers.
 */
export const REGISTRY_KEYWORDS: Record<string, { label: string; terms: string[] }> = {
  fashion:   { label: "Mode & kläder",      terms: ["klädmärke", "damkläder", "herrkläder", "modeföretag", "skor"] },
  beauty:    { label: "Skönhet & hudvård",  terms: ["hudvård", "kosmetika", "hårvård", "parfym"] },
  home:      { label: "Hem & inredning",    terms: ["inredning", "möbler", "belysning", "heminredning"] },
  food_bev:  { label: "Mat & dryck",        terms: ["livsmedelsproducent", "bryggeri", "kaffe", "chokladfabrik"] },
  supplements: { label: "Kosttillskott",    terms: ["kosttillskott", "sportnutrition", "hälsokost"] },
  jewellery: { label: "Smycken & accessoarer", terms: ["smycken", "klockor", "glasögon", "väskor"] },
  outdoor:   { label: "Sport & friluft",    terms: ["sportartiklar", "friluftsutrustning", "cykel", "träningsutrustning"] },
  interior_b2b: { label: "Produkt-B2B",     terms: ["möbeltillverkare", "belysningstillverkare", "utrustning", "maskintillverkare"] },
};

export const REGISTRY_SECTOR_KEYS = Object.keys(REGISTRY_KEYWORDS);

export interface RegistrySearch { keyword: string; county: string; sector: string }

/** Rotating (keyword × county) grid, same cursor mechanic as the other sources. */
export function rotatingRegistrySearches(
  sectorKeys: string[], perRun: number, cursor: number
): { searches: RegistrySearch[]; nextCursor: number } {
  const flat: { keyword: string; sector: string }[] = [];
  for (const k of sectorKeys.length ? sectorKeys : REGISTRY_SECTOR_KEYS) {
    const g = REGISTRY_KEYWORDS[k];
    if (g) for (const t of g.terms) flat.push({ keyword: t, sector: k });
  }
  const grid: RegistrySearch[] = [];
  for (const f of flat) for (const c of COUNTIES) grid.push({ keyword: f.keyword, county: c, sector: f.sector });
  if (!grid.length) return { searches: [], nextCursor: 0 };
  const n = grid.length;
  const take = Math.min(Math.max(1, perRun), n);
  const start = ((cursor % n) + n) % n;
  const searches: RegistrySearch[] = [];
  for (let k = 0; k < take; k++) searches.push(grid[(start + k) % n]);
  return { searches, nextCursor: (start + take) % n };
}
