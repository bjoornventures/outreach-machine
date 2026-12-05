import { isAuthed } from "@/lib/auth";
import { durableSSE } from "@/lib/content/jobs/durable-sse";
import { runEditingJob } from "@/lib/content/editing/run-editing-job";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

/**
 * Repurpose a long-form video (the no-subtitles export) into short-form snippets.
 *
 * Runs the SAME engine as the Editing tab — `/video-editing` (Mode: snippet) backed by the
 * video_kit pipeline (UnifiedVideo.tsx, brand captions, title-hook overlays, background music,
 * B-roll). Previously this called the deprecated /snippet-extractor skill, which used an old
 * SnippetVideo.tsx scaffold with none of that styling — so repurpose output never matched the
 * Editing tab. Shared orchestration lives in lib/editing/run-editing-job so the two can't diverge.
 *
 * The only intentional difference vs the Editing tab: no colour grade (already baked in at CapCut
 * export time). The video_kit default for graded sources is a per-source opt-out, handled at scaffold.
 */
export async function POST(req: Request) {
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });
  const { source, clientName, accountId } = await req.json() as { source: string; clientName: string; accountId?: string };
  if (!source?.trim()) return new Response("source required", { status: 400 });

  const src = source.trim().slice(0, 300);
  // Delivery stem mirrors the /video-editing snippet convention: URL → slug of last path segment,
  // local file → basename without extension. → out/<stem>-snippets-<date>/
  const stem = src.includes("://")
    ? (src.replace(/[?#].*$/, "").replace(/.*[/=]/, "").replace(/[^a-zA-Z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "video")
    : (src.replace(/.*\//, "").replace(/\.[^.]+$/, "") || "video");

  return durableSSE({
    skill: "repurpose",
    accountId: accountId ?? null,
    args: { source: src, clientName },
    label: `Repurpose · ${clientName}`,
    work: async (emit) => {
      emit.phase("✂️  Clipping long-form into short-form snippets…");

      const prompt = `/video-editing\nMode: snippet\nClient: ${clientName}\nVideo: ${src}`;
      const result = await runEditingJob(
        { mode: "snippet", clientName, prompt, source: src, deliveryStem: stem, disableGrade: true },
        { phase: emit.phase, output: emit.output },
      );

      emit.phase(result.complete
        ? "✓  Snippets generated — Remotion Studio launching, preview & export there."
        : "Snippets still rendering in the background — they'll appear in the project list when ready.");
      if (result.brollReviewCount > 0) emit.raw("broll-review", { text: String(result.brollReviewCount) });
      return result.complete ? "Snippets generated" : "Snippets processing in background";
    },
  });
}
