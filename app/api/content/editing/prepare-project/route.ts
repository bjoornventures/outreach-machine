import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import { matchCardByVideo } from "@/lib/content/match";
import { startRun, finishRun } from "@/lib/content/agent/runs";
import { transcribeFile, generateClipCaptions, type Platform, type CaptionLen } from "@/lib/content/caption-gen";
import { resolveCategoryId } from "@/lib/content/resolve-category";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

interface Body {
  folder: string; videos: { name: string; path: string; length: CaptionLen }[];
  platforms: Platform[]; genCaptions: boolean; accountId: string; clientName: string;
}
interface CardLite { id: string; notes: string | null; video_path: string | null }

// Server-side bulk prepare: transcribe + caption + queue every clip in a project. Runs in the
// local server process, so it finishes even when the browser tab is backgrounded/suspended.
export async function POST(req: Request) {
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });
  const body = await req.json() as Body;

  const enc = new TextEncoder();
  const send = (o: unknown) => enc.encode(`data: ${JSON.stringify(o)}\n\n`);

  const stream = new ReadableStream({
    async start(controller) {
      const safe = (c: Uint8Array) => { try { controller.enqueue(c); } catch {} };
      const emit = (o: unknown) => safe(send(o));
      let runId: string | null = null;
      try {
        runId = await startRun("youtube-repurpose", body.accountId, { folder: body.folder });
        const { data: cards } = await supabaseAdmin.from("pipeline_cards").select("id,notes,video_path").eq("account_id", body.accountId);
        const cardList = (cards ?? []) as CardLite[];

        emit({ type: "progress", done: 0, total: body.videos.length, current: "" });
        for (let i = 0; i < body.videos.length; i++) {
          const v = body.videos[i];
          emit({ type: "progress", done: i, total: body.videos.length, current: v.name });

          const matched = matchCardByVideo(cardList, v.path);
          let captions: Record<string, string> = {};
          if (body.genCaptions) {
            let transcript = "", language = "";
            if (matched) { try { transcript = JSON.parse(matched.notes ?? "{}").transcript ?? ""; } catch {} }
            if (!transcript) { const t = await transcribeFile(v.path); transcript = t.transcript; language = t.language; }
            if (!transcript) {
              emit({ type: "warning", current: v.name, message: "transcription failed — queued without caption" });
            } else {
              const res = await generateClipCaptions(transcript, v.length, body.clientName, body.platforms, language);
              captions = res.captions;
              if (res.error) emit({ type: "warning", current: v.name, message: `caption failed (${res.error}) — queued without caption` });
            }
          }

          const category_id = await resolveCategoryId(body.accountId, v.path);
          await supabaseAdmin.from("scheduled_posts").insert({
            account_id: body.accountId, mp4_url: v.path, platforms: body.platforms,
            status: "ready", captions, pipeline_card_id: matched?.id ?? null, category_id,
          });
          emit({ type: "progress", done: i + 1, total: body.videos.length, current: v.name });
        }

        await finishRun(runId, "done", `Queued ${body.videos.length} clips from ${body.folder}`);
        emit({ type: "done", total: body.videos.length });
      } catch (e) {
        await finishRun(runId, "error", undefined, String(e));
        emit({ type: "error", message: String(e) });
      } finally { try { controller.close(); } catch {} }
    },
  });

  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } });
}
