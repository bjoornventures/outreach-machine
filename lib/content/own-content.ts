import { supabaseAdmin } from "@/lib/content/supabase";
import { fetchInstagramReels, fetchInstagramStats, shortcodeFromUrl } from "@/lib/content/research";
import { getScrapeState, upsertScrapeState } from "@/lib/content/scrape-state";
import { computeOutlierScores } from "@/lib/content/own-metrics";

// How many reels the FIRST (or manual deep) scan pulls per account. Refreshes
// after that are incremental (onlyPostsNewerThan), so this only costs once.
const DEEP_LIMIT = 100;

export interface OwnPost {
  id: string;
  shortcode: string;
  caption: string | null;
  hook: string | null;
  views: number;
  likes: number;
  comments: number;
  url: string | null;
  video_url: string | null;
  thumbnail: string | null;
  posted_at: string | null;
}

export type OwnStatus = "ok" | "apify_failed" | "needs_migration" | "no_data";

export interface OwnContentResult {
  followers: number | null;
  avgViews: number | null;
  avgEngagement: number | null;
  totalPosts: number;
  newCount: number;          // reels added by THIS pull (0 on a no-change refresh)
  topPosts: OwnPost[];       // all-time, ranked by views (desc)
  mode: "deep" | "incremental";
  status: OwnStatus;         // so the UI can say exactly what happened
  message: string;           // human-readable status line
}

// Supabase signals a missing table with Postgres code 42P01 ("undefined_table").
function isMissingTable(err: { code?: string; message?: string } | null): boolean {
  return !!err && (err.code === "42P01" || /does not exist/i.test(err.message ?? ""));
}

const OWN_COLS =
  "id, shortcode, caption, hook, views, likes, comments, url, video_url, thumbnail, posted_at";

/** All-time top own reels, ranked by views (desc). Read-only — no scraping. */
export async function getOwnTopPosts(accountId: string, limit = 30): Promise<OwnPost[]> {
  const { data } = await supabaseAdmin
    .from("own_posts")
    .select(OWN_COLS)
    .eq("account_id", accountId)
    .order("views", { ascending: false })
    .limit(limit);
  return (data as OwnPost[] | null) ?? [];
}

/** Cached snapshot for the "Your content" section without spending Apify credits. */
export async function getOwnContentSnapshot(accountId: string, handle: string): Promise<OwnContentResult> {
  const [state, topPosts, countRes] = await Promise.all([
    getScrapeState(accountId, handle, "own"),
    getOwnTopPosts(accountId),
    supabaseAdmin.from("own_posts").select("views, likes", { count: "exact" }).eq("account_id", accountId),
  ]);

  const needsMigration = isMissingTable(countRes.error);
  const rows = (countRes.data as { views: number; likes: number }[] | null) ?? [];
  const avgViews = rows.length ? Math.round(rows.reduce((s, r) => s + (r.views || 0), 0) / rows.length) : null;
  const avgLikes = rows.length ? Math.round(rows.reduce((s, r) => s + (r.likes || 0), 0) / rows.length) : null;
  const followers = state?.followers ?? null;
  const avgEngagement = followers && avgLikes && followers > 0
    ? parseFloat(((avgLikes / followers) * 100).toFixed(2)) : null;
  return {
    followers, avgViews, avgEngagement,
    totalPosts: countRes.count ?? rows.length,
    newCount: 0,
    topPosts,
    mode: state?.last_scraped_at ? "incremental" : "deep",
    status: needsMigration ? "needs_migration" : "ok",
    message: needsMigration
      ? "Run supabase/migration_own_content.sql in Supabase — the own_posts table doesn't exist yet."
      : topPosts.length ? `${topPosts.length} reels stored.` : "No content pulled yet — hit Refresh my content.",
  };
}

/**
 * Pull the client's own reels and upsert into own_posts keyed by shortcode
 * ("scrape once"). First run (or `deep`) pulls the back catalogue; later refreshes
 * pull only reels newer than last_scraped_at, so spend stays in the pennies.
 * Existing reels just get their view/like/comment counts refreshed — transcript
 * and analysis (Stage B) are never touched.
 */
export async function refreshOwnContent(
  accountId: string,
  handle: string,
  opts: { deep?: boolean } = {},
): Promise<OwnContentResult> {
  const state = await getScrapeState(accountId, handle, "own");
  const firstOrDeep = !state?.last_scraped_at || !!opts.deep;
  const onlyNewer = firstOrDeep ? null : state!.last_scraped_at;
  const mode: "deep" | "incremental" = firstOrDeep ? "deep" : "incremental";

  // Reels (deep history or just-new) + one cheap profile call for follower count.
  const reels = await fetchInstagramReels(handle, DEEP_LIMIT, onlyNewer, DEEP_LIMIT);
  const profile = await fetchInstagramStats(handle);
  const followers = profile?.followers ?? state?.followers ?? null;
  // Both Apify calls returning null means the token/credits/network failed — not
  // "this account has no reels". Surface it instead of silently storing nothing.
  const apifyDown = reels === null && profile === null;

  let newCount = 0;
  let tableMissing = false;
  const now = new Date().toISOString();
  for (const p of reels?.recentPosts ?? []) {
    const shortcode = p.shortcode ?? shortcodeFromUrl(p.url);
    if (!shortcode) continue; // can't dedup without a stable key — skip (rare)

    // Does this reel already exist? (so we can report a true "new" count + keep its views)
    const { data: existing, error: selErr } = await supabaseAdmin
      .from("own_posts").select("id, views").eq("account_id", accountId).eq("shortcode", shortcode).maybeSingle();
    if (isMissingTable(selErr)) { tableMissing = true; break; }
    if (!existing) newCount++;
    // Instagram returns view counts only intermittently — never overwrite a real
    // number with 0 just because this particular scrape came back view-less.
    const finalViews = (p.views ?? 0) > 0 ? (p.views ?? 0) : ((existing as { views?: number } | null)?.views ?? 0);

    // Upsert refreshes counts on known reels; transcript/analysis/hook are omitted
    // so a re-scrape never clobbers Stage B enrichment.
    const { error: upErr } = await supabaseAdmin.from("own_posts").upsert({
      account_id: accountId,
      handle,
      shortcode,
      platform: "instagram",
      caption: p.title || null,
      views: finalViews,
      likes: p.likes ?? 0,
      comments: p.comments ?? 0,
      url: p.url ?? null,
      video_url: p.videoUrl ?? null,
      thumbnail: p.thumbnail ?? null,
      posted_at: p.postedAt ?? null,
      last_scraped_at: now,
    }, { onConflict: "account_id,shortcode" });
    if (isMissingTable(upErr)) { tableMissing = true; break; }
  }

  if (!tableMissing) {
    const { count } = await supabaseAdmin
      .from("own_posts").select("id", { count: "exact", head: true }).eq("account_id", accountId);
    await upsertScrapeState(accountId, handle, "own", {
      last_scraped_at: now,
      deep_scanned_at: firstOrDeep ? now : (state?.deep_scanned_at ?? null),
      reel_count: count ?? 0,
      followers,
    });
    // Recompute each reel's overperformance (shared outlier metric: views ÷ followers,
    // likes fallback) so synthesis can learn from outliers, not just absolute views.
    await recomputeOutlierScores(accountId, followers);
  }

  const snapshot = await getOwnContentSnapshot(accountId, handle);

  // Decide the single clearest status message for the UI.
  let status: OwnStatus = snapshot.status;
  let message = snapshot.message;
  if (tableMissing || snapshot.status === "needs_migration") {
    status = "needs_migration";
    message = "Run supabase/migration_own_content.sql in Supabase — the own_posts table doesn't exist yet.";
  } else if (apifyDown) {
    status = "apify_failed";
    message = "Couldn't reach Instagram via Apify — check your APIFY_API_TOKEN and that you still have credits.";
  } else if (newCount > 0) {
    status = "ok";
    message = `Added ${newCount} new reel${newCount === 1 ? "" : "s"} (${mode} pull).`;
  } else if (snapshot.topPosts.length > 0) {
    status = "ok";
    message = "Up to date — no new reels since the last pull.";
  } else {
    status = "no_data";
    message = `Instagram returned no reels for @${handle.replace("@", "")}. If you just upgraded Apify, try again; otherwise check the handle.`;
  }

  return { ...snapshot, newCount, mode, status, message };
}

/** Recompute outlier_score for every stored reel of this client (cheap, in-memory). */
async function recomputeOutlierScores(accountId: string, followers: number | null): Promise<void> {
  const { data } = await supabaseAdmin
    .from("own_posts")
    .select("id, views, likes")
    .eq("account_id", accountId);
  const reels = (data as { id: string; views: number; likes: number }[] | null) ?? [];
  if (!reels.length) return;
  const scores = computeOutlierScores(reels, followers);
  // Persist sequentially; counts are small (≤100 reels/account).
  for (const r of reels) {
    await supabaseAdmin.from("own_posts")
      .update({ outlier_score: scores.get(r.id) ?? null })
      .eq("id", r.id);
  }
}
