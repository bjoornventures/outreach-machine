// Targeting for the "never-ends" email sourcing. Two engines:
//   1. Google Maps — category × city grid (local businesses with public emails)
//   2. LinkedIn + email-finder — reuses the LinkedIn ICP (lib/targeting.ts) then finds emails
// Both rotate through a cursor so re-running keeps surfacing NEW records instead of the same top hits.

import type { EmailLanguage } from "./email-types";

// Google-Maps-style category queries, grouped by Adam's sectors. These are how people SEARCH Maps
// (a category/service phrase), not LinkedIn keywords. Owner-run businesses of ~2–30 people whose
// content converts poorly = the ICP; their site usually exposes an email Maps can scrape.
export const GMAPS_CATEGORIES: Record<string, { label: string; terms: string[] }> = {
  finance: {
    label: "Finance & capital",
    terms: ["wealth management firm", "financial advisor", "private equity firm", "asset management company", "accounting firm", "insurance broker"],
  },
  luxury: {
    label: "Luxury & lifestyle",
    terms: ["jewelry store", "luxury car dealer", "yacht broker", "interior design studio", "fine art gallery", "luxury travel agency", "med spa"],
  },
  professional_services: {
    label: "Professional services",
    terms: ["law firm", "management consultant", "architecture firm", "marketing agency", "business coach", "executive search firm", "dental clinic"],
  },
  real_estate: {
    label: "Real estate",
    terms: ["real estate agency", "property developer", "commercial real estate agency", "luxury real estate agency"],
  },
  premium_trades: {
    label: "Premium trades",
    terms: ["luxury home builder", "landscape architect", "kitchen design studio", "smart home installer", "custom pool builder"],
  },
};

// Cities to search (Swedish + English-speaking / English-friendly wealth hubs). One location per
// Maps run, so we grid category × city and rotate. `lang`/`country` seed the prospect defaults.
export const GMAPS_CITIES: { query: string; country: string; lang: EmailLanguage }[] = [
  { query: "Stockholm, Sweden", country: "SE", lang: "sv" },
  { query: "Gothenburg, Sweden", country: "SE", lang: "sv" },
  { query: "Malmö, Sweden", country: "SE", lang: "sv" },
  { query: "Uppsala, Sweden", country: "SE", lang: "sv" },
  { query: "London, United Kingdom", country: "GB", lang: "en" },
  { query: "Manchester, United Kingdom", country: "GB", lang: "en" },
  { query: "Dublin, Ireland", country: "IE", lang: "en" },
  { query: "Dubai, United Arab Emirates", country: "AE", lang: "en" },
  { query: "Singapore", country: "SG", lang: "en" },
  { query: "Zurich, Switzerland", country: "CH", lang: "en" },
  { query: "Amsterdam, Netherlands", country: "NL", lang: "en" },
  { query: "Sydney, Australia", country: "AU", lang: "en" },
  { query: "Auckland, New Zealand", country: "NZ", lang: "en" },
  { query: "Oslo, Norway", country: "NO", lang: "en" },
  { query: "Copenhagen, Denmark", country: "DK", lang: "en" },
];

export const GMAPS_SECTOR_KEYS = Object.keys(GMAPS_CATEGORIES);

export interface GmapsSearch { term: string; sector: string; city: string; country: string; lang: EmailLanguage }

/**
 * Build a rotating batch of (category-term × city) searches. `cursor` is a flat index over the
 * full term×city grid for the selected sectors; each run takes `perRun` combos and returns the
 * next cursor, so successive runs march through the whole grid and never repeat until it wraps.
 */
export function rotatingGmapsSearches(
  sectorKeys: string[], perRun: number, cursor: number
): { searches: GmapsSearch[]; nextCursor: number } {
  const terms: { term: string; sector: string }[] = [];
  for (const key of sectorKeys.length ? sectorKeys : GMAPS_SECTOR_KEYS) {
    const g = GMAPS_CATEGORIES[key];
    if (g) for (const term of g.terms) terms.push({ term, sector: key });
  }
  const grid: GmapsSearch[] = [];
  for (const t of terms) {
    for (const c of GMAPS_CITIES) grid.push({ term: t.term, sector: t.sector, city: c.query, country: c.country, lang: c.lang });
  }
  if (!grid.length) return { searches: [], nextCursor: 0 };
  const n = grid.length;
  const take = Math.min(Math.max(1, perRun), n);
  const start = ((cursor % n) + n) % n;
  const searches: GmapsSearch[] = [];
  for (let k = 0; k < take; k++) searches.push(grid[(start + k) % n]);
  return { searches, nextCursor: (start + take) % n };
}
