// ─── Types ────────────────────────────────────────────────────────────────────

export interface PlatformStats {
  platform: "instagram" | "tiktok" | "youtube";
  handle: string;
  followers: number | null;
  posts: number | null;
  avgViews: number | null;
  avgLikes: number | null;
  avgEngagement: number | null;           // percentage
  recentPosts: PostStat[];
  fetchedAt: string;
}

export interface PostStat {
  id: string;
  title: string;
  views: number;
  likes: number;
  comments: number;
  url: string;
  videoUrl?: string | null;   // direct CDN .mp4 (transcribable; not behind Instagram's login wall)
  thumbnail: string | null;
  postedAt: string | null;
  shortcode?: string | null;  // unique IG reel id — dedup key for "scrape once" storage
}

// ─── YouTube ──────────────────────────────────────────────────────────────────

const YT_BASE = "https://www.googleapis.com/youtube/v3";

export async function fetchYouTubeStats(handle: string): Promise<PlatformStats | null> {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) return null;

  try {
    // 1. Get channel info
    const channelRes = await fetch(
      `${YT_BASE}/channels?part=statistics,snippet&forHandle=${encodeURIComponent(handle)}&key=${key}`
    );
    const channelData = await channelRes.json();
    const channel = channelData.items?.[0];
    if (!channel) return null;

    const channelId = channel.id;
    const subscribers = parseInt(channel.statistics?.subscriberCount ?? "0");
    const totalVideos = parseInt(channel.statistics?.videoCount ?? "0");

    // 2. Get recent video IDs
    const searchRes = await fetch(
      `${YT_BASE}/search?part=snippet&channelId=${channelId}&order=date&maxResults=10&type=video&key=${key}`
    );
    const searchData = await searchRes.json();
    const videoIds = (searchData.items ?? []).map((v: { id: { videoId: string } }) => v.id.videoId).join(",");

    if (!videoIds) {
      return {
        platform: "youtube", handle, followers: subscribers, posts: totalVideos,
        avgViews: null, avgLikes: null, avgEngagement: null, recentPosts: [],
        fetchedAt: new Date().toISOString(),
      };
    }

    // 3. Get per-video stats
    const videoRes = await fetch(
      `${YT_BASE}/videos?part=statistics,snippet&id=${videoIds}&key=${key}`
    );
    const videoData = await videoRes.json();
    const videos = videoData.items ?? [];

    const recentPosts: PostStat[] = videos.map((v: {
      id: string;
      snippet: { title: string; thumbnails?: { medium?: { url: string } }; publishedAt: string };
      statistics: { viewCount?: string; likeCount?: string; commentCount?: string };
    }) => ({
      id: v.id,
      title: v.snippet.title,
      views: parseInt(v.statistics?.viewCount ?? "0"),
      likes: parseInt(v.statistics?.likeCount ?? "0"),
      comments: parseInt(v.statistics?.commentCount ?? "0"),
      url: `https://youtube.com/watch?v=${v.id}`,
      thumbnail: v.snippet.thumbnails?.medium?.url ?? null,
      postedAt: v.snippet.publishedAt,
    }));

    const avgViews = recentPosts.length
      ? Math.round(recentPosts.reduce((s, p) => s + p.views, 0) / recentPosts.length)
      : null;
    const avgLikes = recentPosts.length
      ? Math.round(recentPosts.reduce((s, p) => s + p.likes, 0) / recentPosts.length)
      : null;
    const avgEngagement =
      avgViews && avgLikes && avgViews > 0
        ? parseFloat(((avgLikes / avgViews) * 100).toFixed(2))
        : null;

    return {
      platform: "youtube", handle, followers: subscribers, posts: totalVideos,
      avgViews, avgLikes, avgEngagement, recentPosts,
      fetchedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

// ─── Apify ────────────────────────────────────────────────────────────────────

const APIFY_BASE = "https://api.apify.com/v2";

async function runApifyActor(actorId: string, input: Record<string, unknown>, timeoutSecs = 180): Promise<unknown[] | null> {
  const token = process.env.APIFY_API_TOKEN;
  if (!token) return null;

  try {
    // Run actor synchronously (waits up to timeoutSecs for the run to finish)
    const res = await fetch(
      `${APIFY_BASE}/acts/${actorId}/run-sync-get-dataset-items?token=${token}&timeout=${timeoutSecs}&memory=512`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }
    );
    if (!res.ok) return null;
    return await res.json() as unknown[];
  } catch {
    return null;
  }
}

export async function fetchInstagramStats(handle: string): Promise<PlatformStats | null> {
  const items = await runApifyActor("apify~instagram-profile-scraper", {
    usernames: [handle.replace("@", "")],
  });
  if (!items || items.length === 0) return null;

  const profile = items[0] as {
    followersCount?: number;
    postsCount?: number;
    username?: string;
    latestPosts?: Array<{
      id?: string;
      caption?: string;
      videoViewCount?: number;
      likesCount?: number;
      commentsCount?: number;
      url?: string;
      displayUrl?: string;
      timestamp?: string;
    }>;
  };
  const recentPosts: PostStat[] = (profile.latestPosts ?? []).slice(0, 10).map((p, i) => ({
    id: p.id ?? String(i),
    title: (p.caption ?? "").slice(0, 80),
    views: p.videoViewCount ?? 0,
    likes: p.likesCount ?? 0,
    comments: p.commentsCount ?? 0,
    url: p.url ?? `https://instagram.com/${handle}`,
    thumbnail: p.displayUrl ?? null,
    postedAt: p.timestamp ?? null,
  }));

  const avgViews = recentPosts.length
    ? Math.round(recentPosts.reduce((s, p) => s + p.views, 0) / recentPosts.length)
    : null;
  const avgLikes = recentPosts.length
    ? Math.round(recentPosts.reduce((s, p) => s + p.likes, 0) / recentPosts.length)
    : null;
  const followers = profile.followersCount ?? null;
  const avgEngagement =
    followers && avgLikes && followers > 0
      ? parseFloat(((avgLikes / followers) * 100).toFixed(2))
      : null;

  return {
    platform: "instagram",
    handle: profile.username ?? handle,
    followers,
    posts: profile.postsCount ?? null,
    avgViews,
    avgLikes,
    avgEngagement,
    recentPosts,
    fetchedAt: new Date().toISOString(),
  };
}

/**
 * Fetch a creator's REELS specifically (not the feed grid). Essential for
 * competitor analysis — many accounts hide reels behind lifestyle carousels,
 * so the profile scraper returns useless posts. The reel scraper pulls the
 * actual short-form videos with play counts.
 */
/**
 * Pull a creator's reels with REAL Instagram view counts.
 *
 * PRIMARY = `apidojo/instagram-scraper`. It returns `video.playCount` — the actual
 * "plays" number Instagram displays as views — for 100% of reels, reliably and
 * cheaply ($0.50/1k). The previous actors (`instagram-reel-scraper`,
 * `instagram-scraper`) only returned the lower 3-second `videoViewCount`, and only
 * intermittently (~60%), which made view counts wrong and broke outlier ranking.
 *
 * `onlyPostsNewerThan` (ISO/date) maps to apidojo's `until` for incremental pulls.
 * `keep` bounds retained reels. The old general scraper stays as a fallback.
 */
export async function fetchInstagramReels(
  handle: string,
  limit = 24,
  onlyPostsNewerThan?: string | null,
  keep?: number,
): Promise<PlatformStats | null> {
  const clean = handle.replace("@", "");
  const apidojoInput: Record<string, unknown> = {
    startUrls: [`https://www.instagram.com/${clean}/reels/`],
    maxItems: limit,
  };
  if (onlyPostsNewerThan) apidojoInput.until = onlyPostsNewerThan;
  const items = await runApifyActor("apidojo~instagram-scraper", apidojoInput);
  if (items && items.length > 0) return apidojoToStats(clean, items, keep ?? limit);

  // Fallback: general instagram-scraper /reels/ (videoViewCount, intermittent).
  const input: Record<string, unknown> = {
    directUrls: [`https://www.instagram.com/${clean}/reels/`], resultsType: "posts", resultsLimit: limit,
  };
  if (onlyPostsNewerThan) input.onlyPostsNewerThan = onlyPostsNewerThan;
  const gen = await runApifyActor("apify~instagram-scraper", input);
  if (gen && gen.length > 0) return reelsToStats(clean, gen, keep ?? limit);
  return null;
}

/** Map apidojo/instagram-scraper output → PostStat[]. views = video.playCount (real plays). */
function apidojoToStats(handle: string, items: unknown[], keep = 24): PlatformStats {
  const rows = items as Array<{
    code?: string; url?: string; caption?: string;
    likeCount?: number; commentCount?: number; createdAt?: string;
    isVideo?: boolean; type?: string;
    video?: { url?: string; playCount?: number };
    image?: string | { url?: string } | Array<{ url?: string }>;
  }>;
  const reels = rows.filter(r => r.isVideo || r.video || r.type === "video" || r.type === "clips");
  const source = reels.length ? reels : rows;

  const recentPosts: PostStat[] = source.slice(0, keep).map((p, i) => {
    const shortcode = p.code ?? shortcodeFromUrl(p.url) ?? null;
    const thumbnail = typeof p.image === "string" ? p.image
      : Array.isArray(p.image) ? (p.image[0]?.url ?? null)
      : (p.image?.url ?? null);
    return {
      id: shortcode ?? String(i),
      title: (p.caption ?? "").slice(0, 100),
      views: p.video?.playCount ?? 0,
      likes: p.likeCount ?? 0,
      comments: p.commentCount ?? 0,
      url: p.url ?? (shortcode ? `https://instagram.com/reel/${shortcode}` : `https://instagram.com/${handle}`),
      videoUrl: p.video?.url ?? null,
      thumbnail,
      postedAt: p.createdAt ?? null,
      shortcode,
    };
  });

  const avgViews = recentPosts.length ? Math.round(recentPosts.reduce((s, p) => s + p.views, 0) / recentPosts.length) : null;
  const avgLikes = recentPosts.length ? Math.round(recentPosts.reduce((s, p) => s + p.likes, 0) / recentPosts.length) : null;
  return {
    platform: "instagram", handle,
    followers: null, posts: recentPosts.length,
    avgViews, avgLikes, avgEngagement: null,
    recentPosts, fetchedAt: new Date().toISOString(),
  };
}

function reelsToStats(handle: string, items: unknown[], keep = 24): PlatformStats {
  const reels = items as Array<{
    id?: string; shortCode?: string; caption?: string;
    videoPlayCount?: number; videoViewCount?: number; playCount?: number; viewCount?: number;
    likesCount?: number; commentsCount?: number;
    url?: string; videoUrl?: string; displayUrl?: string; timestamp?: string;
    type?: string; productType?: string;
  }>;

  // Keep only actual videos/reels
  const onlyReels = reels.filter(r =>
    r.videoUrl || r.type === "Video" || r.productType === "clips" ||
    r.videoPlayCount != null || r.playCount != null
  );
  const source = onlyReels.length ? onlyReels : reels;

  const recentPosts: PostStat[] = source.slice(0, keep).map((p, i) => {
    const views = p.videoPlayCount ?? p.playCount ?? p.videoViewCount ?? p.viewCount ?? 0;
    const shortcode = p.shortCode ?? shortcodeFromUrl(p.url) ?? null;
    return {
      id: p.id ?? p.shortCode ?? String(i),
      title: (p.caption ?? "").slice(0, 100),
      views,
      likes: p.likesCount ?? 0,
      comments: p.commentsCount ?? 0,
      url: p.url ?? (shortcode ? `https://instagram.com/reel/${shortcode}` : `https://instagram.com/${handle}`),
      videoUrl: p.videoUrl ?? null,
      thumbnail: p.displayUrl ?? null,
      postedAt: p.timestamp ?? null,
      shortcode,
    };
  });

  const avgViews = recentPosts.length ? Math.round(recentPosts.reduce((s, p) => s + p.views, 0) / recentPosts.length) : null;
  const avgLikes = recentPosts.length ? Math.round(recentPosts.reduce((s, p) => s + p.likes, 0) / recentPosts.length) : null;

  return {
    platform: "instagram", handle,
    followers: null, posts: recentPosts.length,
    avgViews, avgLikes, avgEngagement: null,
    recentPosts, fetchedAt: new Date().toISOString(),
  };
}

export async function fetchTikTokStats(handle: string): Promise<PlatformStats | null> {
  const items = await runApifyActor("clockworks~tiktok-profile-scraper", {
    profiles: [handle.replace("@", "")],
    resultsPerPage: 10,
  });
  if (!items || items.length === 0) return null;

  // The clockworks scraper returns a FLAT list of video items, each carrying the profile
  // under `authorMeta` — NOT a single profile object with a nested `videos` array.
  type TtVideo = {
    id?: string;
    text?: string;
    playCount?: number;
    diggCount?: number;
    commentCount?: number;
    webVideoUrl?: string;
    createTime?: number;
    videoMeta?: { coverUrl?: string };
    authorMeta?: { fans?: number; video?: number; name?: string };
  };
  const videos = items as TtVideo[];
  const author = videos[0]?.authorMeta;

  const recentPosts: PostStat[] = videos.slice(0, 10).map((v, i) => ({
    id: v.id ?? String(i),
    title: (v.text ?? "").slice(0, 80),
    views: v.playCount ?? 0,
    likes: v.diggCount ?? 0,
    comments: v.commentCount ?? 0,
    url: v.webVideoUrl ?? `https://tiktok.com/@${handle}`,
    thumbnail: v.videoMeta?.coverUrl ?? null,
    postedAt: v.createTime ? new Date(v.createTime * 1000).toISOString() : null,
  }));

  const followers = author?.fans ?? null;
  const avgViews = recentPosts.length
    ? Math.round(recentPosts.reduce((s, p) => s + p.views, 0) / recentPosts.length)
    : null;
  const avgLikes = recentPosts.length
    ? Math.round(recentPosts.reduce((s, p) => s + p.likes, 0) / recentPosts.length)
    : null;
  const avgEngagement =
    followers && avgLikes && followers > 0
      ? parseFloat(((avgLikes / followers) * 100).toFixed(2))
      : null;

  return {
    platform: "tiktok",
    handle: author?.name ?? handle,
    followers,
    posts: author?.video ?? null,
    avgViews,
    avgLikes,
    avgEngagement,
    recentPosts,
    fetchedAt: new Date().toISOString(),
  };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Extract the IG shortcode from a reel/post URL (the dedup key for "scrape once").
 * Handles /reel/<code>/, /reels/<code>/, /p/<code>/, and /tv/<code>/ forms.
 * Returns null if no recognizable shortcode is present.
 */
export function shortcodeFromUrl(url?: string | null): string | null {
  if (!url) return null;
  const m = url.match(/instagram\.com\/(?:reels?|p|tv)\/([A-Za-z0-9_-]+)/);
  return m ? m[1] : null;
}

export function formatNumber(n: number | null): string {
  if (n === null) return "—";
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "K";
  return String(n);
}

export function sparklinePoints(values: number[], w = 80, h = 28): string {
  if (values.length < 2) return "";
  const max = Math.max(...values);
  const min = Math.min(...values);
  const range = max - min || 1;
  return values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * w;
      const y = h - ((v - min) / range) * h;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}
