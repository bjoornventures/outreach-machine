import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import { getClient } from "@/lib/content/clients";
import { transcribeFile, generateClipCaptions, type Platform, type CaptionLen } from "@/lib/content/caption-gen";

export const runtime = "nodejs";
export const maxDuration = 300;

// Regenerate captions for an already-queued post — the recovery path when a batch prepare
// failed to caption a clip (rate limit / transient error). Transcribes the post's video,
// runs the caption agent (with retry), and merges the new platform captions onto the post,
// preserving any non-platform keys (youtube_title/_tags/_thumbnail, progress markers).
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { post_id, captionLength = "medium" } = await req.json() as { post_id: string; captionLength?: CaptionLen };

  const { data: post } = await supabaseAdmin.from("scheduled_posts").select("*").eq("id", post_id).single();
  if (!post) return NextResponse.json({ error: "post not found" }, { status: 404 });
  if (!post.mp4_url) return NextResponse.json({ error: "post has no video" }, { status: 400 });

  const { transcript, language } = await transcribeFile(post.mp4_url);
  if (!transcript) return NextResponse.json({ error: "transcription failed for this video" }, { status: 422 });

  const platforms = (post.platforms ?? ["instagram", "tiktok", "youtube"]) as Platform[];
  const client = await getClient(post.account_id);
  const { captions, error } = await generateClipCaptions(transcript, captionLength, client?.name ?? "", platforms, language);
  if (error) return NextResponse.json({ error: `caption generation failed: ${error}` }, { status: 502 });

  // Merge: keep non-platform keys, overwrite platform captions with the fresh ones.
  const merged: Record<string, string> = { ...(post.captions ?? {}) };
  for (const [k, v] of Object.entries(captions)) merged[k] = v;

  const { data } = await supabaseAdmin.from("scheduled_posts")
    .update({ captions: merged }).eq("id", post_id).select().single();

  return NextResponse.json({ captions: merged, post: data });
}
