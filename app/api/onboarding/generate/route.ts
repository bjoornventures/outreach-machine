import { isAuthed } from "@/lib/auth";
import { generateOnboardingAssets } from "@/lib/onboarding/generate-assets";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see proxy.ts)

export async function POST(req: Request) {
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });
  const { submission_id, websiteUrl, discoveryPath } = await req.json() as {
    submission_id: string; websiteUrl?: string; discoveryPath?: string;
  };

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      // Safe enqueue: once the browser navigates away the stream is cancelled and
      // enqueue throws. Swallowing that lets the generation RUN TO COMPLETION
      // server-side (writing the .md files + updating status) regardless of the client.
      const emit = (obj: unknown) => { try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`)); } catch {} };
      try {
        await generateOnboardingAssets(submission_id, { websiteUrl, discoveryPath }, emit);
      } finally {
        try { controller.close(); } catch {}
      }
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" },
  });
}
