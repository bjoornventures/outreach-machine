// Pure, no I/O. Single source of truth for category classification + suggestion.
// `kind` is internal plumbing: it lets auto-tagging survive category renames/recolours,
// and is never shown in the UI.

export type CategoryKind = "journey" | "bali" | "snippet";

export interface PostCategory {
  id: string;
  account_id: string;
  name: string;
  color: string;
  position: number;
  kind: string | null;
}

// Bali talking-head clips are dated from this day onward; earlier dated files are journey.
// The cutoff day itself counts as Bali.
export const BALI_CUTOFF = "2026-06-17";

const SNIPPET_RE = /snippet[-_]?\d+/i;
const DATE_RE = /(20\d\d)[-_.](\d\d)[-_.](\d\d)/;

// Classify a video filename into a stable kind, or null if it matches no rule (e.g. B-roll).
export function classifyFilename(filename: string | null | undefined): CategoryKind | null {
  if (!filename) return null;
  if (SNIPPET_RE.test(filename)) return "snippet";
  const m = filename.match(DATE_RE);
  if (m) {
    const iso = `${m[1]}-${m[2]}-${m[3]}`; // normalise separators to YYYY-MM-DD
    return iso >= BALI_CUTOFF ? "bali" : "journey";
  }
  return null;
}

// Suggest the category id for a filename within a client's category list. Maps
// filename -> kind -> the category carrying that kind. Returns null when the filename
// matches no rule, or the client has no category with the matching kind.
export function suggestCategoryId(
  filename: string | null | undefined,
  categories: PostCategory[]
): string | null {
  const kind = classifyFilename(filename);
  if (!kind) return null;
  return categories.find((c) => c.kind === kind)?.id ?? null;
}
