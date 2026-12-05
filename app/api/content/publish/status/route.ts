import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import { getPostStatus } from "@/lib/content/zernio";
import type { Platform } from "@/lib/content/supabase";

export const runtime = "nodejs";

/**
 * Polls Zernio for the live status + permalink of a published/scheduled post,
 * per platform, and updates scheduled_posts. Returns the fresh permalinks so the
 * UI can show "View live ↗" links to verify the post landed correctly.
 */
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { post_id } = await req.json() as { post_id: string };

  const { data: post } = await supabaseAdmin
    .from("scheduled_posts").select("*").eq("id", post_id).single();
  if (!post) return NextResponse.json({ error: "post not found" }, { status: 404 });

  const ids = (post.zernio_post_ids ?? {}) as Partial<Record<Platform, string>>;
  if (Object.keys(ids).length === 0) {
    return NextResponse.json({ permalinks: {}, status: post.status, note: "not yet published via Zernio" });
  }

  const permalinks: Partial<Record<Platform, string>> = { ...(post.permalinks ?? {}) };
  let anyPublished = false, allPublished = true, anyFailed = false, failureReason = "";

  for (const [platform, zid] of Object.entries(ids)) {
    if (!zid) continue;
    const { status, permalink, error } = await getPostStatus(zid);
    if (permalink) permalinks[platform as Platform] = permalink;
    // NOTE: "published" not "publish" — Zernio's IN-PROGRESS status is "publishing", which must
    // NOT be treated as live (it was prematurely flipping the card to "Posted").
    const published = status ? /published|posted|\blive\b|complete|done|success/i.test(status) : false;
    const failed = status ? /fail|error|reject|declin/i.test(status) : false;
    if (published) anyPublished = true; else allPublished = false;
    if (failed) { anyFailed = true; if (error && !failureReason) failureReason = `${platform}: ${error}`; }
  }

  // Reconcile the dashboard with Zernio's reality:
  //  - all live  → posted
  //  - any errored → failed (with the reason, so the card stops showing a stale "Scheduled")
  //  - otherwise  → unchanged (still pending at Zernio)
  const hasIds = Object.keys(ids).length > 0;
  let newStatus = post.status;
  if (allPublished && hasIds) newStatus = "posted";
  else if (anyFailed) newStatus = "failed";

  await supabaseAdmin.from("scheduled_posts").update({
    permalinks,
    status: newStatus,
    failure_reason: newStatus === "failed" ? (failureReason || "Publishing failed at Zernio — open the post in Zernio for details") : post.failure_reason,
    posted_at: newStatus === "posted" && !post.posted_at ? new Date().toISOString() : post.posted_at,
  }).eq("id", post_id);

  // Keep the pipeline card in sync if it's now live
  if (newStatus === "posted" && post.status !== "posted") {
    if (post.pipeline_card_id) await supabaseAdmin.from("pipeline_cards").update({ stage: "published" }).eq("id", post.pipeline_card_id);
    else if (post.script_id) await supabaseAdmin.from("pipeline_cards").update({ stage: "published" }).eq("script_id", post.script_id);
  }

  return NextResponse.json({ permalinks, status: newStatus, anyPublished, anyFailed });
}
