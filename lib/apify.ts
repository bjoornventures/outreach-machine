import { readFileSync } from "fs";
import { HOME } from "@/lib/runtime";

// ── token ────────────────────────────────────────────────────────────────────
let cachedToken: string | null = null;
function apifyToken(): string {
  if (cachedToken) return cachedToken;
  if (process.env.APIFY_TOKEN) return (cachedToken = process.env.APIFY_TOKEN);
  // Fallback: Adam keeps the token in the shared workspace env file.
  try {
    const raw = readFileSync(`${HOME}/Documents/Claude/.env.api`, "utf8");
    for (const line of raw.split("\n")) {
      const m = line.match(/^\s*APIFY[A-Z_]*\s*=\s*(.*)\s*$/);
      if (m) return (cachedToken = m[1].replace(/^["']|["']$/g, "").trim());
    }
  } catch {}
  throw new Error("APIFY_TOKEN not set (env or the workspace .env.api)");
}

// ── the day's budget (Adam, 26 Nov 2026: "$90 is already a lot for me") ───────────────────────────
// The month's $90 went in a week, $31 of it on one day when three new finders ran at once. Apify's own
// monthly cap is now $50, and this keeps any one day from eating it: the finders (searches for NEW
// people: following lists, hashtags, Meta ads, LinkedIn search, YouTube and Google search) stop for the
// day once the day's spend reaches APIFY_FINDER_DAY_USD; everything else (reading a prospect we already
// have, for his gift) stops at APIFY_DAY_USD. Spend is read from Apify's own run list, so every process
// sees the same number.
export const APIFY_FINDERS = /instagram-following-scraper|instagram-hashtag-scraper|facebook-ads-scraper|linkedin-profile-search|youtube-scraper|google-search-scraper/i;
export const APIFY_DAY_USD = Number(process.env.APIFY_DAY_USD ?? 2.5);
export const APIFY_FINDER_DAY_USD = Number(process.env.APIFY_FINDER_DAY_USD ?? 1);
export class ApifyBudgetError extends Error {}
let spentCache: { at: number; usd: number } | null = null;
/** Dollars spent on Apify since midnight Bali time (all actors, every process). */
export async function apifySpentToday(): Promise<number> {
  if (spentCache && Date.now() - spentCache.at < 60_000) return spentCache.usd;
  const bali = new Date(Date.now() + 8 * 3_600_000); bali.setUTCHours(0, 0, 0, 0);
  const since = new Date(bali.getTime() - 8 * 3_600_000).toISOString();
  let usd = 0;
  for (let off = 0; off < 3000; off += 500) {
    const r = await fetch(`https://api.apify.com/v2/actor-runs?desc=1&limit=500&offset=${off}&token=${apifyToken()}`);
    if (!r.ok) return spentCache?.usd ?? 0; // cannot read: do not block on our own check
    const items = (((await r.json()) as { data?: { items?: { startedAt?: string; usageTotalUsd?: number }[] } }).data?.items) ?? [];
    for (const it of items) if ((it.startedAt ?? "") >= since) usd += it.usageTotalUsd ?? 0;
    if (items.length < 500 || (items.at(-1)?.startedAt ?? "") < since) break;
  }
  spentCache = { at: Date.now(), usd };
  return usd;
}
/** Throws ApifyBudgetError when today's budget for this actor is spent. Call before starting a paid run. */
export async function apifyBudgetCheck(actor: string): Promise<void> {
  const finder = APIFY_FINDERS.test(actor);
  const cap = finder ? APIFY_FINDER_DAY_USD : APIFY_DAY_USD;
  const spent = await apifySpentToday().catch(() => 0);
  if (spent >= cap) throw new ApifyBudgetError(`Apify day budget used: $${spent.toFixed(2)} of $${cap.toFixed(2)} for ${finder ? "finders" : "reads"} today (${actor} waits for tomorrow)`);
}

/** How long to wait for an actor to finish before giving up on the whole call. */
const RUN_DEADLINE_MS = 15 * 60 * 1000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Start an actor, wait for it, read its dataset.
 *
 * ⚠ THIS USED TO BE ONE `run-sync-get-dataset-items` CALL, AND A SLOW ACTOR KILLED THE WHOLE RUN.
 *
 * That endpoint holds the HTTP connection open for the entire actor run. Node's fetch gives up on a
 * response that takes more than five minutes — `TypeError: fetch failed / read ETIMEDOUT` — and a
 * LinkedIn search with several queries goes past that regularly. The failure lands as a thrown
 * fetch error in the middle of sourcing, so the run dies having already SPENT the Apify credits:
 * the actor keeps going on their side and finishes, and we simply never read the results. Killed a
 * live connect refill on 2026-09-08.
 *
 * Three short requests instead of one long one: start the run, poll its status, then read the
 * dataset. Nothing waits on a socket for longer than a normal API call.
 */
export async function runSync<T = Record<string, unknown>>(
  actor: string,
  input: Record<string, unknown>
): Promise<T[]> {
  const token = apifyToken();
  await apifyBudgetCheck(actor);

  const started = await fetch(`https://api.apify.com/v2/acts/${actor}/runs?token=${token}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
  });
  if (!started.ok) {
    throw new Error(`Apify ${actor} HTTP ${started.status}: ${(await started.text()).slice(0, 300)}`);
  }
  const run = ((await started.json()) as { data?: { id?: string; defaultDatasetId?: string } }).data;
  if (!run?.id || !run.defaultDatasetId) throw new Error(`Apify ${actor}: run started with no id`);

  const deadline = Date.now() + RUN_DEADLINE_MS;
  let status = "READY";
  // 2s while it is spinning up, easing to 15s — a long scrape should not be polled 400 times.
  for (let wait = 2000; Date.now() < deadline; wait = Math.min(wait * 1.4, 15000)) {
    await sleep(wait);
    const res = await fetch(`https://api.apify.com/v2/actor-runs/${run.id}?token=${token}`);
    // A blip on a STATUS check is not a reason to throw away a run that is still going: keep polling
    // until the deadline. Only the actor's own verdict, or the deadline, ends this loop.
    if (!res.ok) continue;
    status = ((await res.json()) as { data?: { status?: string } }).data?.status ?? status;
    if (status !== "READY" && status !== "RUNNING") break;
  }
  if (status !== "SUCCEEDED") {
    // ABORTED and TIMED-OUT actors still write what they managed to collect, so read the dataset
    // anyway and let the caller work with a short result rather than losing the spend entirely.
    console.warn(`[apify] ${actor} run ${run.id} ended ${status} — reading whatever it wrote`);
  }

  // No `clean=true`: run-sync-get-dataset-items did not clean either, and every mapper in this file
  // reads optional keys. Same bytes as before, fetched a different way.
  const items = await fetch(
    `https://api.apify.com/v2/datasets/${run.defaultDatasetId}/items?token=${token}`);
  if (!items.ok) {
    throw new Error(`Apify ${actor} dataset HTTP ${items.status}: ${(await items.text()).slice(0, 300)}`);
  }
  return (await items.json()) as T[];
}

// ── shaped output (the subset the scorer consumes) ───────────────────────────
export interface ApifyProfile {
  headline?: string;
  about?: string;
  followerCount?: number;
  connectionsCount?: number;
  photo?: string;
  coverPicture?: unknown;        // BANNER — presence/quality feeds packaging score
  location?: { countryCode?: string; linkedinText?: string; parsed?: { text?: string } };
  // The profile's own current job carries the EXACT employer — its LinkedIn page URL and its logo.
  // Use these instead of searching the company directory by name (see enrichCompany).
  currentPosition?: Array<{
    companyName?: string;
    position?: string;
    companyLinkedinUrl?: string;
    companyUniversalName?: string;
    companyLogo?: unknown;
  }>;
  experience?: unknown[];
  [key: string]: unknown;
}

export interface ApifyPost {
  postedAt?: { timestamp?: number; date?: string; postedAgoText?: string };
  content?: string;
  engagement?: { likes?: number; comments?: number; shares?: number };
  [key: string]: unknown;
}

export interface ApifyCompany {
  name?: string;
  website?: string;
  employeeCount?: number;
  employeeCountRange?: { start?: number; end?: number };
  industries?: string[];
  description?: string;
  logo?: unknown;
  logoUrl?: string;
  [key: string]: unknown;
}

/** Pull the first usable http(s) image URL out of a string or nested object (LinkedIn image fields vary). */
export function pickImageUrl(v: unknown, depth = 0): string | null {
  if (!v || depth > 3) return null;
  if (typeof v === "string") return /^https?:\/\//.test(v) ? v : null;
  if (Array.isArray(v)) { for (const x of v) { const u = pickImageUrl(x, depth + 1); if (u) return u; } return null; }
  if (typeof v === "object") {
    // Prefer the largest/explicit url-ish keys first.
    for (const k of ["url", "original", "large", "expandedUrl", "displayImage", "rootUrl"]) {
      const u = pickImageUrl((v as Record<string, unknown>)[k], depth + 1);
      if (u) return u;
    }
    for (const val of Object.values(v as Record<string, unknown>)) { const u = pickImageUrl(val, depth + 1); if (u) return u; }
  }
  return null;
}

/**
 * The company logo (our most reliable brand-color signal) arrives under different keys across
 * HarvestAPI company-actor builds — logo / logoUrl / logoResolutionResult / image / etc. Check the
 * known keys first, then scan any remaining key that looks image-ish, so a field rename can't
 * silently drop the logo and force the banner onto the neutral fallback palette.
 */
export function pickCompanyLogo(company: ApifyCompany | null): string | null {
  if (!company) return null;
  const rec = company as Record<string, unknown>;
  for (const k of ["logo", "logoUrl", "logoResolutionResult", "companyLogo", "logoImage", "image", "profilePicture", "picture"]) {
    const u = pickImageUrl(rec[k]);
    if (u) return u;
  }
  for (const [k, v] of Object.entries(rec)) {
    if (/logo|image|picture|avatar|icon/i.test(k)) { const u = pickImageUrl(v); if (u) return u; }
  }
  return null;
}

// Lead-search result (HarvestAPI "Short" mode → name/headline/url, no deep profile).
// Field names vary across HarvestAPI builds, so consumers map defensively.
export interface ApifySearchProfile {
  name?: string;
  firstName?: string;
  lastName?: string;
  headline?: string;
  linkedinUrl?: string;
  publicProfileUrl?: string;
  profileUrl?: string;
  url?: string;
  publicIdentifier?: string;
  companyName?: string;
  currentPosition?: Array<{ companyName?: string; position?: string }>;
  [key: string]: unknown;
}

// ── public API (verified actors + input shapes, Phase 0) ─────────────────────

// Company-headcount filter codes exposed by the search actor (`companyHeadcount`).
// A = Self-Employed, B = 1-10, C = 11-50, D = 51-200, E = 201-500, F = 501-1k, G = 1k-5k,
// H = 5k-10k, I = 10k+.
export const HEADCOUNT_CODES = {
  solo: "A", h1_10: "B", h11_50: "C", h51_200: "D", h201_500: "E",
  h501_1k: "F", h1k_5k: "G", h5k_10k: "H", h10k_plus: "I",
} as const;

/**
 * Search LinkedIn profiles via Apify (no cookie, no account) — the no-ban replacement for
 * the MCP `search_people` call. Uses "Full" mode (~$0.10/page + $0.004/profile): "Short" mode
 * returns only opaque URN-based URLs with no public slug or headline, which the connect step
 * can't navigate to. Full mode returns `publicIdentifier` (clean /in/<slug>), `headline`, and
 * rich profile data — verified live 2026-06-30.
 *
 * COST NOTE: the Full-mode payload returned here is field-for-field identical to what the separate
 * profile-scraper actor sells (verified 2026-08-02 by diffing live dataset items from both actors).
 * Callers MUST persist it (leads.search_profile) so `enrichLead` can skip the duplicate $0.004 scrape.
 *
 * The native filters below are free — they narrow the result set BEFORE the $0.004/profile charge,
 * unlike our post-hoc pre-filter and rubric which pay first and drop after. Every one is optional and
 * omitted from the payload when unset, so an unfiltered call behaves exactly as it did before.
 */
export async function searchProfiles(opts: {
  query: string;
  location?: string;
  jobTitles?: string[];
  maxItems?: number;
  /** Job titles to exclude at the source (students, recruiters, assistants…). Free. */
  excludeJobTitles?: string[];
  /** Company-headcount buckets to keep — see HEADCOUNT_CODES. Free. */
  companyHeadcount?: string[];
  /** Only people who posted on LinkedIn in the last 30 days. Free. */
  recentlyPosted?: boolean;
  /** Search pages to pull (25 profiles each). Depth per term instead of breadth across terms. */
  takePages?: number;
  /** 1-based page to start at. The lever against re-buying the same top-25 every run. */
  startPage?: number;
  /** Split a broad query into LinkedIn-filter segments to get past the ~1000-result search cap. */
  autoSegment?: boolean;
}): Promise<ApifySearchProfile[]> {
  const input: Record<string, unknown> = {
    searchQuery: opts.query,
    maxItems: opts.maxItems ?? 25,
    profileScraperMode: "Full",
  };
  if (opts.location) input.locations = [opts.location];
  if (opts.jobTitles?.length) input.currentJobTitles = opts.jobTitles;
  if (opts.excludeJobTitles?.length) input.excludeCurrentJobTitles = opts.excludeJobTitles;
  if (opts.companyHeadcount?.length) input.companyHeadcount = opts.companyHeadcount;
  if (opts.recentlyPosted) input.recentlyPostedOnLinkedIn = true;
  if (opts.takePages && opts.takePages > 1) input.takePages = opts.takePages;
  if (opts.startPage && opts.startPage > 1) input.startPage = opts.startPage;
  if (opts.autoSegment) input.autoQuerySegmentation = true;
  return runSync<ApifySearchProfile>("harvestapi~linkedin-profile-search", input);
}

export async function enrichProfile(profileUrl: string): Promise<ApifyProfile | null> {
  const items = await runSync<ApifyProfile>("harvestapi~linkedin-profile-scraper", {
    urls: [profileUrl],
  });
  return items[0] ?? null;
}

export async function enrichPosts(profileUrl: string, maxPosts = 10): Promise<ApifyPost[]> {
  return runSync<ApifyPost>("harvestapi~linkedin-profile-posts", {
    targetUrls: [profileUrl],
    maxPosts,
  });
}

/**
 * Fetch the prospect's employer. ALWAYS prefer `url` — it names one exact company page.
 *
 * A `name` search is a keyword lookup against the whole LinkedIn company directory and we take
 * items[0], which is a guess. On 2026-08-16 that guess put Grant Hale (Founding Partner at the
 * Swedish design studio MONDO, orange + black) on the US "Mondo" at mondo.com, whose favicon is
 * mint green — and the banner came out black + mint, a stranger's brand on his profile. Every
 * downstream field inherits the mistake: website, logo, employee count, industries, description.
 * The profile itself carries `currentPosition[0].companyLinkedinUrl`, so the guess is avoidable.
 */
export async function enrichCompany(opts: { url?: string; name?: string }): Promise<ApifyCompany | null> {
  if (!opts.url && !opts.name) return null;
  const input = opts.url ? { companies: [opts.url] } : { searches: [opts.name] };
  const items = await runSync<ApifyCompany>("harvestapi~linkedin-company", input);
  return items[0] ?? null;
}
