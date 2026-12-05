import { enrichProfile, enrichPosts, enrichCompany, pickImageUrl, pickCompanyLogo, type ApifyProfile } from "./apify";


// Compact, scorer-ready bundle distilled from the 3 HarvestAPI actors. Cached in leads.raw_profile.
export interface EnrichedLead {
  headline: string | null;
  about: string | null;
  followerCount: number | null;
  connectionsCount: number | null;
  hasPhoto: boolean;
  hasBanner: boolean;                 // coverPicture present → packaging signal
  countryCode: string | null;
  locationText: string | null;
  currentCompany: string | null;
  // social-presence signals
  postCount: number;                  // posts found in window
  mostRecentPostDaysAgo: number | null;
  postsPerWeek: number | null;        // posting cadence across the fetched window (null if unknown)
  postsSkipped?: boolean;             // posts actor deliberately not paid for (already-dead lead)
  avgEngagement: number | null;       // mean (likes+comments+shares) across fetched posts
  recentPostSamples: string[];        // up to 3 short snippets (content potential)
  // company signals
  companyEmployeeCount: number | null;
  companyIndustries: string[];
  companyWebsite: string | null;
  companyDescription: string | null;
  // How the employer was looked up. "url" = the exact LinkedIn company page off the profile's current
  // job (cannot be ambiguous); "name" = a directory keyword search whose first hit is a GUESS and
  // routinely lands on a different business entirely — "Impulso" resolved to a Brazilian ad agency,
  // "MONDO" to mondo.com. Stamped so the generate step can tell a trustworthy bundle from a poisoned
  // one and re-resolve the latter, instead of repainting the same wrong brand on every retry.
  companyResolvedBy?: "url" | "name" | null;
  // brand assets — used to derive the prospect's banner palette (vision)
  coverUrl: string | null;            // their current LinkedIn banner
  photoUrl: string | null;            // profile photo
  companyLogoUrl: string | null;      // company logo
  enriched_at: string;
}

function daysAgo(ts?: number): number | null {
  if (!ts) return null;
  return Math.max(0, Math.round((Date.now() - ts) / 86_400_000));
}

/** The post-derived slice of EnrichedLead. Extracted so the deferred second pass (attachPosts)
 *  computes these fields identically to a single-shot enrichment. */
function computePostFields(posts: Awaited<ReturnType<typeof enrichPosts>>) {
  const engagements = posts
    .map((p) => (p.engagement?.likes ?? 0) + (p.engagement?.comments ?? 0) + (p.engagement?.shares ?? 0))
    .filter((n) => Number.isFinite(n));
  const avgEngagement = engagements.length
    ? Math.round(engagements.reduce((a, b) => a + b, 0) / engagements.length)
    : null;

  const timestamps = posts.map((p) => p.postedAt?.timestamp).filter((t): t is number => !!t);
  const mostRecent = timestamps.length ? Math.max(...timestamps) : undefined;
  // Posting cadence: posts across the span covered by the fetched window (per week).
  const oldest = timestamps.length ? Math.min(...timestamps) : undefined;
  const spanDays = mostRecent && oldest && mostRecent > oldest ? (mostRecent - oldest) / 86_400_000 : null;
  const postsPerWeek = spanDays && spanDays >= 1
    ? Math.round((posts.length / spanDays) * 7 * 10) / 10
    : null;

  return {
    postCount: posts.length,
    mostRecentPostDaysAgo: daysAgo(mostRecent),
    postsPerWeek,
    avgEngagement,
    recentPostSamples: posts.slice(0, 3).map((p) => (p.content ?? "").slice(0, 200)).filter(Boolean),
  };
}

/**
 * Buy the posting history for a lead that has ALREADY survived a first rubric pass, and merge it in.
 *
 * Posts are the most expensive actor (~$0.010/lead at a 5-post window, vs $0.004 for the company).
 * 41% of everything we enrich is disqualified anyway, and none of the reasons that dominate — sector,
 * role, agency, solo company — depend on posting history. Buying it before the rubric has had a
 * chance to reject the lead is money spent to enrich a record we're about to throw away.
 */
export async function attachPosts(base: EnrichedLead, profileUrl: string): Promise<EnrichedLead> {
  const posts = await enrichPosts(profileUrl, MAX_POSTS).catch((e) => {
    console.error(`[enrich] deferred posts failed for ${profileUrl}: ${e instanceof Error ? e.message : e}`);
    return [];
  });
  return { ...base, ...computePostFields(posts), postsSkipped: false };
}

/**
 * Re-resolve JUST the employer on an already-enriched lead, using the exact company URL from the
 * cached profile payload. Costs one company-actor call (~$0.004) — no profile scrape, no posts.
 *
 * Every lead enriched before 2026-08-16 had its company resolved by NAME SEARCH, so an ambiguous
 * name could bake a different company's website + logo into raw_profile permanently — and the banner
 * palette is derived from exactly those. Regenerate reuses raw_profile, so without this the wrong
 * colors would survive every retry. Returns `base` untouched when there's no URL to improve on.
 */
export async function refreshCompany(
  base: EnrichedLead,
  profile: ApifyProfile | null,
  profileUrl?: string
): Promise<EnrichedLead> {
  // No cached search payload (screenshot-imported leads never had one) — buy the profile scrape,
  // it's $0.004 and it's the only place the exact company URL exists. Without it these leads could
  // never escape the name-search palette, no matter how many times Adam hit Regenerate.
  const p = profile ?? (profileUrl
    ? await enrichProfile(profileUrl).catch((e) => {
        console.error(`[enrich] profile refetch failed for ${profileUrl}: ${e instanceof Error ? e.message : e}`);
        return null;
      })
    : null);
  const sig = profileSignals(p, base.currentCompany);
  if (!sig.currentCompanyUrl) return base;
  const company = await enrichCompany({ url: sig.currentCompanyUrl }).catch((e) => {
    console.error(`[enrich] company refresh failed for ${sig.currentCompanyUrl}: ${e instanceof Error ? e.message : e}`);
    return null;
  });
  if (!company) return base;
  return {
    ...base,
    currentCompany: sig.currentCompany ?? base.currentCompany,
    companyEmployeeCount: company.employeeCount ?? company.employeeCountRange?.start ?? base.companyEmployeeCount,
    companyIndustries: company.industries ?? base.companyIndustries,
    companyWebsite: company.website ?? null,
    companyDescription: (company.description ?? null) as string | null,
    // Reached only via sig.currentCompanyUrl, so this bundle is now URL-resolved by definition.
    companyResolvedBy: "url",
    companyLogoUrl: sig.currentCompanyLogoUrl ?? pickCompanyLogo(company),
  };
}

/** The half of EnrichedLead that comes from the PROFILE alone — no company actor, no posts actor,
 *  therefore free once the search payload is cached. This is what the stage-A gate scores on. */
export interface ProfileSignals {
  headline: string | null;
  about: string | null;
  followerCount: number | null;
  connectionsCount: number | null;
  hasPhoto: boolean;
  hasBanner: boolean;
  countryCode: string | null;
  locationText: string | null;
  currentCompany: string | null;
  // The employer's exact LinkedIn page + logo, straight off the profile's current job. These make
  // the company lookup exact instead of a name search that can land on the wrong company entirely.
  currentCompanyUrl: string | null;
  currentCompanyLogoUrl: string | null;
  currentTitle: string | null;
  experienceCount: number;
  coverUrl: string | null;
  photoUrl: string | null;
}

export function profileSignals(profile: ApifyProfile | null, fallbackCompany: string | null): ProfileSignals {
  return {
    headline: profile?.headline ?? null,
    about: (profile?.about ?? null) as string | null,
    followerCount: profile?.followerCount ?? null,
    connectionsCount: profile?.connectionsCount ?? null,
    hasPhoto: !!profile?.photo,
    hasBanner: !!profile?.coverPicture,
    countryCode: profile?.location?.countryCode ?? null,
    locationText: profile?.location?.linkedinText ?? profile?.location?.parsed?.text ?? null,
    currentCompany: profile?.currentPosition?.[0]?.companyName ?? fallbackCompany ?? null,
    currentCompanyUrl: profile?.currentPosition?.[0]?.companyLinkedinUrl?.trim() || null,
    currentCompanyLogoUrl: pickImageUrl(profile?.currentPosition?.[0]?.companyLogo),
    currentTitle: profile?.currentPosition?.[0]?.position ?? null,
    experienceCount: Array.isArray(profile?.experience) ? profile.experience.length : 0,
    coverUrl: pickImageUrl(profile?.coverPicture),
    photoUrl: pickImageUrl(profile?.photo) ?? pickImageUrl(profile?.profilePicture)
      ?? pickImageUrl(profile?.picture) ?? pickImageUrl(profile?.avatar),
  };
}

// POSTS is by far the most expensive actor per lead — measured over July 2026 it was 32% of the
// whole Apify bill ($11.26 of $35.41) at ~$0.0186/lead, ~5x the profile scraper ($0.0039) and the
// company actor ($0.0036). It bills per POST, so the window size is the price. Scoring consumes only
// cadence + avg engagement + 3 samples, all of which survive a 5-post window intact; 10 was paying
// double for detail nothing reads. Override with APIFY_MAX_POSTS if a scoring change ever needs more.
const MAX_POSTS = Number(process.env.APIFY_MAX_POSTS ?? 5);

// Many leads in a batch share an employer (sector-targeted searches cluster hard), and the company
// actor was re-scraping the same company once per lead — 603 runs last month for far fewer distinct
// companies. Memoise per process: same name, same answer, one paid run.
const companyCache = new Map<string, Promise<Awaited<ReturnType<typeof enrichCompany>>>>();
/**
 * Look the employer up by its LinkedIn page URL when the profile gave us one, and only fall back to
 * a name search when it didn't. The name search is a directory keyword lookup whose first hit is a
 * guess — it is how "MONDO" became mondo.com and painted a prospect's banner in another company's
 * mint green. The URL names exactly one company and cannot be ambiguous.
 */
function enrichCompanyCached(name: string, url: string | null) {
  const key = url ? `url:${url.toLowerCase()}` : `name:${name.trim().toLowerCase()}`;
  const hit = companyCache.get(key);
  if (hit) return hit;
  if (!url) {
    console.warn(`[enrich] no company URL on the profile for "${name}" — falling back to a NAME search, which can match the wrong company`);
  }
  const p = enrichCompany(url ? { url } : { name }).catch((e) => {
    console.error(`[enrich] company failed for "${url ?? name}": ${e instanceof Error ? e.message : e}`);
    companyCache.delete(key); // don't cache a transient failure as "no company"
    return null;
  });
  companyCache.set(key, p);
  return p;
}

/** Run the no-cookie actors for one lead and distill to a scorer-ready bundle.
 * The PROFILE actor is primary — if it fails the caller skips the lead. The POSTS and COMPANY
 * actors are SECONDARY: a transient Apify error there (e.g. a 502 Bad Gateway on the company actor,
 * which once killed an entire qualify run) is caught and treated as "no data", so one flaky upstream
 * call never takes down the batch.
 *
 * Order matters for COST. Profile + company (~$0.0075 combined) run first, then `skipPosts` gets to
 * veto the expensive posts call (~$0.0186) for leads that are already structurally dead — a solo
 * company is a hard disqualifier in the rubric, so buying their posting history just to confirm a
 * verdict we've already reached is pure waste. 228 leads last month were enriched in full and then
 * disqualified anyway. */
// How long a cached search payload stays trustworthy. Headline, employer and banner do change, and a
// lead that sat in the queue for months should be re-read rather than scored on stale data — but the
// qualify step normally runs within days of sourcing, so this rarely triggers.
const SEARCH_PROFILE_MAX_AGE_DAYS = Number(process.env.SEARCH_PROFILE_MAX_AGE_DAYS ?? 45);

/** True when a cached search payload is present and recent enough to score from. */
export function canReuseSearchProfile(
  searchProfile: Record<string, unknown> | null | undefined,
  sourcedAt: string | null | undefined,
): boolean {
  if (!searchProfile || typeof searchProfile !== "object") return false;
  // A payload with no headline AND no about is a Short-mode/partial record — not worth scoring from.
  if (!("headline" in searchProfile) && !("about" in searchProfile)) return false;
  if (!sourcedAt) return true;
  const ageDays = (Date.now() - new Date(sourcedAt).getTime()) / 86_400_000;
  return Number.isFinite(ageDays) && ageDays <= SEARCH_PROFILE_MAX_AGE_DAYS;
}

export async function enrichLead(
  profileUrl: string,
  fallbackCompany: string | null,
  opts: {
    skipPosts?: (ctx: { employeeCount: number | null }) => boolean;
    /* Pre-fetched profile (leads.search_profile). When set, the $0.004 profile-scraper call is
     * skipped entirely — the search actor's Full mode already returned this exact payload and we
     * paid for it at source time. Verified 2026-08-02: identical field set across both actors. */
    profile?: ApifyProfile | null;
  } = {}
): Promise<EnrichedLead> {
  const profile = opts.profile ?? (await enrichProfile(profileUrl));
  const sig = profileSignals(profile, fallbackCompany);

  const companyName = sig.currentCompany;
  const company = companyName || sig.currentCompanyUrl
    ? await enrichCompanyCached(companyName ?? "", sig.currentCompanyUrl)
    : null;

  const employeeCount = company?.employeeCount ?? company?.employeeCountRange?.start ?? null;
  const postsSkipped = opts.skipPosts?.({ employeeCount }) ?? false;
  const posts = postsSkipped
    ? []
    : await enrichPosts(profileUrl, MAX_POSTS).catch((e) => {
        console.error(`[enrich] posts failed for ${profileUrl}: ${e instanceof Error ? e.message : e}`);
        return [];
      });

  const post = computePostFields(posts);

  return {
    headline: sig.headline,
    about: sig.about,
    followerCount: sig.followerCount,
    connectionsCount: sig.connectionsCount,
    hasPhoto: sig.hasPhoto,
    hasBanner: sig.hasBanner,
    countryCode: sig.countryCode,
    locationText: sig.locationText,
    currentCompany: companyName,
    ...post,
    postsSkipped,
    companyEmployeeCount: employeeCount,
    companyIndustries: company?.industries ?? [],
    // Only trust the website (and the favicon palette derived from it) when the company was resolved
    // by URL. A name-searched company can be a different business, and its domain would then hand
    // deriveBrandPalette a stranger's brand colors.
    companyWebsite: (sig.currentCompanyUrl ? company?.website : null) ?? null,
    companyDescription: (company?.description ?? null) as string | null,
    companyResolvedBy: company ? (sig.currentCompanyUrl ? "url" : "name") : null,
    coverUrl: sig.coverUrl,
    photoUrl: sig.photoUrl,
    // The profile's own current-job logo first: it belongs to the employer this person actually
    // works for, with no lookup in between. The company actor's logo is the fallback.
    companyLogoUrl: sig.currentCompanyLogoUrl ?? pickCompanyLogo(company),
    enriched_at: new Date().toISOString(),
  };
}
