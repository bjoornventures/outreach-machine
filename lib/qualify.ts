// Company qualification, for free.
//
// THE PROBLEM THIS SOLVES. Of 2,482 LinkedIn leads, ZERO carried a headcount or a revenue figure.
// lib/scoring.ts judged a person's HEADLINE — a string they wrote about themselves — and called that
// qualification. So the pipeline produced warm replies from one-person consultancies and firms that
// do not sell anything, while the five people who actually booked a call came from companies with
// real substance (Clientco Group, PreMarkets Nordic AB (publ), Venture Cup Sweden).
//
// lib/scoring.ts says it itself: "the disqualification reasons that dominate (sector 39%, role 21%)
// are judgement calls that need company data, so they can't be caught cheaply up front."
//
// WHY IT HAD TO BE FREE. Qualification used to be a paid Apify layer on top of paid discovery, so it
// cost more than it was worth, so it stopped being done, so connections went out unqualified. Paid
// qualification is qualification that does not happen.
//
// A company's own homepage answers the question better than any rubric over a job title, and reading
// it costs nothing: same plain fetch as lib/email-callprep.ts, which is proven on 8 of 8 real
// prospect sites returning 5–16k characters of usable text. The judgement runs through `claude -p`,
// already the $0 bridge every scoring call uses.
//
// ⚠ ALLABOLAG CANNOT BE READ THIS WAY. Direct fetches return 403 — it is behind bot protection.
// Verified before building on it. Swedish financials therefore stay on the paid actor in
// lib/brand-registry.ts, or move to a browser-driven batch, and are a BONUS tier rather than the
// gate. This module is the international gate and needs nothing but a website.

import { runClaude, extractJson, JSON_CONTRACT } from "@/lib/claude";
import type { Contact } from "@/lib/types";

export type QualifyVerdict = "qualified" | "too_small" | "no_offering" | "wrong_fit" | "unknown";

export interface Qualification {
  verdict: QualifyVerdict;
  /** Does this business actually sell something, and to whom? */
  sells: "b2b" | "b2c" | "both" | "nothing" | "unclear";
  /** What the site implies about size — the thing a LinkedIn headline cannot tell you. */
  team: "solo" | "small" | "company" | "unclear";
  /** Evidence of money moving: pricing pages, named clients, careers, offices, ads. */
  buying_signal: "strong" | "some" | "none" | "unclear";
  reason: string;
  /** Confidence 0-1. Below 0.4 the verdict is advisory only. */
  confidence: number;
  site_chars: number;
  at: string;
}

/**
 * Fetch a site's visible text. Deliberately the same shape as fetchSite() in email-callprep.ts —
 * one plain request, a browser user-agent, a hard timeout, and never throws.
 *
 * Takes 6k rather than that file's 4k: this judgement needs the footer (offices, org number,
 * "part of X group") which is exactly what gets cut first.
 */
export async function readSite(url: string | null): Promise<string> {
  if (!url) return "";
  const full = /^https?:\/\//.test(url) ? url : `https://${url}`;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 12_000);
    const res = await fetch(full, {
      signal: ctrl.signal,
      headers: { "user-agent": "Mozilla/5.0 BjoornBot", "accept-language": "sv-SE,sv;q=0.9,en;q=0.8" },
      redirect: "follow",
    });
    clearTimeout(t);
    if (!res.ok) return "";
    const html = await res.text();
    return html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&[a-z]+;/gi, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 6000);
  } catch {
    return "";
  }
}

/**
 * Find a company's domain without paying for it.
 *
 * This is the input the whole free ladder depends on, and LinkedIn-sourced contacts do not have it —
 * they carry a company NAME and nothing else. Getting the domain from LinkedIn's company page means
 * an Apify call per company, which is the paid layer this module exists to avoid.
 *
 * So: derive candidates from the name and try them. The guard is what makes it safe — a candidate is
 * only accepted if the page it serves actually NAMES the company. Without that check this is the
 * Mondo trap rebuilt: on 2026-08-16 a name lookup put a Swedish founder on a US company and every
 * downstream field inherited it, right down to a banner in the wrong brand's colours.
 *
 * Measured on ten real companies: 8 found, and both misses failed safely — one resolved to a live
 * site that never mentioned the company, and was rejected rather than believed.
 */
export function domainCandidates(name: string): string[] {
  const slug = name.toLowerCase()
    // Legal and geographic suffixes are noise in a domain: "Clientco Group" lives at clientco.com.
    .replace(/\b(ab|publ|group|gruppen|holding|sweden|nordic|international|as|a\/s|oy|ltd|inc|llc|gmbh)\b/g, " ")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s-]/g, "").replace(/\s+/g, "").trim();
  // The FULL name matters too. Stripping "Group" turns "Clientco Group" into clientco.* — which is a
  // closed US medical practice on .com and a parked page on .io, while the real company lives at
  // the unstripped form. Try both, stripped first (it is right more often), full second.
  const full = name.toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(ab|publ|as|a\/s|oy|ltd|inc|llc|gmbh)\b/g, " ")
    .replace(/[^a-z0-9\s-]/g, "").replace(/\s+/g, "").trim();

  // "&" is spoken as a word and registered as one: Sales & Friends AB is salesandfriends.se, which
  // neither of the stems above can reach because both strip the ampersand to nothing.
  const amp = /&|\band\b|\boch\b/.test(name.toLowerCase())
    ? name.toLowerCase().replace(/&/g, " and ")
        .replace(/\b(ab|publ|as|a\/s|oy|ltd|inc|llc|gmbh)\b/g, " ")
        .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9\s-]/g, "").replace(/\s+/g, "").trim()
    : "";

  // A long name is usually shortened in its domain: Company DDAC is bmtrada.com, and
  // no full-name slug reaches it. The leading two words are the brand; the rest describes it.
  const words = name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s-]/g, " ").split(/\s+/)
    .filter((w) => w && !/^(ab|publ|group|gruppen|holding|as|oy|ltd|inc|llc|gmbh|the|och|and)$/.test(w));
  const lead = words.length > 2 ? words.slice(0, 2).join("") : "";

  const stems = [...new Set([slug, full, amp, lead].filter((s) => s.length >= 3))];
  if (!stems.length) return [];

  const TLDS = ["se", "com", "co", "io", "net", "nu"];

  // A company whose NAME ends in a word that is also a TLD usually uses it. Clientco Group lives at
  // clientco.group — and nowhere else: clientco.com is a closed US medical practice and clientco.io is
  // parked, so without this the single best prospect in the pipeline is unqualifiable.
  const suffix = name.toLowerCase().trim().split(/\s+/).pop() ?? "";
  const NAME_TLDS = ["group", "capital", "ventures", "partners", "digital", "studio", "agency", "media"];
  const extra = NAME_TLDS.includes(suffix) ? [`${slug}.${suffix}`] : [];

  // Capped: each candidate is a real HTTP round trip, and this runs per company.
  return [...extra, ...stems.flatMap((s) => TLDS.map((t) => `${s}.${t}`))].slice(0, 20);
}

export async function findDomain(company: string | null): Promise<{ domain: string | null; text: string }> {
  if (!company) return { domain: null, text: "" };
  // The token must come from the SLUG, not the raw name. "Clientco Group" raw gives "clientcogr",
  // which clientco.com never contains, so the guard rejected the correct domain and the company came
  // back unqualified. Strip the legal/geographic suffixes first, exactly as the candidates do.
  // Accept a page that names EITHER form — "clientco" or "clientcogroup".
  const tokens = [...new Set(
    domainCandidates(company).map((d) => d.replace(/\.[a-z]+$/, "")).filter((t) => t.length >= 4)
  )].map((t) => t.slice(0, 10));
  if (!tokens.length) return { domain: null, text: "" };

  // Try every candidate and keep the BEST, not the first.
  //
  // First-match picked clientco.io — a parked page of 45 characters that happens to contain the word
  // "clientco" — over clientco.com, which is the real site. A parked domain passes the name guard
  // trivially, so the guard alone is not enough: the winner also has to have something on it.
  // Probed in parallel batches, not one at a time. Sequentially this is up to twenty round trips
  // that each wait out a full timeout on a domain that does not exist — around two minutes for one
  // company, which is far too slow for a step that runs on every contact being scored. Batched, a
  // dead name costs about as long as its slowest single probe.
  //
  // The batch size is a courtesy limit, not a performance ceiling: these are twenty unrelated
  // hosts, so nothing is being hammered, but there is no reason to open all of them at once.
  const BATCH = 5;
  const candidates = domainCandidates(company);
  let best: { domain: string; text: string } | null = null;

  for (let i = 0; i < candidates.length; i += BATCH) {
    const slice = candidates.slice(i, i + BATCH);
    const texts = await Promise.all(slice.map((d) => readSite(d)));
    for (let j = 0; j < slice.length; j++) {
      const text = texts[j];
      if (text.length < 400) continue;                     // parked, redirect stub, or a holding page
      // THE GUARD. A domain that resolves but never names the company is somebody else's website.
      const norm = text.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (!tokens.some((t) => norm.includes(t))) continue;
      if (!best || text.length > best.text.length) best = { domain: slice[j], text };
    }
    // A .se or .com hit that already names the company is the answer often enough that spending
    // ten more requests to see whether .net is longer is not worth the wall-clock.
    if (best && best.text.length > 2000) break;
  }
  return best ?? { domain: null, text: "" };
}

const PROMPT = (company: string, site: string) => `
You are qualifying a company for Adam Bjöörn, who runs a one-man content and marketing studio in the
Nordics. He sells short-form video, content systems and brand visibility, roughly 25-50k SEK/month.

WHO IS A BUYER: an established company that sells its own product or service and needs to be MORE
VISIBLE to win customers — B2B or B2C. Finance, capital markets, professional services, real estate,
proptech, consumer brands, anyone with a sales motion and a marketing budget. Signals of a buyer:
named leadership, careers page, multiple offices or business units, investor relations, real
customers, a product with pricing.

WHO IS NOT: (a) marketing, content, advertising, PR, growth, design or AI-build agencies and
consultancies — they SELL what Adam sells, so they are competitors, not clients; (b) one-person
operations, personal brands, portfolios and coaches with no company behind them; (c) organisations
with nothing to sell — non-profits, associations, competitions, government bodies.

Being in an unfamiliar industry is NOT a reason to reject. A padel-court operator, a certification
body or a logistics firm are all fine buyers if they sell something and have substance.

Company: ${company}

WEBSITE TEXT:
${site}

Judge from evidence on the page only. Never infer from the company name.

1. sells — "b2b" | "b2c" | "both" | "nothing" (portfolio, placeholder, non-profit) | "unclear"
2. team — "solo" (one person, "I" not "we") | "small" (2-15) | "company" (careers page, offices,
   departments, named leadership, business units) | "unclear"
3. buying_signal — "strong" (pricing, named clients, careers, several offices, funding, IR) |
   "some" | "none" | "unclear"
4. verdict:
   "qualified"   — sells its own product/service, has organisational substance, needs visibility
   "wrong_fit"   — ONLY for a competitor: they sell marketing, content, advertising, PR, growth,
                   design or AI-build services. Use this label for nothing else.
   "too_small"   — real but solo or a micro-team with no budget
   "no_offering" — sells nothing: portfolio, placeholder, non-profit, association
   "unknown"     — the page says too little to judge

A confident maybe is "unknown", not "qualified" — a wrong yes costs a connection request from a hard
weekly limit. But do not reject a substantial company merely because its industry is unfamiliar.

Return ONLY:
{"sells":"...","team":"...","buying_signal":"...","verdict":"...","reason":"one sentence, concrete, quoting the page","confidence":0.0}
${JSON_CONTRACT}`;

/**
 * Qualify one company from its website. Never throws — an unreachable site is "unknown", which the
 * rubric treats as "ask the model", not as a zero.
 */
export async function qualifyCompany(
  contact: Pick<Contact, "company" | "website" | "company_domain">
): Promise<Qualification & { domain: string | null }> {
  // Use the domain we hold; otherwise find one for free. LinkedIn leads never have one, which is
  // why this fallback is the difference between qualifying 0% and ~80% of them.
  let domain = contact.website || contact.company_domain || null;
  let site = await readSite(domain);
  if (!site) {
    const found = await findDomain(contact.company);
    domain = found.domain ?? domain;
    site = found.text;
  }
  const base = { site_chars: site.length, at: new Date().toISOString(), domain };

  if (site.length < 250) {
    return {
      verdict: "unknown", sells: "unclear", team: "unclear", buying_signal: "unclear",
      reason: site.length ? "site returned almost no readable text" : "no website, or it could not be read",
      confidence: 0, ...base,
    };
  }

  try {
    const raw = await runClaude({
      prompt: PROMPT(contact.company ?? "(unknown)", site),
      model: "sonnet",
      timeoutMs: 90_000,
      noMcp: true,
    });
    const p = extractJson<Partial<Qualification>>(raw);
    return {
      verdict: (p.verdict as QualifyVerdict) ?? "unknown",
      sells: p.sells ?? "unclear",
      team: p.team ?? "unclear",
      buying_signal: p.buying_signal ?? "unclear",
      reason: (p.reason ?? "").toString().slice(0, 300),
      confidence: typeof p.confidence === "number" ? Math.max(0, Math.min(1, p.confidence)) : 0.5,
      ...base,
    };
  } catch (e) {
    // A model failure is NOT a rejection. In July, 421 of 653 disqualifications turned out to be
    // infrastructure failures rather than judgements — the same mistake must not be made here.
    return {
      verdict: "unknown", sells: "unclear", team: "unclear", buying_signal: "unclear",
      reason: `qualification failed: ${e instanceof Error ? e.message.slice(0, 120) : "unknown error"}`,
      confidence: 0, ...base,
    };
  }
}

/** The deterministic score a qualification implies, 0-10, or null when it says nothing. */
export function qualifyScore(q: Qualification | null | undefined): number | null {
  if (!q || q.verdict === "unknown" || q.confidence < 0.4) return null;

  // HARD EXCLUSIONS ONLY from the verdict label. Everything else is scored from the structured
  // fields, because the label is the least reliable thing the model returns: it once put Clientco
  // Group at "wrong_fit" while its own reason described a career page, a UK office, investor
  // relations and four business units — and put an AI build studio (a direct competitor) at
  // "qualified" for having a pricing page. sells / team / buying_signal were right in both cases.
  if (q.verdict === "wrong_fit") return 1;      // a competitor is never a client
  if (q.verdict === "no_offering") return 0;
  if (q.sells === "nothing") return 0;
  if (q.verdict === "too_small" || q.team === "solo") return 2;

  // Substance first, then evidence that money moves.
  let score = q.team === "company" ? 6 : q.team === "small" ? 4 : 3;
  if (q.buying_signal === "strong") score += 4;
  else if (q.buying_signal === "some") score += 2;
  else if (q.buying_signal === "none") score -= 2;
  if (q.sells === "unclear") score -= 1;

  return Math.max(0, Math.min(10, score));
}

/** Read a stored qualification back off a contact. */
export function storedQualification(c: Pick<Contact, "raw">): Qualification | null {
  const raw = (c.raw ?? {}) as Record<string, unknown>;
  const q = raw.qualification;
  return q && typeof q === "object" ? (q as Qualification) : null;
}
