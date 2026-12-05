// Targeting for the BRAND segment (pivot 2026-08-17). Separate from lib/email-targeting.ts so the
// running service-business funnel is untouched.
//
// Two segments, both Nordic:
//   A. DTC consumer brands — products that photograph/render well. AI production replaces the
//      photoshoot; organic distribution is the second half of the offer.
//   B. B2B with a physical product — the Clientco shape. Listed or funded small-caps with a real
//      marketing budget, a product to show, and content that is 96% stills.
//
// Sweden was ~81% exhausted on the service grid (run 18 inserted 66 of 341). This grid is fresh
// terrain, so the geo rotation starts clean rather than inheriting a burnt cursor.

import type { EmailLanguage } from "./email-types";

export type BrandSegment = "dtc" | "b2b_product";

export const BRAND_CATEGORIES: Record<string, { label: string; segment: BrandSegment; terms: string[] }> = {
  fashion: {
    label: "Fashion & apparel",
    segment: "dtc",
    terms: ["clothing brand", "fashion label", "sportswear brand", "footwear brand", "outerwear brand"],
  },
  beauty: {
    label: "Beauty & skincare",
    segment: "dtc",
    terms: ["skincare brand", "cosmetics brand", "haircare brand", "fragrance brand"],
  },
  home: {
    label: "Home & interior",
    segment: "dtc",
    terms: ["furniture brand", "interior design brand", "lighting brand", "textile brand", "ceramics studio"],
  },
  food_bev: {
    label: "Food & beverage",
    segment: "dtc",
    terms: ["coffee roastery", "craft brewery", "specialty food brand", "chocolate brand", "beverage brand"],
  },
  supplements: {
    label: "Supplements & wellness",
    segment: "dtc",
    terms: ["supplement brand", "sports nutrition brand", "wellness brand", "health drink brand"],
  },
  jewellery: {
    label: "Jewellery & accessories",
    segment: "dtc",
    terms: ["jewellery brand", "watch brand", "eyewear brand", "leather goods brand"],
  },
  outdoor: {
    label: "Outdoor & sport",
    segment: "dtc",
    terms: ["outdoor gear brand", "cycling brand", "ski brand", "running brand", "padel brand"],
  },
  pet: {
    label: "Pet",
    segment: "dtc",
    terms: ["pet food brand", "pet accessories brand"],
  },

  // ── B2B with a product — the Clientco shape ──
  equipment: {
    label: "Equipment & industrial",
    segment: "b2b_product",
    terms: ["equipment manufacturer", "machinery manufacturer", "industrial equipment supplier", "construction equipment supplier"],
  },
  sports_leisure: {
    label: "Sports & leisure facilities",
    segment: "b2b_product",
    terms: ["padel court supplier", "gym equipment supplier", "sports facility builder", "playground equipment supplier"],
  },
  hardware_tech: {
    label: "Hardware & product tech",
    segment: "b2b_product",
    terms: ["hardware manufacturer", "medtech company", "cleantech company", "audio equipment manufacturer"],
  },
  proptech: {
    label: "Property & build product",
    segment: "b2b_product",
    terms: ["modular housing company", "kitchen manufacturer", "window manufacturer", "prefab construction company"],
  },
};

export const BRAND_SECTOR_KEYS = Object.keys(BRAND_CATEGORIES);

/** Keys for one segment only — the dashboard lets Adam run DTC and B2B as separate campaigns. */
export function sectorKeysFor(segment: BrandSegment): string[] {
  return BRAND_SECTOR_KEYS.filter((k) => BRAND_CATEGORIES[k].segment === segment);
}

// Nordic only. Adam speaks the language, can meet them, and the Clientco proof is Swedish.
// `lang` seeds the prospect default: Swedish brands get Swedish copy, the rest get English.
export const BRAND_CITIES: { query: string; country: string; lang: EmailLanguage }[] = [
  { query: "Stockholm, Sweden", country: "SE", lang: "sv" },
  { query: "Gothenburg, Sweden", country: "SE", lang: "sv" },
  { query: "Malmö, Sweden", country: "SE", lang: "sv" },
  { query: "Oslo, Norway", country: "NO", lang: "en" },
  { query: "Copenhagen, Denmark", country: "DK", lang: "en" },
  { query: "Helsinki, Finland", country: "FI", lang: "en" },
];

export interface BrandSearch {
  term: string;
  sector: string;
  segment: BrandSegment;
  city: string;
  country: string;
  lang: EmailLanguage;
}

/**
 * Rotating (term × city) batch over the selected sectors. Same cursor mechanic as
 * rotatingGmapsSearches — a flat index over the grid so successive runs march forward and never
 * repeat until the grid wraps. Cursor is persisted on the agent_run, not here.
 */
export function rotatingBrandSearches(
  sectorKeys: string[], perRun: number, cursor: number
): { searches: BrandSearch[]; nextCursor: number } {
  const terms: { term: string; sector: string; segment: BrandSegment }[] = [];
  for (const key of sectorKeys.length ? sectorKeys : BRAND_SECTOR_KEYS) {
    const g = BRAND_CATEGORIES[key];
    if (g) for (const term of g.terms) terms.push({ term, sector: key, segment: g.segment });
  }
  const grid: BrandSearch[] = [];
  for (const t of terms) {
    for (const c of BRAND_CITIES) {
      grid.push({ term: t.term, sector: t.sector, segment: t.segment, city: c.query, country: c.country, lang: c.lang });
    }
  }
  if (!grid.length) return { searches: [], nextCursor: 0 };
  const n = grid.length;
  const take = Math.min(Math.max(1, perRun), n);
  const start = ((cursor % n) + n) % n;
  const searches: BrandSearch[] = [];
  for (let k = 0; k < take; k++) searches.push(grid[(start + k) % n]);
  return { searches, nextCursor: (start + take) % n };
}

/** Ad Library keyword batch for the selected sectors, rotated the same way. */
export function rotatingBrandKeywords(
  sectorKeys: string[], perRun: number, cursor: number
): { keywords: string[]; sectors: string[]; nextCursor: number } {
  const flat: { term: string; sector: string }[] = [];
  for (const key of sectorKeys.length ? sectorKeys : BRAND_SECTOR_KEYS) {
    const g = BRAND_CATEGORIES[key];
    if (g) for (const term of g.terms) flat.push({ term, sector: key });
  }
  if (!flat.length) return { keywords: [], sectors: [], nextCursor: 0 };
  const n = flat.length;
  const take = Math.min(Math.max(1, perRun), n);
  const start = ((cursor % n) + n) % n;
  const picked: { term: string; sector: string }[] = [];
  for (let k = 0; k < take; k++) picked.push(flat[(start + k) % n]);
  return {
    keywords: picked.map((p) => p.term),
    sectors: [...new Set(picked.map((p) => p.sector))],
    nextCursor: (start + take) % n,
  };
}
