// Single source of truth for "outlier score" across own reels + competitor reels.
//
// Instagram returns view counts only intermittently (~60% of reels per scrape); likes
// are always present. When views are missing we estimate them from likes (creators
// average roughly this many views per like) so an unmeasured reel still ranks sensibly
// instead of collapsing to a 0 outlier and polluting the ranking.
export const LIKES_TO_VIEWS = 8;

/** Overperformance vs audience: effectiveViews ÷ followers. Null when followers unknown. */
export function outlierScoreOf(views: number, likes: number, followers: number | null): number | null {
  if (!followers || followers <= 0) return null;
  const effectiveViews = views > 0 ? views : (likes || 0) * LIKES_TO_VIEWS;
  return +(effectiveViews / followers).toFixed(2);
}
