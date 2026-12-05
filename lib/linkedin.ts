import { runClaude, extractJson, JSON_CONTRACT, type RunClaudeOptions } from "./claude";
import { searchProfiles, type ApifySearchProfile } from "./apify";

// ACCOUNT-SAFETY ARCHITECTURE (2026-06-30):
//   READS that don't need Adam's session — sourcing/search + enrichment — go through Apify
//   (no cookie, no account, no ban risk). See sourceProfiles below + lib/apify.ts.
//   WRITES + viewer-relative reads that MUST use his account — connect, DM, inbox, and
//   acceptance degree-polls — go through the headless `claude -p` → LinkedIn MCP bridge and
//   are hard-capped + paced by their routes (see lib/limits.ts). Never bulk-scrape via the MCP.
//
// Account calls are BATCHED (a few actions per claude invocation) to amortize the ~40k-token
// global-context overhead each spawn carries.

// CRITICAL: there is ONE LinkedIn browser (a single persistent Chromium profile at
// ~/.linkedin-mcp/profile). Two `claude -p` spawns can't drive it at once — the second can't
// open the locked profile, so its actions fail (this is what made Source + Connect collide and
// trip the "weekly limit" breaker). We serialize every browser call through one promise chain so
// concurrent operations queue and run one-at-a-time instead of fighting over the profile.
let linkedinChain: Promise<unknown> = Promise.resolve();
function runLinkedIn(opts: RunClaudeOptions): Promise<string> {
  const run = linkedinChain.then(() => runClaude(opts), () => runClaude(opts));
  linkedinChain = run.catch(() => {});
  return run;
}

export interface SourcedProfile {
  full_name: string;
  headline: string | null;
  company: string | null;
  profile_url: string;
  linkedin_username: string | null;
  degree: string | null;        // "1st" | "2nd" | "3rd" (normalized from 1:a/2:a/3:e)
  // The COMPLETE Full-mode payload we already paid $0.004 for. Persisted to leads.search_profile so
  // qualify reuses it instead of re-buying the identical profile from the profile-scraper actor.
  raw: ApifySearchProfile;
}

export interface SearchQuery {
  keywords: string;
  location?: string;
  jobTitles?: string[];   // → actor's currentJobTitles filter (roles); keeps searchQuery boolean-free
  sector_group?: string;
  // Free actor-side filters — see lib/targeting.ts SourcingFilters.
  excludeJobTitles?: string[];
  companyHeadcount?: string[];
  recentlyPosted?: boolean;
  takePages?: number;
  autoSegment?: boolean;
  // Page cursor — `pageKey` identifies this query across runs, `startPage` is where to resume.
  pageKey?: string;
  startPage?: number;
}

/** Per-query outcome, so the caller can advance (or reset) that query's page cursor. */
export interface QueryYield {
  pageKey: string;
  startPage: number;
  found: number;
  pagesTaken: number;
}

export interface SourceHooks {
  /**
   * Called after EACH query with just that query's new profiles. Return true to stop the run.
   *
   * Sourcing bills per profile at fetch time, so waste can only be capped by not making the NEXT
   * call. Handing results back query-by-query lets the caller insert them, measure how many were
   * genuinely new, and abort a run that is clearly re-buying people we already own — instead of
   * blasting every query and discovering a 97% duplicate rate once the money is gone.
   */
  onQuery?: (profiles: SourcedProfile[], y: QueryYield) => Promise<boolean | void>;
}

/** username from a /in/<slug> URL */
export function usernameFromUrl(url: string): string | null {
  const m = url.match(/\/in\/([^/?#]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

/** Build a clean public /in/<slug> URL. Prefer publicIdentifier — the raw linkedinUrl can be
 *  an opaque URN (/in/ACwAAA…) that the connect step can't navigate to. */
function searchProfileUrl(p: ApifySearchProfile): string | null {
  if (p.publicIdentifier) return `https://www.linkedin.com/in/${p.publicIdentifier}`;
  const raw = p.linkedinUrl || p.publicProfileUrl || p.profileUrl || p.url;
  // Accept a raw URL only if it's a public slug, not a URN (URNs start with "AC...").
  if (raw && /\/in\//.test(raw) && !/\/in\/AC[A-Za-z0-9]/.test(raw)) return raw.split("?")[0];
  return null;
}

/**
 * Source leads via Apify LinkedIn search — NO LinkedIn account, NO ban risk (replaces the old
 * MCP search_people + get_sidebar_profiles calls that ran through Adam's session and burned his
 * search quota). `degree` is left null: connection-degree is viewer-relative and the no-cookie
 * scraper can't see it as "Adam"; the connect step handles already-connected / unconnectable
 * profiles gracefully. The 2nd arg is kept for call-site compatibility and ignored.
 */
export async function sourceProfiles(
  queries: SearchQuery[],
  _legacyIncludeSidebar = true,
  hooks: SourceHooks = {},
): Promise<SourcedProfile[]> {
  const byUrl = new Map<string, SourcedProfile>();
  for (const q of queries) {
    const fresh: SourcedProfile[] = [];   // profiles first seen in THIS query
    let results: ApifySearchProfile[] = [];
    const pagesTaken = Math.max(1, q.takePages ?? 1);
    try {
      results = await searchProfiles({
        query: q.keywords, location: q.location, jobTitles: q.jobTitles,
        maxItems: 25 * pagesTaken,
        excludeJobTitles: q.excludeJobTitles,
        companyHeadcount: q.companyHeadcount,
        recentlyPosted: q.recentlyPosted,
        takePages: q.takePages,
        startPage: q.startPage,
        autoSegment: q.autoSegment,
      });
    } catch (e) {
      // A single failed query shouldn't abort the whole run — but log it. A silent `continue` is how
      // the old boolean-searchQuery bug hid: every query returned nothing and the run looked "fine".
      console.error(`[source] query "${q.keywords}" (${q.location ?? "any"}) failed: ${e instanceof Error ? e.message : e}`);
      continue;
    }
    // Same reason: a filter combination that matches nobody must be visible, not silent.
    if (!results.length) {
      console.warn(`[source] query "${q.keywords}" (${q.location ?? "any"}) page ${q.startPage ?? 1} returned 0 results`);
    }
    for (const p of results) {
      const profile_url = searchProfileUrl(p);
      if (!profile_url || byUrl.has(profile_url)) continue;
      const full_name = (p.name || [p.firstName, p.lastName].filter(Boolean).join(" ")).trim();
      if (!full_name) continue;
      const sourced: SourcedProfile = {
        full_name,
        headline: p.headline ?? null,
        company: p.currentPosition?.[0]?.companyName ?? p.companyName ?? null,
        profile_url,
        linkedin_username: p.publicIdentifier ?? usernameFromUrl(profile_url),
        degree: null,
        raw: p,
      };
      byUrl.set(profile_url, sourced);
      fresh.push(sourced);
    }
    if (hooks.onQuery) {
      const stop = await hooks.onQuery(fresh, {
        pageKey: q.pageKey ?? "", startPage: q.startPage ?? 1,
        found: results.length, pagesTaken,
      });
      if (stop) {
        console.warn(`[source] stopping early after "${q.keywords}" (${q.location ?? "any"}) — caller signalled the run is wasting spend`);
        break;
      }
    }
  }
  return [...byUrl.values()];
}

// ─────────────────────────────────────────────────────────────────────────────
// What used to be here, and why it is gone
// ─────────────────────────────────────────────────────────────────────────────
//
// connectBatch(), sendMessages(), checkAcceptance() and getInboxReplies() lived below this line.
// They drove Adam's real LinkedIn account through a headless browser, and every one of them
// loaded the target's FULL profile page to do its job. That is the "hämtat en ovanligt stor
// mängd profilinformation" behaviour — the SCRAPING detector, not the invite limiter — and it
// restricted the account four separate times. The routes were stubbed to 410 in July 2026 and
// have been unreachable ever since.
//
// They are deleted rather than left dormant because dormant code gets switched back on. What
// remains in this file touches no account: usernameFromUrl() is string parsing, and
// sourceProfiles() goes through Apify with no cookie and no session.
//
// Acceptance detection is now lib/import-acceptance.ts — LinkedIn's own Connections.csv export,
// which costs one page load and carries no account risk at all. Replies are read by hand in the
// Replies tab.

/** A rate-limit or restriction message from LinkedIn, whatever produced it. */
export function isRateLimit(reason: string | null | undefined): boolean {
  return /limit|restrict|too many|try again later|unusual/i.test(reason ?? "");
}
