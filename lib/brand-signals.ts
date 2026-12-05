// The numbers that make the brand pitch checkable.
//
// The one email that produced Adam's only real call (Erik / Clientco) worked because it quoted the
// prospect's OWN data back at them: 28% video → 1.06% engagement on one account, 3% video → 0.18%
// on another, same company. That is the whole angle, and it needs three numbers per brand:
// followers, engagement %, and what share of their posts is video.
//
// Cost discipline (credit budget is under $100/mo): handle discovery is a plain HTTPS fetch of the
// brand's own homepage — $0. Only the metrics scrape costs anything, and it batches every handle in
// one actor run rather than one run per brand.

import { readFileSync } from "fs";
import { HOME } from "@/lib/runtime";

const APIFY_BASE = "https://api.apify.com/v2";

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
  throw new Error("APIFY_API_KEY not set (env or the workspace .env.api)");
}

export interface BrandSignals {
  followers: number | null;
  avg_views: number | null;
  engagement_pct: number | null;
  /** Share of the sampled recent posts that are video. The core of the pitch. */
  video_share_pct: number | null;
  posts_sampled: number;
  scraped_at: string;
}

// Instagram paths that are never a brand's own handle.
const IG_RESERVED = new Set([
  "p", "reel", "reels", "explore", "stories", "tv", "accounts", "about", "developer",
  "legal", "privacy", "directory", "web", "sharer", "graphql", "challenge", "direct",
]);

/**
 * Pull a handle out of an instagram.com URL. Google Maps hands these over for free
 * (`instagrams: ["https://www.instagram.com/lhcosmetics"]`), so a Maps-sourced brand never needs
 * the site fetch below. Returns null for reserved paths rather than inventing a handle.
 */
export function instagramHandleFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = String(url).match(/instagram\.com\/([A-Za-z0-9._]{2,30})/i);
  if (!m) return null;
  const h = m[1].toLowerCase().replace(/\.$/, "");
  if (IG_RESERVED.has(h) || /^\d+$/.test(h)) return null;
  return h;
}

/**
 * Find a brand's Instagram handle from its own website — $0, and nearly every DTC brand links it
 * in the footer. Returns the handle without the @, or null.
 *
 * Deliberately conservative: a wrong handle produces a confidently wrong email (the Melker Yates
 * banner lesson), so anything reserved, numeric-only, or absurdly long is rejected rather than
 * guessed at.
 */
export async function findInstagramHandle(website: string | null): Promise<string | null> {
  if (!website) return null;
  const url = /^https?:\/\//i.test(website) ? website : `https://${website}`;
  let html = "";
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 12_000);
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: "follow",
      headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126 Safari/537.36" },
    });
    clearTimeout(t);
    if (!res.ok) return null;
    html = await res.text();
  } catch {
    return null;
  }

  // Count every instagram.com/<handle> on the page and take the most-linked one. Brands link their
  // own account in header + footer + social row; a one-off link to someone else won't outvote that.
  const counts = new Map<string, number>();
  const re = /instagram\.com\/([A-Za-z0-9._]{2,30})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const h = m[1].toLowerCase().replace(/\.$/, "");
    if (IG_RESERVED.has(h)) continue;
    if (/^\d+$/.test(h)) continue;
    counts.set(h, (counts.get(h) ?? 0) + 1);
  }
  if (!counts.size) return null;
  let best: string | null = null;
  let bestN = 0;
  for (const [h, n] of counts) if (n > bestN) { best = h; bestN = n; }
  return best;
}

interface IgPost {
  type?: string;
  productType?: string;
  videoViewCount?: number;
  videoPlayCount?: number;
  likesCount?: number;
  commentsCount?: number;
}
interface IgProfile {
  username?: string;
  followersCount?: number;
  postsCount?: number;
  latestPosts?: IgPost[];
}

function isVideo(p: IgPost): boolean {
  const t = `${p.type ?? ""} ${p.productType ?? ""}`.toLowerCase();
  if (t.includes("video") || t.includes("clip") || t.includes("reel") || t.includes("igtv")) return true;
  return typeof p.videoViewCount === "number" || typeof p.videoPlayCount === "number";
}

function computeSignals(profile: IgProfile): BrandSignals {
  const posts = (profile.latestPosts ?? []).filter(Boolean);
  const followers = typeof profile.followersCount === "number" ? profile.followersCount : null;

  let avg_views: number | null = null;
  let engagement_pct: number | null = null;
  let video_share_pct: number | null = null;

  if (posts.length) {
    const views = posts
      .map((p) => p.videoViewCount ?? p.videoPlayCount ?? 0)
      .filter((v) => v > 0);
    if (views.length) avg_views = Math.round(views.reduce((s, v) => s + v, 0) / views.length);

    // Likes + comments over followers — the number their own agency reports to them, so it must
    // match what they already believe about their account.
    if (followers && followers > 0) {
      const interactions = posts.reduce((s, p) => s + (p.likesCount ?? 0) + (p.commentsCount ?? 0), 0) / posts.length;
      engagement_pct = parseFloat(((interactions / followers) * 100).toFixed(2));
    }
    video_share_pct = Math.round((posts.filter(isVideo).length / posts.length) * 100);
  }

  return {
    followers,
    avg_views,
    engagement_pct,
    video_share_pct,
    posts_sampled: posts.length,
    scraped_at: new Date().toISOString(),
  };
}

/**
 * Scrape signals for many handles in ONE actor run. Returns a handle → signals map; handles the
 * actor couldn't resolve are simply absent (a private or renamed account must not fail the batch).
 */
export async function fetchBrandSignals(handles: string[]): Promise<Map<string, BrandSignals>> {
  const out = new Map<string, BrandSignals>();
  const clean = [...new Set(handles.map((h) => h.replace("@", "").trim().toLowerCase()).filter(Boolean))];
  if (!clean.length) return out;

  const res = await fetch(
    `${APIFY_BASE}/acts/apify~instagram-profile-scraper/run-sync-get-dataset-items?token=${apifyToken()}&timeout=300&memory=1024`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ usernames: clean }),
    }
  );
  if (!res.ok) throw new Error(`Apify instagram-profile-scraper HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const items = (await res.json()) as IgProfile[];

  for (const p of items) {
    const key = (p.username ?? "").toLowerCase();
    if (!key) continue;
    out.set(key, computeSignals(p));
  }
  return out;
}

/**
 * The pitch line, built from signals — the Clientco argument in one sentence. Returns null when the
 * data is too thin to say anything true, because a confidently wrong number is worse than silence.
 */
export function signalSentence(s: BrandSignals | null, lang: "sv" | "en"): string | null {
  if (!s || s.followers === null || s.engagement_pct === null || s.video_share_pct === null) return null;
  if (s.posts_sampled < 6) return null;
  const f = s.followers.toLocaleString(lang === "sv" ? "sv-SE" : "en-US");
  const e = lang === "sv" ? String(s.engagement_pct).replace(".", ",") : String(s.engagement_pct);
  return lang === "sv"
    ? `${f} följare, ${e} % engagemang, ${s.video_share_pct} % av inläggen är rörligt.`
    : `${f} followers, ${e}% engagement, ${s.video_share_pct}% of posts are video.`;
}
