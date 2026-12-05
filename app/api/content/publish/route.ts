import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import { publishPost, uploadPathToZernio, deleteZernioPost, sanitizeYoutubeTags } from "@/lib/content/zernio";
import { getClient } from "@/lib/content/clients";
import { markCardsScheduled } from "@/lib/content/pipeline-card";
import type { Platform } from "@/lib/content/supabase";

export const runtime = "nodejs";

// First non-empty line of a caption, hashtags stripped — used to derive a short
// YouTube Shorts title and pipeline card titles without an extra AI call.
function firstLine(s?: string | null): string {
  return (s ?? "")
    .split("\n").map(x => x.trim()).find(Boolean) ?? "";
}
// A short YT Shorts title that is a COMPLETE sentence/phrase — never a mid-sentence
// fragment with an ellipsis. Prefer the caption's first full sentence; if there's no
// sentence break, use the whole first line when it fits (YouTube caps titles at 100).
function deriveShortTitle(caps: Record<string, string>): string {
  const base = firstLine(caps.youtube) || firstLine(caps.instagram) || firstLine(caps.tiktok) || firstLine(caps.x);
  const clean = base.replace(/#[\p{L}\p{N}_]+/giu, "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  // First complete sentence (ends in . ! ?) that fits within 100 chars — keep it whole.
  const sentence = clean.match(/^(.{1,100}?[.!?])(?:\s|$)/u);
  if (sentence) return sentence[1].trim();
  // No sentence break: if the whole line fits, it's already a complete phrase.
  if (clean.length <= 100) return clean;
  // Very long single clause with no punctuation: cut at a word boundary, no ellipsis.
  return clean.slice(0, 100).replace(/\s+\S*$/, "").trim();
}

export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { post_id, scheduled_at } = await req.json() as { post_id: string; scheduled_at?: string };

  const { data: post } = await supabaseAdmin
    .from("scheduled_posts")
    .select("*")
    .eq("id", post_id)
    .single();

  if (!post) return NextResponse.json({ error: "post not found" }, { status: 404 });

  const client = await getClient(post.account_id);
  if (!client) return NextResponse.json({ error: "client not found" }, { status: 404 });
  if (!client.zernio_social_set_id) {
    return NextResponse.json({ error: "client has no Zernio social set configured" }, { status: 400 });
  }
  if (!post.mp4_url) {
    return NextResponse.json({ error: "post has no mp4_url" }, { status: 400 });
  }

  // ── Idempotency claim ──────────────────────────────────────────────────────
  // Two concurrent publishes (double-click, reschedule while one is in flight —
  // there are multiple UI call sites) used to BOTH read the row, BOTH call Zernio,
  // and the loser's zernio_post_ids overwrote the winner's → a duplicate live post
  // that could never be auto-deleted. Claim the row with a conditional transition
  // BEFORE touching Zernio; exactly one request wins. A row stuck at "publishing"
  // (process died mid-publish) becomes reclaimable after 20 minutes.
  const nowIso = new Date().toISOString();
  const staleCutoff = new Date(Date.now() - 20 * 60 * 1000).toISOString();
  if (post.status === "publishing" && post.publishing_started_at && post.publishing_started_at > staleCutoff) {
    return NextResponse.json({ error: "publish already in flight for this post" }, { status: 409 });
  }
  let claim = supabaseAdmin.from("scheduled_posts")
    .update({ status: "publishing", failure_reason: null, publishing_started_at: nowIso })
    .eq("id", post_id)
    .eq("status", post.status); // only wins if untouched since we read it
  if (post.status === "publishing") {
    // Reclaiming a stale in-flight row: also require it to still look stale, so
    // two simultaneous reclaims can't both win.
    claim = claim.or(`publishing_started_at.is.null,publishing_started_at.lt.${staleCutoff}`);
  }
  const { data: claimed, error: claimErr } = await claim.select("id");
  if (claimErr) {
    return NextResponse.json({ error: `couldn't claim post for publishing: ${claimErr.message} (run supabase/migration_repo_truth.sql?)` }, { status: 500 });
  }
  if (!claimed?.length) {
    return NextResponse.json({ error: "post changed or another publish claimed it — refresh and retry" }, { status: 409 });
  }

  // Reschedule de-dup: if this post was already pushed to Zernio (it has post ids),
  // delete those before re-publishing so a new time doesn't leave a duplicate behind.
  const existingZernioIds = Object.values(post.zernio_post_ids ?? {}).filter(Boolean) as string[];
  if (existingZernioIds.length) {
    await Promise.all([...new Set(existingZernioIds)].map(id => deleteZernioPost(id)));
  }

  try {
    const captionsByPlatform: Partial<Record<Platform, { body: string; hashtags: string[] }>> = {};
    for (const [platform, body] of Object.entries(post.captions ?? {})) {
      // Skip non-platform caption keys: YT metadata (youtube_title/_tags/_thumbnail) and
      // transient progress markers (_phase/_pct) — only real platform captions go to Zernio.
      if (platform.startsWith("_") || platform.startsWith("youtube_")) continue;
      captionsByPlatform[platform as Platform] = { body: body as string, hashtags: [] };
    }

    // Guard against the "rescue a failed card" trap: re-publishing a card whose description
    // generation previously failed has only `youtube_title` stored (no `youtube` body), so it
    // would silently push a description-less video to Zernio. Refuse with a clear message — the
    // user must generate a description via the YouTube tab's publish form (which runs publish-bg).
    if ((post.platforms as Platform[]).includes("youtube") && !captionsByPlatform.youtube?.body?.trim()) {
      await supabaseAdmin.from("scheduled_posts")
        .update({ status: "failed", failure_reason: "No description stored — re-publishing a card that failed generation won't create one. Make a fresh post from the YouTube publish form (top of the tab) so the description is generated." })
        .eq("id", post_id);
      return NextResponse.json({ error: "youtube post has no description — generate one via the publish form" }, { status: 400 });
    }

    const caps = post.captions ?? {};
    // Any local file paths (e.g. exported clips from the Editing tab) → upload to
    // Zernio's storage first so the cloud publisher can fetch them. No Drive.
    const isLocal = (s?: string) => !!s && !/^https?:\/\//i.test(s);
    const mp4Url = isLocal(post.mp4_url) ? await uploadPathToZernio(post.mp4_url) : post.mp4_url;
    const thumb = isLocal(caps.youtube_thumbnail) ? await uploadPathToZernio(caps.youtube_thumbnail) : caps.youtube_thumbnail;

    // YouTube needs a title. Long-form sets caps.youtube_title explicitly; short-form
    // (YT Shorts) doesn't, so derive a short one from the caption's first line.
    const youtubeTitle = (post.platforms as Platform[]).includes("youtube")
      ? (caps.youtube_title || deriveShortTitle(caps) || undefined)
      : (caps.youtube_title ?? undefined);

    // Trim tags to YouTube's 500-char limit BEFORE sending — and persist the trimmed version so
    // the stored copy matches what Zernio holds (an over-limit list = 400 invalidTags on upload).
    const trimmedTags = caps.youtube_tags ? sanitizeYoutubeTags(caps.youtube_tags).join(", ") : "";

    const result = await publishPost({
      postId: post_id,
      mp4Url,
      socialSetId: client.zernio_social_set_id,
      platforms: post.platforms as Platform[],
      captionsByPlatform,
      scheduledAt: scheduled_at ? new Date(scheduled_at) : undefined,
      youtubeTitle,
      youtubeTags: trimmedTags || undefined,
      youtubeThumbnailUrl: thumb ?? undefined,
    });

    const newStatus = result.scheduled ? "scheduled" : "posted";
    const updatedCaps = trimmedTags && trimmedTags !== caps.youtube_tags
      ? { ...caps, youtube_tags: trimmedTags } : undefined;
    const { error: recordErr } = await supabaseAdmin.from("scheduled_posts").update({
      status: newStatus,
      zernio_post_ids: result.zernioPostIds,
      posted_at: result.scheduled ? null : new Date().toISOString(),
      scheduled_at: scheduled_at ? new Date(scheduled_at).toISOString() : null,
      ...(updatedCaps ? { captions: updatedCaps } : {}),
    }).eq("id", post_id);
    if (recordErr) {
      // The post IS live at Zernio — never pretend otherwise. Surface the truth so a
      // blind retry doesn't publish a duplicate (the row has no zernio ids to dedupe on).
      return NextResponse.json({
        error: `published to Zernio but couldn't record it: ${recordErr.message}. Do NOT retry blindly — Zernio post ids: ${JSON.stringify(result.zernioPostIds)}`,
      }, { status: 500 });
    }

    // Sync the pipeline card based on post status. SCHEDULED → flag the card Scheduled IN PLACE
    // (keeps it in its Recorded column with the badge — moving it to stage "scheduled" would hide
    // it, no column renders that stage). POSTED → advance to Published (leaves the board).
    if (post.pipeline_card_id) {
      if (result.scheduled) await markCardsScheduled({ id: post.pipeline_card_id });
      else await supabaseAdmin.from("pipeline_cards").update({ stage: "published" }).eq("id", post.pipeline_card_id);
    } else if (post.script_id) {
      if (result.scheduled) await markCardsScheduled({ scriptId: post.script_id });
      else await supabaseAdmin.from("pipeline_cards").update({ stage: "published" }).eq("script_id", post.script_id);
    } else {
      // Video that skipped the pipeline (bulk clip / direct upload): create its card now. Scheduled
      // → a parked card (source "scheduled", flagged) that's advanced to Published once it posts (a
      // later publish run updates this same card via pipeline_card_id). Published → straight to Published.
      const c = post.captions ?? {};
      const title = (firstLine(Object.values(c).find(Boolean) as string | undefined)?.slice(0, 80))
        || post.mp4_url?.split("/").pop()?.replace(/\.[^.]+$/, "") || (result.scheduled ? "Scheduled post" : "Published post");
      // Long-form = a YouTube-only post (the YouTube tab publishes youtube as the sole platform);
      // anything cross-posted to multiple platforms is a short-form clip. Mirrors youtube/page.tsx.
      const pf = post.platforms as Platform[];
      const cardFormat = pf.length === 1 && pf[0] === "youtube" ? "youtube" : "short-form";
      const { data: card } = await supabaseAdmin.from("pipeline_cards").insert({
        account_id: post.account_id, title, stage: result.scheduled ? "scheduled" : "published", video_path: post.mp4_url ?? null,
        notes: JSON.stringify({ source: result.scheduled ? "scheduled" : "published", format: cardFormat, ...(result.scheduled ? { scheduled: true } : {}) }), position: 0,
      }).select("id").single();
      // Link the card back to the post so the eventual publish run advances THIS card
      // (instead of creating a second one in Published).
      if (card?.id) {
        await supabaseAdmin.from("scheduled_posts").update({ pipeline_card_id: card.id }).eq("id", post_id);
      }
    }

    return NextResponse.json(result);
  } catch (e) {
    await supabaseAdmin.from("scheduled_posts").update({
      status: "failed",
      failure_reason: String(e),
    }).eq("id", post_id);
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
