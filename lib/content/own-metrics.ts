import { outlierScoreOf } from "@/lib/content/outlier";

export interface ReelMetric {
  id: string;
  views: number;
  likes: number;
  posted_at: string | null;
  outlier_score?: number | null; // present when already computed/stored
}

function isRecent(posted_at: string | null, now: Date, recentDays: number): boolean {
  if (!posted_at) return false;
  const t = Date.parse(posted_at);
  if (Number.isNaN(t)) return false;
  return now.getTime() - t <= recentDays * 86400000;
}

/**
 * Outlier score per reel, using the shared definition (views ÷ followers, with a
 * likes fallback for view-less reels). Same metric as competitor reels.
 */
export function computeOutlierScores(
  reels: Array<{ id: string; views: number; likes: number }>,
  followers: number | null,
): Map<string, number | null> {
  const out = new Map<string, number | null>();
  for (const r of reels) out.set(r.id, outlierScoreOf(r.views, r.likes, followers));
  return out;
}

/**
 * The reels to feed synthesis: recent overperformers first (by stored outlier_score),
 * plus all-time top by views to retain evergreen winners. Deduped by id, capped.
 * Consumes the outlier_score already persisted on each reel (no recompute here).
 */
export function selectSynthesisSet<T extends ReelMetric>(
  reels: T[],
  now: Date,
  recentDays = 90,
  recentN = 12,
  allTimeN = 8,
  cap = 20,
): Array<T & { outlier: number; recent: boolean }> {
  const enriched = reels.map(r => ({
    ...r,
    outlier: r.outlier_score ?? 0,
    recent: isRecent(r.posted_at, now, recentDays),
  }));

  const recentOutliers = enriched
    .filter(r => r.recent)
    .sort((a, b) => b.outlier - a.outlier)
    .slice(0, recentN);

  const allTimeTop = enriched
    .slice()
    .sort((a, b) => b.views - a.views)
    .slice(0, allTimeN);

  const merged: Array<T & { outlier: number; recent: boolean }> = [];
  const seen = new Set<string>();
  for (const r of [...recentOutliers, ...allTimeTop]) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    merged.push(r);
    if (merged.length >= cap) break;
  }
  return merged;
}
