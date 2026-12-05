/**
 * Normalize a video filename to its canonical stem so a raw talking-head clip
 * and its exported version match regardless of separator or extension.
 *
 *   "2026-01-27_01.mov"  → "2026-01-27-01"
 *   "2026-01-27-01.mp4"  → "2026-01-27-01"
 *   "/path/to/2026-01-27_01.MOV" → "2026-01-27-01"
 */
export function normalizeStem(pathOrName: string): string {
  const base = pathOrName.split("/").pop() ?? pathOrName;
  return base
    .replace(/\.[^.]+$/, "")   // strip extension
    .replace(/_/g, "-")         // unify separators
    .toLowerCase()
    .trim();
}

/** Find the pipeline card whose stored video_path matches an exported video filename. */
export function matchCardByVideo<T extends { video_path: string | null }>(
  cards: T[],
  exportedVideoPath: string
): T | null {
  const target = normalizeStem(exportedVideoPath);
  return cards.find(c => c.video_path && normalizeStem(c.video_path) === target) ?? null;
}
