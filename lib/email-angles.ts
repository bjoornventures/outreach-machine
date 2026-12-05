// The outreach ANGLES (locked with Adam 2026-08-04).
//
// An angle is the FRAME of email 1 — the fear it names. Everything here passes the 3am test: it is
// something the owner actually lies awake about, not an abstraction about marketing. The subject
// asks the question they already ask themselves; the preview answers it in a way that makes it
// worse. That is the open.
//
// REMOVED, and why:
//   "vem ringer de först?"        — recognition is true but nobody loses sleep over it. Superseded
//                                   by `pipeline`, which asks the same thing in money terms.
//   "era säljare får inte chansen" — assumes a sales team. There is NO company-size data on these
//                                   records, and 69 leads are founder/owners who ARE the sales team.
//   "vem köper av er om tio år?"  — a ten-year horizon is a sales-call argument, not a hook. Fears
//                                   that get emails opened are immediate.
//   "när rekommendationerna tar slut" — cut by Adam 2026-08-04. Its sectors moved to `advisor`,
//                                   `sameness` and `lost`.

export type AngleKey =
  | "pipeline"    // where does next month's work come from
  | "advisor"     // a client left for someone else (finance-specific, Adam's original)
  | "price"       // we only ever lose on price
  | "sameness"    // nobody can tell us apart
  | "lost"        // we lost to someone worse
  | "chasing";    // chasing eats my evenings and my margin

export interface Angle {
  key: AngleKey;
  /** Lowercase, <=45 chars. Names the fear. */
  subject: string;
  /** First line = inbox preview. ONE sentence, punch inside the first 40 chars. */
  preview: string;
  /** The 3am fear. Beats 2-3 argue THIS, never a softer version. */
  fear: string;
  /**
   * Email 2's opening line (= its preview), written per angle. Left to the model, five of six
   * angles converged on the identical sentence ("beslutet tas innan ni ens är i rummet"), so every
   * prospect got the same second email. Owning this line the way we own the subject fixes that.
   */
  e2: string;
}

export const ANGLES: Record<AngleKey, Angle> = {
  pipeline: {
    key: "pipeline",
    subject: "nästa månads uppdrag",
    preview: "Vet ni redan var de kommer ifrån?",
    fear:
      "Not knowing where next month's work comes from. The pipeline refills by luck, and every empty week hits income directly. They cannot forecast, so they cannot relax.",
    e2: "Säljaren bestämmer sig oftast innan de ringer runt.",
  },
  advisor: {
    key: "advisor",
    subject: "varför de valde en annan rådgivare",
    preview: "Det handlade aldrig om avkastningen.",
    fear:
      "A client chose someone else despite better numbers. They suspect the decision was made on trust and familiarity long before any comparison, which means their competence was never the deciding factor — and they cannot fix what they cannot see.",
    e2: "Det som avgjorde stod aldrig i offerten.",
  },
  price: {
    key: "price",
    subject: "varför ni jämförs på pris",
    preview: "Kunden hör samma sak från alla ni konkurrerar med.",
    fear:
      "Being treated as interchangeable. They know they are better, but the buyer hears identical claims from every firm and defaults to cheapest — so the reward for being good is a discount request.",
    e2: "Den som svarar i telefon vet inte varför ni är bättre än de andra.",
  },
  sameness: {
    key: "sameness",
    subject: "vad skiljer er från de andra?",
    preview: "Kunden ser ingen skillnad.",
    fear:
      "They can list ten things that make them different and the customer registers none of them. The differentiation is real but never leaves the building, so every pitch starts from zero against firms they know are worse.",
    e2: "Ni vet vad som skiljer er. Frågan är om kunden någonsin får veta det.",
  },
  lost: {
    key: "lost",
    subject: "de valde någon sämre",
    preview: "Och ni fick aldrig veta varför.",
    fear:
      "Losing work to a competitor they know is worse, and never being told why. The most personal fear on this list — it questions their read on their own market, and it repeats with no feedback.",
    e2: "Den som väljer bort er säger sällan varför – de går bara vidare.",
  },
  chasing: {
    key: "chasing",
    subject: "vad kostar det att jaga kunder?",
    preview: "Mest tid. Sen marginalen.",
    fear:
      "Paying twice for every client — first in evenings spent chasing people who never asked, then in the discount needed to close someone who was never sold.",
    e2: "Ni betalar två gånger: först i tid, sen i rabatt.",
  },
};

/**
 * Sectors where two angles are both credible get an A/B split, so the bigger segments actually
 * teach something. Assignment is a hash of the prospect key → stable across regenerations.
 */
const INDUSTRY_ANGLE: Record<string, AngleKey | [AngleKey, AngleKey]> = {
  // Adam's advisor angle vs sameness across the biggest segment (104 + 21).
  "financial services": ["advisor", "sameness"],
  banking: ["advisor", "sameness"],

  insurance: "advisor",              // försäkringsrådgivare — "rådgivare" reads correctly here
  accounting: ["sameness", "lost"],  // heavily commoditised; sameness is a natural fit

  "real estate": "pipeline",
  construction: "pipeline",
  "health, wellness & fitness": "pipeline",
  automotive: "pipeline",

  // Both commoditisation angles, split (57 + 14 + 9 + 9 + 6).
  "information technology & services": ["price", "sameness"],
  "management consulting": ["price", "sameness"],
  "staffing & recruiting": ["price", "sameness"],
  "marketing & advertising": ["price", "sameness"],
  "electrical/electronic manufacturing": ["price", "sameness"],

};

/** Stable, cheap string hash — same prospect always lands on the same side of an A/B. */
function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/**
 * Sectors that are never a fit, whatever they scored. Government administration doesn't chase
 * customers or compete on price, so no angle here is true for them.
 */
export const EXCLUDED_INDUSTRIES = new Set(["government administration"]);

export function isExcluded(industry: string | null): boolean {
  return EXCLUDED_INDUSTRIES.has((industry ?? "").toLowerCase().trim());
}

/** Unmapped sectors fall back to `lost` — the one fear that is true in every industry. */
export function pickAngle(industry: string | null, splitKey?: string | null): Angle {
  const ind = (industry ?? "").toLowerCase().trim();
  const entry = INDUSTRY_ANGLE[ind] ?? "lost";
  if (Array.isArray(entry)) return ANGLES[entry[hash(splitKey ?? ind) % 2]];
  return ANGLES[entry];
}
