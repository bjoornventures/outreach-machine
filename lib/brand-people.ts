// Finding the human to write to.
//
// 23 of 29 brands came back with info@ / support@ / hello@. A generic inbox is where outreach dies:
// it lands with whoever triages the shop mailbox, not with anyone who can approve 50k/mån.
//
// Two hops: brand → LinkedIn company page → the people at it, filtered to decision-makers, with
// their work email attached. Both are HarvestAPI actors (no cookies, no risk to Adam's account —
// the account itself does ZERO automated reads, which is what caused five restrictions).
//
// ⚠ THE MONDO TRAP. `harvestapi~linkedin-company` resolves a NAME by keyword-searching the whole
// LinkedIn directory and we take the first hit. On 2026-08-16 that put a Swedish design studio's
// founder on a US company of the same name, and every downstream field — website, logo, headcount
// — inherited the mistake. So a name resolution here is only accepted when the company's own
// website domain matches the domain we already hold. No domain match, no decision-maker.

import { enrichCompany, type ApifyCompany } from "./apify";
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
  throw new Error("APIFY_API_KEY not set");
}

const EMPLOYEES_ACTOR = process.env.LINKEDIN_EMPLOYEES_ACTOR || "harvestapi~linkedin-company-employees";

/**
 * Who can say yes to this. Ordered by preference — a founder at a 30-person brand decides alone;
 * at a bigger one the marketing lead owns the budget. Both English and Swedish titles, because the
 * target is Sweden OR any English-speaking market.
 */
export const DECISION_TITLES = [
  "Founder", "Co-Founder", "CEO", "Owner", "Managing Director",
  "CMO", "Chief Marketing Officer", "Marketing Director", "Head of Marketing", "Marketing Manager",
  "Brand Director", "Head of Brand", "Creative Director", "Head of Ecommerce",
  "Grundare", "VD", "Marknadschef", "Varumärkesansvarig",
];

function domainOf(v: string | null | undefined): string | null {
  if (!v) return null;
  const m = String(v).match(/^(?:https?:\/\/)?(?:www\.)?([^/\s]+)/i);
  return m ? m[1].toLowerCase().replace(/^www\./, "") : null;
}

/** Same registrable-ish comparison both ways, so "shop.brand.com" still matches "brand.com". */
function domainsAgree(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  return a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

export interface ResolvedCompany {
  linkedinUrl: string;
  name: string | null;
  employeeCount: number | null;
  verifiedBy: "domain";
}

/**
 * Resolve a brand to its LinkedIn company page, but ONLY if the page's own website matches the
 * domain we already have. Returns null rather than a guess — a wrong company here poisons the
 * decision-maker, the email and the pitch all at once.
 */
export async function resolveCompany(name: string, domain: string | null): Promise<ResolvedCompany | null> {
  if (!name || !domain) return null;
  let c: ApifyCompany | null = null;
  try {
    c = await enrichCompany({ name });
  } catch {
    return null;
  }
  if (!c) return null;

  const theirs = domainOf(typeof c.website === "string" ? c.website : null);
  if (!domainsAgree(theirs, domainOf(domain))) return null;

  const url =
    (typeof c.linkedinUrl === "string" && c.linkedinUrl) ||
    (typeof c.url === "string" && c.url) ||
    (typeof c.companyUrl === "string" && c.companyUrl) ||
    null;
  if (!url) return null;

  const count =
    typeof c.employeeCount === "number" ? c.employeeCount
    : typeof c.employeeCountRange?.start === "number" ? c.employeeCountRange.start
    : null;

  return { linkedinUrl: url, name: typeof c.name === "string" ? c.name : null, employeeCount: count, verifiedBy: "domain" };
}

export interface DecisionMaker {
  companyUrl: string;
  name: string | null;
  firstName: string | null;
  lastName: string | null;
  title: string | null;
  profileUrl: string | null;
  email: string | null;
  location: string | null;
  /**
   * The finder's own verdict on the address. Kept because the sending domains are still WARMING —
   * a bounce costs far more than a missed lead right now, so "risky"/catch-all addresses should be
   * held back rather than sent blind. status is typically valid | risky | invalid.
   */
  emailStatus: string | null;
  emailQuality: number | null;
  emailCatchAll: boolean;
}

type Rec = Record<string, unknown>;
function s(v: unknown): string | null { return typeof v === "string" && v.trim() ? v.trim() : null; }
function pick(o: Rec, ...keys: string[]): string | null {
  for (const k of keys) {
    const parts = k.split(".");
    let cur: unknown = o;
    for (const p of parts) cur = cur && typeof cur === "object" ? (cur as Rec)[p] : undefined;
    const v = s(cur);
    if (v) return v;
  }
  return null;
}

/**
 * Decision-makers at the given LinkedIn company pages, with work emails.
 *
 * `profileScraperMode: "Full + email search"` is the paid tier ($12 per 1k profiles) and it is the
 * whole point — "Short" returns a name with no way to contact them, which is what we already have.
 * `maxItemsPerCompany` is the cost lever: 2 is enough to get a founder and a marketing lead.
 */
export async function findDecisionMakers(opts: {
  companyUrls: string[];
  perCompany?: number;
  jobTitles?: string[];
}): Promise<DecisionMaker[]> {
  if (!opts.companyUrls.length) return [];
  const res = await fetch(
    `https://api.apify.com/v2/acts/${EMPLOYEES_ACTOR}/run-sync-get-dataset-items?token=${apifyToken()}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        companies: opts.companyUrls,
        jobTitles: opts.jobTitles ?? DECISION_TITLES,
        profileScraperMode: "Full + email search ($12 per 1k)",
        maxItemsPerCompany: Math.min(Math.max(opts.perCompany ?? 2, 1), 5),
        maxItems: opts.companyUrls.length * Math.min(Math.max(opts.perCompany ?? 2, 1), 5),
        companyBatchMode: "all_at_once",
      }),
    }
  );
  if (!res.ok) throw new Error(`Apify ${EMPLOYEES_ACTOR} HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const items = (await res.json()) as Rec[];

  return items.map((it) => {
    // `emails` is an array of OBJECTS ({email, status, qualityScore, catchAllDomain}), not strings —
    // reading emails[0] as a string silently yields null, which is how the first run came back
    // with two people and no way to contact either of them.
    const e0 = (Array.isArray(it.emails) ? (it.emails as Rec[])[0] : null) ?? null;
    const first = pick(it, "firstName", "first_name");
    const last = pick(it, "lastName", "last_name");
    return {
      companyUrl:
        pick(it, "companyUrl", "currentPosition.0.companyLinkedinUrl", "company.linkedinUrl", "inputCompany") ?? "",
      // There is no `name` field on this actor — it's firstName + lastName.
      name: [first, last].filter(Boolean).join(" ") || null,
      firstName: first,
      lastName: last,
      // currentPosition is the real job title; headline is marketing copy ("Reengineering…").
      title: pick(it, "currentPosition.0.position", "headline", "title", "jobTitle"),
      profileUrl: pick(it, "linkedinUrl", "publicProfileUrl", "profileUrl", "url"),
      email: e0 ? s(e0.email) : pick(it, "email", "workEmail"),
      location: pick(it, "currentPosition.0.location", "location.linkedinText", "location", "locationName"),
      emailStatus: e0 ? s(e0.status) : null,
      emailQuality: e0 && typeof e0.qualityScore === "number" ? e0.qualityScore : null,
      emailCatchAll: !!(e0 && e0.catchAllDomain),
    };
  });
}

/** Rank so the best contact wins when a company returns several. */
export function rankDecisionMaker(d: DecisionMaker): number {
  const t = `${d.title ?? ""}`.toLowerCase();
  if (/founder|grundare|\bceo\b|\bvd\b|owner|managing director/.test(t)) return 3;
  if (/cmo|chief marketing|marketing director|head of marketing|marknadschef|head of brand|brand director/.test(t)) return 2;
  if (/marketing|creative|brand|ecommerce|e-commerce/.test(t)) return 1;
  return 0;
}

/** Same key on both sides of the join — the actor echoes the company URL with varying trailing slashes. */
export function companyKey(url: string | null | undefined): string {
  return String(url ?? "").toLowerCase().replace(/\/+$/, "");
}

/**
 * Everyone the employees actor returned, grouped by company and ranked best-first.
 *
 * ⚠ THIS EXISTS BECAUSE WE USED TO THROW THE REST AWAY.
 *
 * attachDecisionMakers() kept a single `best` per company and discarded the other two or three —
 * people we had ALREADY PAID $12/1k to find, complete with verified work emails. Under the
 * LinkedIn-first cadence that discarded set is precisely the material the company→email handoff
 * needs: when LinkedIn runs out of moves on the best-ranked person, the others are who gets
 * emailed. Fetching them a second time would be paying twice for the same rows.
 *
 * `allowed`, when given, drops companies that were not asked for — the actor occasionally echoes
 * a company we never requested, and a person attached to the wrong company poisons the
 * decision-maker, the email and the pitch all at once.
 */
export function groupDecisionMakers(
  people: DecisionMaker[], allowed?: Set<string>
): Map<string, DecisionMaker[]> {
  const byCompany = new Map<string, DecisionMaker[]>();
  for (const d of people) {
    const key = companyKey(d.companyUrl);
    if (!key) continue;
    if (allowed && !allowed.has(key)) continue;
    const arr = byCompany.get(key) ?? [];
    arr.push(d);
    byCompany.set(key, arr);
  }
  for (const arr of byCompany.values()) {
    arr.sort((a, b) => rankDecisionMaker(b) - rankDecisionMaker(a));
  }
  return byCompany;
}

/**
 * Is this address safe to send to while the domains are still warming?
 *
 * A bounce costs far more than a missed lead right now, so "risky" and catch-all addresses are
 * held back rather than sent blind. Shared by the brand enrichment and the handoff so the two
 * cannot drift into different definitions of a usable address.
 */
export function isSendableEmail(d: DecisionMaker): boolean {
  return !!d.email && d.emailStatus !== "invalid" && d.emailStatus !== "risky" && !d.emailCatchAll;
}

// ── Attaching a human to a freshly sourced brand ─────────────────────────────
//
// This is the step that makes the Brands tab useful the moment a brand appears: the source engines
// hand back info@ / hello@ and nothing else, and an outreach lane whose first touch lands in a shop
// mailbox is a lane that never books a call. Two Apify hops (company by domain-verified name, then
// its decision-makers) turn that into a named person with a title, a work email and — the thing the
// day-7 touch needs — a LinkedIn PROFILE URL sitting on the record, ready to open and connect.
//
// Cost discipline: resolveCompany is one actor call per brand, so it runs on a bounded slice of the
// batch (BRAND_PEOPLE_PER_RUN, default 12) and only on brands that still have a generic inbox. The
// employees actor is then called ONCE for every resolved company at a time, not once per company.

import type { NewProspect } from "./email-prospects";

const GENERIC_LOCAL = /^(info|hello|hej|kontakt|contact|support|sales|order|kundservice|post|mail|office|admin|team|hi|press|shop|webshop)$/i;

/** An address nobody owns. These are what 23 of the first 29 brands came back with. */
export function isGenericInbox(email: string | null | undefined): boolean {
  const local = String(email ?? "").split("@")[0];
  return !local || GENERIC_LOCAL.test(local);
}

export interface AttachPeopleResult {
  /** Brands we tried to resolve (the bounded slice). */
  attempted: number;
  /** Brands whose LinkedIn company page passed the domain check. */
  companiesResolved: number;
  /** Brands that came back with a named decision-maker. */
  peopleFound: number;
  /** Of those, the ones whose work email was clean enough to send to while domains are warming. */
  emailsUpgraded: number;
  /**
   * EVERY person the actor returned, by company LinkedIn URL, ranked best-first — not just the one
   * that got attached to the prospect. Callers that only want the best still read the mutated
   * prospects exactly as before; this is additive so nothing had to change to keep working.
   */
  byCompany: Map<string, DecisionMaker[]>;
}

/**
 * Enrich brands in place with their decision-maker. Never throws — a failed enrichment must not
 * lose a sourcing run, so the brand simply keeps its generic inbox and no LinkedIn profile.
 */
export async function attachDecisionMakers(
  prospects: NewProspect[],
  opts: { perRun?: number; perCompany?: number } = {}
): Promise<AttachPeopleResult> {
  const out: AttachPeopleResult = {
    attempted: 0, companiesResolved: 0, peopleFound: 0, emailsUpgraded: 0, byCompany: new Map(),
  };
  const cap = opts.perRun ?? Number(process.env.BRAND_PEOPLE_PER_RUN ?? 12);
  if (cap <= 0) return out;

  // Only brands that need a human, and only ones with the domain the verification hangs on.
  const targets = prospects
    .filter((p) => p.company && p.company_domain && isGenericInbox(p.email))
    .slice(0, cap);
  if (!targets.length) return out;
  out.attempted = targets.length;

  // Hop 1 — brand → LinkedIn company page, rejected unless its own website matches our domain.
  const byCompanyUrl = new Map<string, NewProspect>();
  for (const p of targets) {
    const c = await resolveCompany(p.company!, p.company_domain!);
    if (!c) continue;
    out.companiesResolved++;
    byCompanyUrl.set(c.linkedinUrl.toLowerCase().replace(/\/+$/, ""), p);
    p.raw = { ...(p.raw ?? {}), company_linkedin_url: c.linkedinUrl, company_employees: c.employeeCount };
  }
  if (!byCompanyUrl.size) return out;

  // Hop 2 — one batched call for every resolved company.
  let people: DecisionMaker[] = [];
  try {
    people = await findDecisionMakers({ companyUrls: [...byCompanyUrl.keys()], perCompany: opts.perCompany ?? 2 });
  } catch {
    return out;
  }

  // KEEP EVERYONE, RANKED. The best contact still wins the prospect record (founder > marketing
  // lead > anyone in marketing) — but the runners-up are no longer dropped on the floor. They are
  // returned on `byCompany` and stashed on the prospect's raw blob, because they are who the
  // company→email handoff writes to once LinkedIn is exhausted on the best-ranked person. We paid
  // for them; throwing them away meant paying again later for the same rows.
  out.byCompany = groupDecisionMakers(people, new Set(byCompanyUrl.keys()));

  for (const [key, ranked] of out.byCompany) {
    const p = byCompanyUrl.get(key);
    if (!p || !ranked.length) continue;
    const d = ranked[0];
    out.peopleFound++;
    p.first_name = d.firstName ?? p.first_name;
    p.last_name = d.lastName ?? p.last_name;
    p.full_name = d.name ?? p.full_name;
    p.title = d.title ?? p.title;
    // The profile URL is the point: the day-7 connect touch has nowhere to go without it.
    if (d.profileUrl) p.linkedin_url = d.profileUrl;
    p.raw = {
      ...(p.raw ?? {}),
      decision_maker: { ...d },
      // The runners-up, carried on the row so the handoff does not have to pay Apify again for
      // people this run already fetched.
      decision_makers: ranked.map((x) => ({ ...x })),
    };
    // Only trade a working generic inbox for a personal one we believe in — the sending domains are
    // still warming and a bounce costs more than a weaker recipient.
    if (isSendableEmail(d) && d.email) { p.email = d.email.toLowerCase(); out.emailsUpgraded++; }
  }
  return out;
}
