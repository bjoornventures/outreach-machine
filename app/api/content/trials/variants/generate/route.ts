import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import type { TrialWinner } from "@/lib/content/supabase";
import { startRun, finishRun } from "@/lib/content/agent/runs";
import { trialScratchDir, ensureLocalSource, generateVariants } from "@/lib/content/trial-variations";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

// Generate N ffmpeg variants of a winner. SSE for live progress; each variant row is inserted
// AS IT COMPLETES, so even if the browser disconnects the finished variants persist (durability
// rides on the data, like the publish pipeline). Encodes sequentially (machine rule).
export async function POST(req: Request) {
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });
  const { account_id, winner_id, count } = await req.json() as { account_id: string; winner_id: string; count?: number };
  const n = Math.min(Math.max(count ?? 5, 1), 20);

  const enc = new TextEncoder();
  const send = (o: unknown) => enc.encode(`data: ${JSON.stringify(o)}\n\n`);

  const stream = new ReadableStream({
    async start(controller) {
      const safe = (c: Uint8Array) => { try { controller.enqueue(c); } catch {} };
      const emit = (o: unknown) => safe(send(o));
      let runId: string | null = null;
      try {
        const { data: winner } = await supabaseAdmin.from("trial_winners").select("*").eq("id", winner_id).single();
        if (!winner) throw new Error("winner not found");
        const w = winner as TrialWinner;

        runId = await startRun("trial-variants", account_id, { winner_id, count: n, label: w.label });
        emit({ type: "phase", text: "Preparing source…" });

        const scratch = trialScratchDir(winner_id);
        const localSource = await ensureLocalSource(w.source_mp4_url, scratch);

        emit({ type: "phase", text: `Generating ${n} variants…` });
        // Persist each variant the moment its file is encoded, so a mid-batch ffmpeg failure (or a
        // browser disconnect) still leaves the finished ones in the DB. variant_mp4_url holds the
        // local scratch path; the batch route uploads to Zernio on first post and swaps in the URL.
        let created = 0;
        await generateVariants(localSource, scratch, n, async (done, total, v) => {
          await supabaseAdmin.from("trial_variants").insert({
            winner_id, account_id, variant_mp4_url: v.path, transform_params: v.params,
          });
          created += 1;
          emit({ type: "progress", done, total });
        });

        await finishRun(runId, "done", `Generated ${created} variants for ${w.label}`);
        emit({ type: "done", created });
      } catch (e) {
        await finishRun(runId, "error", undefined, String(e));
        emit({ type: "error", message: String(e) });
      } finally { try { controller.close(); } catch {} }
    },
  });

  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } });
}
