import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import { getClient } from "@/lib/content/clients";
import { generateConcepts } from "@/lib/content/concepts";
import type { VideoAnalysis } from "@/lib/content/research-analysis";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Generate 3 ready-to-make concepts.
 *  - { postId }            → reel mode: model on the reel's analysis, persist onto the post.
 *  - { accountId, topic }   → topic mode (no-link): build from the topic, return ephemeral.
 */
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = await req.json() as { postId?: string; accountId?: string; topic?: string };

  // ── Reel mode ──────────────────────────────────────────────────────────────
  if (body.postId) {
    const { data: post } = await supabaseAdmin
      .from("competitor_posts").select("*").eq("id", body.postId).single();
    if (!post) return NextResponse.json({ error: "post not found" }, { status: 404 });

    const p = post as {
      id: string; account_id: string;
      analysis: VideoAnalysis | null; transcript: string | null;
    };
    if (!p.analysis) return NextResponse.json({ error: "Analyze this reel first, then generate concepts." }, { status: 400 });

    const client = await getClient(p.account_id);
    if (!client) return NextResponse.json({ error: "client not found" }, { status: 404 });

    const concepts = await generateConcepts({
      accountId: p.account_id, clientName: client.name,
      analysis: p.analysis, transcript: p.transcript,
    });
    if (!concepts.length) return NextResponse.json({ error: "Couldn't generate concepts — try again." }, { status: 502 });

    const { error } = await supabaseAdmin.from("competitor_posts")
      .update({ concepts }).eq("id", body.postId);
    if (error) return NextResponse.json({ error: `save failed (run migration_concepts.sql): ${error.message}` }, { status: 500 });

    return NextResponse.json({ ok: true, concepts });
  }

  // ── Topic mode ─────────────────────────────────────────────────────────────
  if (body.accountId && body.topic?.trim()) {
    const client = await getClient(body.accountId);
    if (!client) return NextResponse.json({ error: "client not found" }, { status: 404 });

    const concepts = await generateConcepts({
      accountId: body.accountId, clientName: client.name, topic: body.topic.trim(),
    });
    if (!concepts.length) return NextResponse.json({ error: "Couldn't generate concepts — try again." }, { status: 502 });

    return NextResponse.json({ ok: true, concepts });
  }

  return NextResponse.json({ error: "provide either postId, or accountId + topic" }, { status: 400 });
}
