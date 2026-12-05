// Scoring for the BRAND segment. Same harness as email-scoring.ts (0–10 per category × weight,
// A/B/C tiers, hard disqualifiers, $0 `claude -p`) — different rubric, because the buyer is
// different. The service rubric asks "is this a founder who can be featured"; here nobody needs to
// be featured at all, which is the whole point of the offer.
//
// Two categories are scored from real scraped numbers rather than model judgement — ad_spend from
// the Meta Ad Library count and content_gap from the Instagram signals — because those are the two
// the model would otherwise hallucinate, and they are the two the email quotes back at the brand.

import { runClaude, extractJson, JSON_CONTRACT } from "./claude";
import type { EmailProspect } from "./email-types";
import type { BrandSignals } from "./brand-signals";
import type { RegistryRecord } from "./brand-registry";

const WEIGHTS = {
  visual_fit: 20,      // does this product photograph / render well — can AI actually produce their catalogue
  ad_spend: 18,        // active ads = proven marketing budget, the single best buying signal we can buy
  content_gap: 18,     // audience present, output weak — the room the offer fills
  buying_power: 15,    // revenue proxy: headcount, listed/funded, premium positioning
  reachability: 12,    // is there a named marketing decision-maker we can actually get to
  face_independence: 10, // can this work WITHOUT a founder on camera (a plus here, unlike the service funnel)
  brand_maturity: 7,   // an identity worth extending, not a blank slate we'd have to invent
} as const;
const CATEGORIES = Object.keys(WEIGHTS) as (keyof typeof WEIGHTS)[];

export interface BrandScore {
  total: number;
  tier: "A" | "B" | "C";
  reason: string;
  breakdown: Record<string, number>;
  disqualified: boolean;
}

export function tierFor(total: number): "A" | "B" | "C" {
  if (total >= 70) return "A";
  if (total >= 45) return "B";
  return "C";
}

function signalsOf(p: EmailProspect): BrandSignals | null {
  return (p.signals as unknown as BrandSignals) ?? null;
}

function adCount(p: EmailProspect): number | null {
  const raw = p.raw as Record<string, unknown> | null;
  return raw && typeof raw.adCount === "number" ? raw.adCount : null;
}

/**
 * Ads currently running → 0-10. Deterministic, because "how many ads are they running" is a fact
 * we paid for and the model has no business re-guessing it. Unknown returns null so the model
 * scores that category on sector priors instead of being handed a fake zero.
 */
function adSpendScore(ads: number | null): number | null {
  if (ads === null) return null;
  if (ads >= 20) return 10;
  if (ads >= 10) return 8;
  if (ads >= 5) return 6;
  if (ads >= 2) return 4;
  if (ads >= 1) return 2;
  return 0;
}

/**
 * The content gap → 0-10. High score = the offer has somewhere to go: a real audience that is
 * under-served by stills. A brand with 200 followers scores low not because it's a bad brand but
 * because there is no distribution to improve; a brand with 40k followers, weak engagement and
 * almost no video is the ideal case and scores at the top.
 */
function contentGapScore(s: BrandSignals | null): number | null {
  if (!s || s.followers === null || s.posts_sampled < 6) return null;
  const f = s.followers;
  // Audience floor — below this the pitch has no leverage regardless of how bad the content is.
  if (f < 1_000) return 1;

  let score = 0;
  if (f >= 50_000) score += 4;
  else if (f >= 20_000) score += 3.5;
  else if (f >= 5_000) score += 3;
  else score += 2;

  // Low engagement relative to audience = money already spent that isn't converting to attention.
  const e = s.engagement_pct;
  if (e !== null) {
    if (e < 0.5) score += 3;
    else if (e < 1.0) score += 2.5;
    else if (e < 2.0) score += 1.5;
    else score += 0.5; // already performing — less room, harder sell
  }

  // The Clientco argument: the less video, the bigger the gap the offer closes.
  const v = s.video_share_pct;
  if (v !== null) {
    if (v <= 10) score += 3;
    else if (v <= 25) score += 2.5;
    else if (v <= 50) score += 1.5;
    else score += 0.5;
  }
  return Math.max(0, Math.min(10, Math.round(score * 10) / 10));
}

/**
 * Buying power straight from the filing — the one category we must never let the model guess.
 * A company inside the agreed band scores 10; the further outside, the lower. Unknown returns null
 * so the model falls back to sector priors instead of being handed a fake zero.
 */
function buyingPowerScore(r: RegistryRecord | null): number | null {
  if (!r || r.revenue_ksek === null) return null;
  const m = r.revenue_ksek / 1000; // MSEK
  if (m >= 30 && m <= 200) return 10;   // the heart of the band
  if (m >= 10 && m < 30) return 8;      // affordable, but 50k/mån is a bigger share of revenue
  if (m > 200 && m <= 400) return 5;    // agency-of-record territory
  if (m > 400) return 2;                // in-house creative + procurement
  return 1;                             // under 10 MSEK — can't carry the retainer
}

function registryBlock(r: RegistryRecord | null): string {
  if (!r) return "registry: no Allabolag record (foreign, or too young to have filed)";
  return [
    `registry_revenue_msek: ${r.revenue_ksek === null ? "?" : (r.revenue_ksek / 1000).toFixed(1)}`,
    `registry_profit_msek: ${r.profit_ksek === null ? "?" : (r.profit_ksek / 1000).toFixed(1)}`,
    `registry_employees: ${r.employees ?? "?"}`,
    `registry_industry: ${r.industry ?? "?"}`,
    `registry_county: ${r.county ?? "?"}`,
    `accounts_filed: ${r.accounts_date ?? "?"}`,
  ].join("\n");
}

function signalBlock(s: BrandSignals | null): string {
  if (!s) return "instagram: not scraped";
  return [
    `instagram_followers: ${s.followers ?? "?"}`,
    `instagram_engagement_pct: ${s.engagement_pct ?? "?"}`,
    `instagram_video_share_pct: ${s.video_share_pct ?? "?"}`,
    `instagram_avg_views: ${s.avg_views ?? "?"}`,
    `posts_sampled: ${s.posts_sampled}`,
  ].join("\n");
}

export async function scoreBrand(p: EmailProspect): Promise<BrandScore> {
  const s = signalsOf(p);
  const reg = (p.registry as unknown as RegistryRecord) ?? null;
  const ads = adCount(p);
  const hardAd = adSpendScore(ads);
  const hardGap = contentGapScore(s);
  const hardBuying = buyingPowerScore(reg);

  const prompt =
`Score a BRAND as an outreach prospect for Adam Bjöörn. His offer: AI-produced campaign visuals (product, lifestyle, editorial) in the brand's own identity, plus organic distribution of that output. It replaces photoshoots, models and product photography, and it does NOT require anyone from the company to appear on camera.

Score each category 0–10 for FIT.

Categories:
- visual_fit: a physical product or a visually showable service that AI image generation can render convincingly (apparel, skincare, furniture, food, equipment, facilities) = high. Something with nothing to look at (pure software, consultancy, finance) = low.
- ad_spend: are they visibly investing in marketing already — running ads, premium site, campaign photography = high. No evidence of any marketing spend = low.
- content_gap: an existing audience that their current output under-serves = high. No audience at all, or already producing excellent video at volume = low.
- buying_power: can they afford ~50 000 SEK/month (~£3.5k / $5k). If registry figures are given below they are FILED ACCOUNTS — trust them over any impression from the website. With NO registry record (most non-Swedish brands), judge from what IS observable: number of ads running, Instagram audience size, breadth of the product range, retail/stockist footprint, and production values on the site. A DTC brand can be small in headcount and still spend heavily — do not read "few employees" as "no budget" outside Sweden.
- reachability: is there an identifiable marketing decision-maker (CMO, marknadschef, brand manager, or a founder who still runs marketing) = high. A faceless info@ at a large corporate with a procurement process = low.
- face_independence: would this work with NO founder on camera — product-led, brand-led = high. A business that is entirely one personality = low. NOTE: this is a POSITIVE for this offer; do not penalise a brand for having no visible founder.
- brand_maturity: a real visual identity worth extending — consistent look, named products, proper photography = high. No identity to build on = low.

MARKET (widened 2026-08-17): Sweden/Nordics OR any English-speaking market (UK, Ireland, US, Canada, Australia, NZ) — Adam delivers in Swedish or English. A brand selling primarily in a language he does NOT write (French, German, Spanish, Italian, Dutch, Polish…) is out of scope, because the content he'd produce could not carry their market.

HARD DISQUALIFIERS (disqualified=true): a competing marketing/content/creative/production agency; a marketplace or reseller with no brand of its own; not a real company; a franchise outlet with no control over its own marketing; a brand whose primary market is neither Nordic nor English-speaking; a contract manufacturer, wholesaler or B2B supplier that sells no product of its own under its own name (the registry search surfaces these constantly — they pass the money filter and fail the brand filter); a school, association or public body; a personal brand / coach / infoproduct business (they sell the person, and the whole point of this offer is that no person is needed on camera).

## Prospect
company: ${p.company ?? "?"}
contact: ${p.full_name ?? "(no named contact)"}${p.title ? ` — ${p.title}` : ""}
industry / category: ${p.industry ?? "?"}
website: ${p.website ?? p.company_domain ?? "?"}
location: ${p.location ?? "?"} (${p.country ?? "?"})
source: ${p.source}
${ads !== null ? `ads_currently_running: ${ads}` : "ads_currently_running: unknown"}
${registryBlock(reg)}
${signalBlock(s)}

Return JSON: { "scores": { ${CATEGORIES.map((c) => `"${c}": <0-10>`).join(", ")} }, "disqualified": <bool>, "reason": "<one concise sentence naming the strongest and weakest signal>" }${JSON_CONTRACT}`;

  try {
    const raw = await runClaude({ prompt, noMcp: true, timeoutMs: 60_000 });
    const parsed = extractJson<{ scores: Record<string, number>; disqualified: boolean; reason: string }>(raw);
    const breakdown: Record<string, number> = {};
    let total = 0;
    for (const c of CATEGORIES) {
      // Scraped facts win over model judgement for the two categories we actually measured.
      const override = c === "ad_spend" ? hardAd : c === "content_gap" ? hardGap : c === "buying_power" ? hardBuying : null;
      const s10 = override !== null ? override : Number(parsed.scores?.[c] ?? 0);
      const clamped = Math.max(0, Math.min(10, s10));
      const pts = (clamped / 10) * WEIGHTS[c];
      breakdown[c] = Math.round(pts * 10) / 10;
      total += pts;
    }
    const rounded = Math.round(total);
    return {
      total: rounded,
      tier: tierFor(rounded),
      reason: parsed.reason ?? "",
      breakdown,
      disqualified: !!parsed.disqualified,
    };
  } catch {
    // Neutral fallback — a model hiccup must never disqualify a lead we already paid to source.
    // (July: 421 of 653 disqualifications were infrastructure failures, not fit judgements.)
    return { total: 50, tier: "B", reason: "auto (scorer unavailable)", breakdown: {}, disqualified: false };
  }
}
