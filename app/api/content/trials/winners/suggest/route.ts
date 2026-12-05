import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";

export const runtime = "nodejs";

// Hybrid "suggest" — surface candidates from posted Instagram history for Adam to confirm into
// the pool. We don't yet have reliable per-post follower-gain metrics, so the best available
// signal is "already posted to Instagram, has a video". Adam confirms which are true winners.
export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const accountId = new URL(req.url).searchParams.get("account_id");
  if (!accountId) return NextResponse.json({ error: "account_id required" }, { status: 400 });

  const { data: posts } = await supabaseAdmin
    .from("scheduled_posts")
    .select("id, mp4_url, captions, platforms, posted_at, is_trial")
    .eq("account_id", accountId)
    .eq("status", "posted")
    .order("posted_at", { ascending: false })
    .limit(50);

  // Exclude posts already used as a winner source, trial posts themselves, and non-IG / no-video.
  const { data: winners } = await supabaseAdmin
    .from("trial_winners").select("source_scheduled_post_id, source_mp4_url").eq("account_id", accountId);
  const usedPostIds = new Set((winners ?? []).map((w) => w.source_scheduled_post_id).filter(Boolean));
  const usedUrls = new Set((winners ?? []).map((w) => w.source_mp4_url).filter(Boolean));

  const firstLine = (s?: string | null) =>
    (s ?? "").split("\n").map((x) => x.trim()).find(Boolean)?.replace(/#[\p{L}\p{N}_]+/giu, "").trim() ?? "";

  const suggestions = ((posts ?? []) as Array<{
    id: string; mp4_url: string | null; captions: Record<string, string> | null;
    platforms: string[]; is_trial?: boolean;
  }>)
    .filter((p) => p.mp4_url && !p.is_trial && (p.platforms ?? []).includes("instagram"))
    .filter((p) => !usedPostIds.has(p.id) && !usedUrls.has(p.mp4_url!))
    .map((p) => ({
      source_scheduled_post_id: p.id,
      source_mp4_url: p.mp4_url!,
      caption: p.captions?.instagram ?? "",
      label: firstLine(p.captions?.instagram).slice(0, 80) || "Instagram reel",
    }));

  return NextResponse.json({ suggestions });
}
