import { route, ok, fail } from "@/lib/api";
import { db } from "@/lib/db";
import { pageUrl } from "@/lib/value-page";

export const runtime = "nodejs";

/**
 * GET /api/value-page/list — every page ever built, newest first.
 *
 * The builder used to live ONLY on a WhatsApp card, which meant a page could exist with no way to
 * reach it: Hugo Finch had a page and no phone number, so nothing in the dashboard could open
 * it to paste the Loom link in. Recording the video is the step that happens last and separately,
 * so it needs a door that does not depend on where the person is in the funnel.
 */
export const GET = route(async () => {
  const { data, error } = await db
    .from("value_pages")
    .select("slug, for_name, company, lang, loom_id, contact_id, variant, blocks, blocks_title, updated_at, created_at")
    .order("updated_at", { ascending: false })
    .limit(200);
  if (error) return fail(error.message, 500);

  const rows = (data ?? []) as {
    slug: string; for_name: string; company: string; lang: string;
    loom_id: string; contact_id: string | null; updated_at: string;
    variant?: string; blocks?: unknown[];
  }[];

  return ok({
    // `blocks` is dropped rather than forwarded. The list only needs to know whether a page HAS a
    // built asset, and a screen of twenty pages would otherwise ship every write-up and every
    // image URL on all of them to render six badges.
    pages: rows.map(({ blocks, ...r }) => ({
      ...r,
      url: pageUrl(r.slug),
      // The one thing that decides whether this page is finished or not.
      has_loom: !!r.loom_id,
      variant: r.variant === "high_value" ? "high_value" : "standard",
      block_count: Array.isArray(blocks) ? blocks.length : 0,
    })),
  });
});
