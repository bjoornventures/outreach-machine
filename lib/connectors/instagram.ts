import type { Account, DataSource } from "@/lib/tracking-types";
import type { Connector, MetricPoint } from "./types";
import { today } from "./types";

const APIFY_BASE = "https://api.apify.com/v2";

interface IgProfile {
  followersCount?: number;
  postsCount?: number;
  latestPosts?: Array<{
    videoViewCount?: number;
    likesCount?: number;
    commentsCount?: number;
    timestamp?: string;
  }>;
}

async function fetchProfile(handle: string): Promise<IgProfile | null> {
  const token = process.env.APIFY_API_KEY || process.env.APIFY_API_TOKEN;
  if (!token) throw new Error("APIFY_API_KEY not set");
  const res = await fetch(
    `${APIFY_BASE}/acts/apify~instagram-profile-scraper/run-sync-get-dataset-items?token=${token}&timeout=180&memory=512`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ usernames: [handle.replace("@", "")] }),
    }
  );
  if (!res.ok) throw new Error(`Apify ${res.status}`);
  const items = (await res.json()) as IgProfile[];
  return items?.[0] ?? null;
}

/**
 * Instagram reach metrics via Apify profile scrape (same actor bjoorn-dashboard
 * uses). One profile scrape per sync — cheap. Daily upsert builds the series.
 */
export const instagramConnector: Connector = {
  type: "instagram",
  label: "Instagram",
  metrics: ["followers", "avg_views_recent", "avg_engagement_pct"],
  configFields: [{ key: "handle", label: "Handle", placeholder: "without @" }],

  async sync(source: DataSource, account: Account): Promise<MetricPoint[]> {
    const handle = source.config.handle || account.instagram_handle;
    if (!handle) throw new Error("no Instagram handle configured");

    const profile = await fetchProfile(handle);
    if (!profile) throw new Error("profile not found");

    const points: MetricPoint[] = [];
    const d = today();

    if (typeof profile.followersCount === "number") {
      points.push({ metric: "followers", value: profile.followersCount, capturedOn: d });
    }

    const posts = (profile.latestPosts ?? []).filter((p) => p);
    if (posts.length) {
      const views = posts.map((p) => p.videoViewCount ?? 0).filter((v) => v > 0);
      if (views.length) {
        points.push({
          metric: "avg_views_recent",
          value: Math.round(views.reduce((s, v) => s + v, 0) / views.length),
          capturedOn: d,
          meta: { sample: views.length },
        });
      }
      const avgLikes = posts.reduce((s, p) => s + (p.likesCount ?? 0), 0) / posts.length;
      if (profile.followersCount && profile.followersCount > 0) {
        points.push({
          metric: "avg_engagement_pct",
          value: parseFloat(((avgLikes / profile.followersCount) * 100).toFixed(2)),
          capturedOn: d,
        });
      }
    }
    return points;
  },
};
