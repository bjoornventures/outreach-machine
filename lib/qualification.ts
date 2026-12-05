// Alessandro's client checklist as a fixed schema (group call, 10 Oct 2026).
//
// He runs it on every applicant the way a private-equity investor runs a deal checklist: a handful
// of gates that end the conversation when they fail, then signals that add up to how good the fit
// is. The gates are the person; the signals are mostly money. A "no" on any gate scores zero
// whatever the signals say, which is the whole point of a gate.

export type CheckType = "gate" | "signal";
export type Answer = "yes" | "no" | null;

export interface Check {
  key: string;
  label: string;
  hint?: string;
  type: CheckType;
  /** Signals only. Gates carry no weight; they are pass/fail. */
  weight: number;
}

export const CHECKS: Check[] = [
  // gates: any "no" → not a client
  { key: "show_face",         type: "gate",   weight: 0, label: "Wants to show their face",                 hint: "If not, there is nothing to build a personal brand on." },
  { key: "can_speak",         type: "gate",   weight: 0, label: "Can speak on camera, with energy",         hint: "Do they spark something, or do you want to sleep listening to them?" },
  { key: "pmf",               type: "gate",   weight: 0, label: "Product has sold at least once",           hint: "Product-market fit before marketing." },
  { key: "camera_history",    type: "gate",   weight: 0, label: "Videos or podcasts already out",           hint: "Not the first time in front of a camera." },
  { key: "not_needy",         type: "gate",   weight: 0, label: "Not financially needy",                    hint: "Only asks about KPIs and how much money you will make them → walk." },
  { key: "not_broke_mindset", type: "gate",   weight: 0, label: "No broke mindset or excuse pattern",       hint: "The excuses do not stay on the sales call." },
  // signals: how far above average, and how much money is already moving
  { key: "revenue_10x",       type: "signal", weight: 3, label: "Revenue ≈ 10× the retainer",               hint: "A 10k retainer wants a ~100k/month business." },
  { key: "wealth_signals",    type: "signal", weight: 2, label: "Wealth signals",                           hint: "Watches, cars, houses, travel, press, a big company, a track record." },
  { key: "team",              type: "signal", weight: 2, label: "Team of 5–10",                             hint: "Most people with a team are not in the AI bubble." },
  { key: "ad_spend",          type: "signal", weight: 2, label: "Ads running, roughly 30–40k/month",        hint: "Check the Meta Ads Library: how many ads, since when." },
  { key: "agencies",          type: "signal", weight: 2, label: "Already pays agencies or has growth resources", hint: "Resources already allocated to growth. Biggest effect on the price you can charge." },
  { key: "exit_or_track",     type: "signal", weight: 2, label: "LinkedIn shows an exit or a track record",  hint: "He only learned the Zurich guy sold for 100M from LinkedIn." },
  { key: "invests",           type: "signal", weight: 1, label: "Invests elsewhere in the business",         hint: "An office, events they run." },
  { key: "lifestyle",         type: "signal", weight: 1, label: "Lifestyle above average",                  hint: "House, car, setup, family, travel: more than the average person?" },
  { key: "presentable",       type: "signal", weight: 1, label: "Dresses for their brand without being told", hint: "If you have to tell them, they are not a good client." },
];

export const GATES = CHECKS.filter((c) => c.type === "gate");
export const SIGNALS = CHECKS.filter((c) => c.type === "signal");
const SIGNAL_TOTAL = SIGNALS.reduce((n, c) => n + c.weight, 0);

export type Qualification = Record<string, Answer>;

export interface QualificationResult {
  /** 0–100. Zero whenever a gate is answered "no". */
  score: number;
  gateFailed: string[];
  answered: number;
  tier: "dream" | "watch" | "pass" | "unknown";
}

export function scoreQualification(q: Qualification | null | undefined): QualificationResult {
  const a = q ?? {};
  const gateFailed = GATES.filter((g) => a[g.key] === "no").map((g) => g.key);
  const answered = CHECKS.filter((c) => a[c.key] === "yes" || a[c.key] === "no").length;
  if (gateFailed.length) return { score: 0, gateFailed, answered, tier: "pass" };
  const yes = SIGNALS.filter((s) => a[s.key] === "yes").reduce((n, s) => n + s.weight, 0);
  const score = Math.round((100 * yes) / SIGNAL_TOTAL);
  const tier = answered === 0 ? "unknown" : score >= 70 ? "dream" : score >= 40 ? "watch" : "pass";
  return { score, gateFailed, answered, tier };
}

export const TIER_LABEL: Record<QualificationResult["tier"], string> = {
  dream: "Dream", watch: "Watch", pass: "Pass", unknown: "Not scored",
};

/** Keep stored answers to known keys and known values; anything else is dropped. */
export function sanitizeQualification(input: unknown): Qualification {
  const out: Qualification = {};
  if (!input || typeof input !== "object") return out;
  for (const c of CHECKS) {
    const v = (input as Record<string, unknown>)[c.key];
    out[c.key] = v === "yes" || v === "no" ? v : null;
  }
  return out;
}
