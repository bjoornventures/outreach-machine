import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import { transcribeFull, analyzeVideo, firstSentence } from "@/lib/content/research-analysis";
import { getClient } from "@/lib/content/clients";
import { generateConcepts } from "@/lib/content/concepts";
import { durableSSE } from "@/lib/content/jobs/durable-sse";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * On-demand deep analysis of a single competitor reel, run as a DURABLE job — transcribe
 * the video, deconstruct it (hook/retention/reward/structure), then generate 3 ready-to-make
 * concepts, persisting everything to the post. Because it's durable, the work keeps running
 * server-side even if the modal is closed or the page navigated away — Adam can start it and
 * come back once it's done (the research page rehydrates + refreshes on completion).
 */
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { postId, account_id } = await req.json() as { postId: string; account_id?: string };
  if (!postId) return NextResponse.json({ error: "postId required" }, { status: 400 });

  return durableSSE({
    skill: "analyze-post",
    accountId: account_id ?? null,
    args: { postId, account_id },
    label: "Analyze reel",
    work: async (emit) => {
      emit.phase("Loading reel…");
      const { data: post } = await supabaseAdmin
        .from("competitor_posts").select("*").eq("id", postId).single();
      if (!post) throw new Error("post not found");

      const p = post as { id: string; account_id: string; url: string | null; video_url?: string | null; caption: string | null };
      const target = p.video_url || p.url;
      if (!target) throw new Error("no video to transcribe");

      emit.phase("Transcribing video…"); emit.pct(15);
      const transcript = await transcribeFull(target);
      if (!transcript) throw new Error("Couldn't transcribe — Instagram may have blocked the download. Open the reel directly.");

      emit.phase("Deconstructing the hook & structure…"); emit.pct(50);
      const analysis = await analyzeVideo(transcript, p.caption || "");
      const hook = analysis?.hook || firstSentence(transcript);

      // Pre-generate the 3 concepts off the analysis — best-effort, never blocks the save.
      let concepts = null;
      if (analysis) {
        emit.phase("Writing 3 concepts…"); emit.pct(75);
        try {
          const client = await getClient(p.account_id);
          if (client) {
            const c = await generateConcepts({ accountId: p.account_id, clientName: client.name, analysis, transcript });
            if (c.length) concepts = c;
          }
        } catch {}
      }

      emit.phase("Saving…"); emit.pct(95);
      const update: Record<string, unknown> = { hook, transcript, analysis };
      if (concepts) update.concepts = concepts;
      const { error } = await supabaseAdmin.from("competitor_posts")
        .update(update).eq("id", postId);
      if (error) throw new Error(`save failed (run migration_concepts.sql): ${error.message}`);

      emit.phase("Done"); emit.pct(100);
      return `Analyzed @${p.id}${concepts ? ` · ${concepts.length} concepts` : ""}`;
    },
  });
}
