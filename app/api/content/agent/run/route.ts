import { isAuthed } from "@/lib/auth";
import { runAgent, type AgentRunOptions } from "@/lib/content/agent/runner";
import { durableSSE } from "@/lib/content/jobs/durable-sse";
import { getWinningPatterns, getOwnTopHooks } from "@/lib/content/own-analysis";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

export async function POST(req: Request) {
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });

  let opts: AgentRunOptions & { accountId?: string; label?: string; platforms?: string[] };
  try {
    opts = (await req.json()) as AgentRunOptions & { accountId?: string; label?: string; platforms?: string[] };
  } catch {
    return new Response("invalid json", { status: 400 });
  }

  if (!opts.skill || !opts.clientName) {
    return new Response("skill and clientName required", { status: 400 });
  }

  // Centralised so NO script entry point can forget the creator's winning patterns.
  if (opts.skill === "script" && opts.accountId) {
    const wp = await getWinningPatterns(opts.accountId);
    if (wp?.patterns) {
      const exampleHooks = await getOwnTopHooks(opts.accountId, 2);
      opts.winningPatterns = { ...wp.patterns, exampleHooks };
    }
  }

  return durableSSE({
    skill: opts.skill,
    accountId: opts.accountId ?? null,
    // Rich args so a reload can rehydrate the queue card + reproduce the result
    // (label/format/length, plus caption-specific platforms/captionLength).
    args: {
      format: opts.format,
      length: opts.length,
      clientName: opts.clientName,
      accountId: opts.accountId,
      label: opts.label,
      source: opts.source?.slice(0, 200),
      captionLength: opts.captionLength,
      platforms: opts.platforms,
      videoTitle: opts.videoTitle,
    },
    label: opts.label,
    work: async (emit) => {
      for await (const chunk of runAgent(opts)) {
        if (chunk.type === "output") emit.output(chunk.text);
        else if (chunk.type === "error") throw new Error(chunk.text || "agent error");
        // "done" → durableSSE emits its own completion event
      }
    },
  });
}
