// Email prospect scoring via $0 `claude -p`. We have less per-lead data than the LinkedIn side
// (no deep enrichment), so this is a leaner 5-category ICP-fit rubric. The Meta-ads signal (how
// many ads they run = has budget + values marketing) is a strong buying-power input when present.

import { runClaude, extractJson, JSON_CONTRACT } from "./claude";
import type { RegistryRecord } from "./brand-registry";
import { scoringContext } from "./templates";
import { scoreBrand } from "./brand-scoring";
import type { EmailProspect } from "./email-types";

const WEIGHTS = {
  decision_maker: 24, // is this the owner/founder who can say yes
  buying_power: 24,   // premium sector + budget (ads running) + established
  business_model: 20, // high-ticket, trust/relationship-sold — where content moves sales
  content_fit: 18,    // visual/story-rich, a founder worth featuring on the series
  market_fit: 14,     // Sweden / English-speaking market, right size, on-ICP sector
} as const;
const CATEGORIES = Object.keys(WEIGHTS) as (keyof typeof WEIGHTS)[];

export interface EmailScore { total: number; tier: "A" | "B" | "C"; reason: string; breakdown: Record<string, number>; disqualified: boolean }

/**
 * Buying power straight from the filing — the one category the model must never guess at.
 *
 * Copied in shape from buyingPowerScore() in lib/brand-scoring.ts, which has done this for the
 * brand rubric since August. It was never wired into the SERVICE rubric because the service lane
 * had no filed accounts to give it: 11 of 3,334 contacts carried a revenue figure on 2026-09-08,
 * and none of the 495 people who had been emailed did. lib/affordability.ts fixes the supply, so
 * this is the consumer.
 *
 * Returns null when there is no filing, so the model falls back to sector priors rather than being
 * handed a fake zero — a foreign company with no Allabolag record must not score as "broke".
 */
function buyingPowerFromRegistry(r: RegistryRecord | null): number | null {
  if (!r || typeof r.revenue_ksek !== "number") return null;
  const m = r.revenue_ksek / 1000; // MSEK
  if (m >= 30 && m <= 200) return 10;   // the heart of Adam's band
  if (m >= 10 && m < 30) return 8;      // affordable, but 50k/mån is a bigger share of revenue
  if (m > 200 && m <= 400) return 5;    // agency-of-record territory
  if (m > 400) return 2;                // in-house creative + a procurement process
  return 1;                             // under 10 MSEK — cannot carry the retainer
}

function registryBlock(r: RegistryRecord | null): string {
  if (!r || typeof r.revenue_ksek !== "number") return "filed_accounts: none (foreign, or too young to have filed)";
  return [
    `filed_revenue_msek: ${(r.revenue_ksek / 1000).toFixed(1)}`,
    `filed_profit_msek: ${typeof r.profit_ksek === "number" ? (r.profit_ksek / 1000).toFixed(1) : "?"}`,
    `filed_employees: ${r.employees ?? "?"}`,
    `filed_industry: ${r.industry ?? "?"}`,
    `accounts_filed: ${r.accounts_date ?? "?"}`,
  ].join("\n");
}

/** Ads-running count, if this prospect came from the Meta ads engine (budget signal). */
function adCount(p: EmailProspect): number | null {
  const raw = p.raw as Record<string, unknown> | null;
  const n = raw && typeof raw.adCount === "number" ? raw.adCount : null;
  return n;
}

export function tierFor(total: number): "A" | "B" | "C" {
  if (total >= 70) return "A";
  if (total >= 45) return "B";
  return "C";
}

export async function scoreProspect(p: EmailProspect): Promise<EmailScore> {
  // Brands are a different buyer with a different rubric (lib/brand-scoring.ts). Dispatching here
  // rather than at each call site means the pipeline, the per-prospect API route, and anything
  // added later all get the right rubric without having to remember to ask.
  if (p.segment === "brand") return scoreBrand(p);

  const ads = adCount(p);
  const reg = (p.registry ?? null) as RegistryRecord | null;
  const prompt =
`Score an EMAIL outreach prospect for Adam Bjöörn's done-for-you organic content service. He invites founders onto a short interview series, then converts them into content clients. Score each category 0–10 for FIT.

Categories:
- decision_maker: owner/founder/CEO/partner who can say yes alone = high; marketing manager = mid; junior/non-decision-maker = low.
- buying_power: premium/high-margin sector + established + (if shown) actively running ads = high. Running many ads is a STRONG signal they have budget and value marketing. If FILED ACCOUNTS are given below they are the Swedish registry and they OUTRANK any impression from the website or the job title — Adam's band is 10-200 MSEK revenue and 5-100 staff.
- business_model: high-ticket, trust/relationship-sold (coaching, agencies-that-aren't-competitors, finance, real estate, luxury, professional services) where organic content moves sales = high; low-margin commodity/retail = low.
- content_fit: a founder with a story/visual angle worth featuring (personal brand potential) = high; faceless/no-story = low.
- market_fit: Sweden or English-speaking market, company ~2–30 people, on-ICP sector = high; off-ICP or non-Swedish/non-English = low.

HARD DISQUALIFIERS (disqualified=true): a competing marketing/content/social agency; not a real business; clearly non-Swedish AND non-English market.

## ICP / positioning context
${scoringContext().slice(0, 6000)}

## Prospect
name: ${p.full_name ?? "?"}
role: ${p.title ?? "?"}
company: ${p.company ?? "?"}
industry: ${p.industry ?? "?"}
website: ${p.website ?? p.company_domain ?? "?"}
location: ${p.location ?? "?"} (${p.country ?? "?"})
source: ${p.source}${ads !== null ? `\nads_currently_running: ${ads} (higher = more budget/marketing intent)` : ""}

## Filed accounts (Allabolag)
${registryBlock(reg)}

Return JSON: { "scores": { ${CATEGORIES.map((c) => `"${c}": <0-10>`).join(", ")} }, "disqualified": <bool>, "reason": "<one concise sentence>" }${JSON_CONTRACT}`;

  try {
    const raw = await runClaude({ prompt, noMcp: true, timeoutMs: 60_000 });
    const parsed = extractJson<{ scores: Record<string, number>; disqualified: boolean; reason: string }>(raw);
    const breakdown: Record<string, number> = {};
    let total = 0;
    // ⚠ THE FILING WINS. Same rule brand-scoring.ts has always applied: where real accounts exist,
    // buying_power is computed from them and the model's guess is discarded outright. A headline
    // cannot tell you a company's revenue; a filed annual report can.
    const filed = buyingPowerFromRegistry(reg);
    for (const c of CATEGORIES) {
      const s = c === "buying_power" && filed !== null
        ? filed
        : Math.max(0, Math.min(10, Number(parsed.scores?.[c] ?? 0)));
      const pts = (s / 10) * WEIGHTS[c];
      breakdown[c] = Math.round(pts * 10) / 10;
      total += pts;
    }
    const rounded = Math.round(total);
    return { total: rounded, tier: tierFor(rounded), reason: parsed.reason ?? "", breakdown, disqualified: !!parsed.disqualified };
  } catch {
    // Neutral fallback so a model hiccup never blocks the pipeline.
    return { total: 50, tier: "B", reason: "auto (scorer unavailable)", breakdown: {}, disqualified: false };
  }
}
