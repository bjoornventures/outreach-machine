import { supabaseAdmin } from "@/lib/content/supabase";
import { suggestCategoryId, type PostCategory } from "@/lib/content/post-categories";

// Resolve the category_id for a scheduled post at insert time. An explicit choice always
// wins; otherwise auto-assign from the video filename (snippet-NN → Snippets, dated files →
// journey/Bali by the 2026-06-17 cutoff). Returns null when nothing matches. Call this at
// EVERY place that creates a scheduled_posts row so the calendar stays colour-coded no matter
// which flow queued the post (manual modal, snippet/repurpose export, etc.).
export async function resolveCategoryId(
  accountId: string,
  mp4Url: string | null | undefined,
  explicit?: string | null
): Promise<string | null> {
  if (explicit) return explicit;
  if (!mp4Url) return null;
  const { data } = await supabaseAdmin
    .from("post_categories").select("*").eq("account_id", accountId);
  const filename = mp4Url.split("/").pop()?.split("?")[0] ?? "";
  return suggestCategoryId(filename, (data ?? []) as PostCategory[]);
}
