import type { SearchQuery } from "./linkedin";
import { HEADCOUNT_CODES } from "./apify";

// ── free search-time filters ─────────────────────────────────────────────────
// These run inside the search actor and cost NOTHING. Everything they drop is a profile we would
// otherwise have paid $0.004 to fetch, stored, and then thrown away — either at the free pre-filter
// (which caught 7 of 1,235 scored leads, i.e. nothing) or at the paid rubric (which disqualified 508
// leads AFTER buying their full enrichment). Filtering here moves those drops upstream of the meter.

/** Mirrors scoring.ts PREFILTER_DROP_RE, expressed as titles the actor can exclude natively. */
export const EXCLUDE_TITLES = [
  "Student", "Intern", "Trainee", "Praktikant", "Studerande",
  "Recruiter", "Rekryterare", "Headhunter", "Talent Acquisition", "Talent Acquisition Specialist",
  "Assistant", "Executive Assistant", "Receptionist",
];

/**
 * Headcount buckets kept by default: 1-10 and 11-50. The rubric's sweet spot is ~5–20 employees and
 * it scores >30 LOW, so 51+ is money spent on leads that were always going to score badly.
 * "Self-Employed" (A) is excluded outright — a solo company is a HARD disqualifier in the rubric.
 * NOTE: bucket B (1-10) still contains genuine 1-employee companies, so the company actor is still
 * what settles the solo disqualifier; this only stops us buying the obvious ones.
 */
export const DEFAULT_HEADCOUNT = [HEADCOUNT_CODES.h1_10, HEADCOUNT_CODES.h11_50];

export interface SourcingFilters {
  /** Only people who posted in the last 30 days. `social_presence` is the heaviest rubric weight
   *  (18) and the entire premise of the pitch, so a dormant profile is near-worthless to us. */
  recentlyPosted?: boolean;
  /** Headcount buckets to keep; pass [] to disable the filter entirely. */
  companyHeadcount?: string[];
  /** Search pages per query (25 profiles each) — the lever for sourcing MORE per term. */
  takePages?: number;
  /** Split broad queries into filter segments to reach past LinkedIn's ~1000-result cap. */
  autoSegment?: boolean;
}

/**
 * Per-query PAGE cursor — the fix for the duplicate spend.
 *
 * The term cursor rotates WHICH terms a run searches, but every query still asked for page 1, so a
 * sector's terms recycled every few runs and re-bought the identical top-25. Measured over the last
 * 18 source runs the waste compounds exactly as you'd expect: run 1 inserted 15/15, run 10 inserted
 * 0/73, run 18 inserted 66/341 (81% duplicates). Fresh geographies stayed at 0% — proof the problem
 * is page depth, not the ICP.
 *
 * Keying by sector|geo|term (not just sector) means each query walks its OWN result list forward,
 * so consecutive runs see genuinely different people at the same cost per profile.
 */
export type PageCursors = Record<string, number>;

export function pageKeyFor(sectorKey: string, geo: string, term: string): string {
  return `${sectorKey}|${geo}|${term}`;
}


// Decision-maker roles (Tier 1 owners + Tier 2 marketing buyers, EN + SV). These go into the
// HarvestAPI search actor's native `currentJobTitles` filter — NOT into a boolean searchQuery.
// (The old `(A OR B) AND (term)` boolean string returned ZERO results: the actor doesn't parse
// LinkedIn boolean operators, so every sourcing run silently found nothing.)
export const ROLE_TITLES = [
  "CEO", "Founder", "Owner", "President", "Managing Partner", "Managing Director", "Partner",
  "VD", "Grundare", "Ägare", "Delägare", "Egenföretagare", "CMO", "Head of Marketing", "Marknadschef",
];

// The five finalized sector groups → INDIVIDUAL search terms (EN + SV). Each term is searched as
// its own query and we rotate through them across runs, so re-running the same sector keeps
// surfacing new people (LinkedIn only shows ~10 per query, so one query alone repeats).
export const SECTOR_GROUPS: Record<string, { label: string; terms: string[] }> = {
  finance: {
    label: "Finance & capital",
    // Finance is the primary target, so it carries the deepest term list. Each term walks its own
    // page cursor, so more terms = more independent result lists = more reachable people.
    //
    // MEASURED across 40 Sweden queries (2026-08-03): cross-term overlap is only 38%, so extra terms
    // genuinely reach different people rather than recycling the same crowd. But SPECIFICITY is what
    // decides yield — a term's share of first-time-seen people, measured in run order:
    //     "private jet" 100% · "yacht" 100% · "insurance broker" 97% · "family office" 84%
    //     "private equity" 64% · "consultancy" 52% · "management consultancy" 28%
    // Generic umbrella words re-surface the same prominent profiles every other query already found.
    // So: prefer a concrete niche ("family office", "försäkringsmäklare") over a category word
    // ("financial advisory", "affärsrådgivning"). New terms go at the END — the rotation cursor is an
    // index into this array, so inserting in the middle would re-point it at already-mined terms.
    terms: [
      '"wealth management"', '"private equity"', '"family office"', '"asset management"',
      '"venture capital"', '"M&A advisory"', "fintech", '"insurance broker"',
      '"private banking"', '"corporate finance"', '"fund management"', '"real estate investment"',
      '"hedge fund"', '"private debt"', '"business angel"',
      "förmögenhetsförvaltning", "kapitalförvaltning", "riskkapital", "företagsförvärv",
      "fondförvaltning", "försäkringsförmedling", "pensionsrådgivning",
      // Concrete Swedish niches — the specific-noun end of the scale that measured best.
      "investmentbolag", "försäkringsmäklare", "riskkapitalbolag", "fastighetsfond",
      "kapitalanskaffning", "affärsängel", "pensionsstiftelse", "hedgefond",
    ],
  },
  luxury: {
    label: "Luxury goods & lifestyle",
    terms: [
      "yacht", "supercar", "jeweler", "jeweller", '"watch dealer"', '"bespoke tailor"',
      '"fine art"', '"luxury travel"', '"private jet"', '"interior design"',
    ],
  },
  professional_services: {
    label: "Premium professional services",
    // ⚠ `"executive search"`, `"management consultancy"` and `consultancy` were removed 2026-09-10.
    // The connect gate (lib/organic-fit.ts) now refuses recruiters and B2B consultancies outright
    // — their customer is another company's hiring manager or management team, and no amount of
    // organic reach puts that person in front of the founder — so searching for them was paying
    // Apify to fill a queue with people the next gate throws away. Source what can be qualified.
    terms: [
      '"law firm"', "advokatbyrå", "affärsjurist", "familjerätt", "brottmålsadvokat",
      "architecture", "arkitektkontor", "revisionsbyrå", "redovisningsbyrå",
      "företagsmäklare", '"business broker"',
    ],
  },

  // The categories Adam named himself (2026-09-10) as the ones content can actually grow: a private
  // person choosing on trust, a purchase that is a decision about a human being rather than a spec
  // sheet. These are tier A in lib/organic-fit.ts, and nothing was sourcing them.
  consumer_expertise: {
    label: "Consumer-facing expertise",
    terms: [
      "tandläkare", '"dental clinic"', "estetisk klinik", '"aesthetic clinic"', "hudterapeut",
      "plastikkirurg", "optiker", "naprapat", "kiroprakt", "psykolog", "leg. psykoterapeut",
      "skräddare", '"bespoke tailoring"', "frisörsalong", '"personal trainer"', "hälsoklinik",
      "privatrådgivare", '"financial advisor"', "juridisk rådgivning", "veterinär",
    ],
  },
  real_estate: {
    label: "Real estate & property",
    terms: [
      '"luxury real estate"', '"property developer"', '"commercial real estate"',
      '"real estate investment"', "fastighet", "fastighetsutveckling",
      // The agent, not the developer: a mäklare's customer is a private seller choosing a person,
      // which is the single clearest member of tier A.
      "fastighetsmäklare", "mäklarbyrå", "bostadsmäklare",
    ],
  },
  premium_trades: {
    label: "Premium residential trades",
    terms: [
      '"luxury home builder"', '"landscape architect"', '"high-end kitchen"',
      '"smart home"', '"bespoke joinery"',
    ],
  },
};

// Geographies — must be Swedish- or English-speaking. Wealth hubs target English-speakers only.
export const GEOS: { value: string; label: string; tier: "A" | "B" | "C" }[] = [
  { value: "Sweden", label: "Sweden", tier: "A" },
  { value: "United Kingdom", label: "UK", tier: "B" },
  { value: "Ireland", label: "Ireland", tier: "B" },
  { value: "United States", label: "USA", tier: "B" },
  { value: "Canada", label: "Canada", tier: "B" },
  { value: "Australia", label: "Australia", tier: "B" },
  { value: "New Zealand", label: "New Zealand", tier: "B" },
  { value: "United Arab Emirates", label: "UAE / Dubai", tier: "C" },
  { value: "Singapore", label: "Singapore", tier: "C" },
  { value: "Switzerland", label: "Switzerland", tier: "C" },
  { value: "Monaco", label: "Monaco", tier: "C" },
  { value: "Netherlands", label: "Netherlands", tier: "C" },
  { value: "Norway", label: "Norway", tier: "C" },
  { value: "Denmark", label: "Denmark", tier: "C" },
];

export const SECTOR_KEYS = Object.keys(SECTOR_GROUPS);

/**
 * Rotating query builder. For one sector, take `perRun` terms starting at `startIdx` (wrapping
 * around the term list), and build one search per term × geo. Returns the queries + the next
 * cursor index, so successive runs hit DIFFERENT terms and keep finding new people on the same
 * sector/geo. When the cursor wraps the whole list, the network has usually grown → fresh results.
 */
export function rotatingQueries(
  sectorKey: string, geos: string[], startIdx: number, perRun: number,
  filters: SourcingFilters = {}, pages: PageCursors = {}
): { queries: SearchQuery[]; nextIdx: number } {
  const sector = SECTOR_GROUPS[sectorKey];
  if (!sector || !sector.terms.length || !geos.length) return { queries: [], nextIdx: 0 };
  const n = sector.terms.length;
  const take = Math.min(Math.max(1, perRun), n);
  const start = ((startIdx % n) + n) % n; // normalize
  // An explicit [] disables the headcount filter; `undefined` means "use the default buckets".
  const headcount = filters.companyHeadcount ?? DEFAULT_HEADCOUNT;
  const queries: SearchQuery[] = [];
  for (let k = 0; k < take; k++) {
    // The term drives the keyword search; strip the phrase quotes (the actor treats searchQuery as
    // plain text, and a quoted phrase returns fewer/zero hits). Roles are applied via jobTitles.
    const term = sector.terms[(start + k) % n].replace(/^"|"$/g, "");
    for (const geo of geos) {
      const pageKey = pageKeyFor(sectorKey, geo, term);
      queries.push({
        keywords: term, jobTitles: ROLE_TITLES, location: geo, sector_group: sectorKey,
        excludeJobTitles: EXCLUDE_TITLES,
        companyHeadcount: headcount.length ? headcount : undefined,
        recentlyPosted: filters.recentlyPosted,
        takePages: filters.takePages,
        autoSegment: filters.autoSegment,
        pageKey,
        startPage: pages[pageKey] || 1,
      });
    }
  }
  return { queries, nextIdx: (start + take) % n };
}
