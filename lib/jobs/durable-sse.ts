import { startRun, updateProgress, finishRun } from "@/lib/jobs/runs";
import type { RunStep } from "@/lib/tracking-types";

/**
 * Emitter handed to a durable job's `work` function. Every call BOTH streams a live
 * SSE event to the connected client AND persists to the agent_runs row, so progress
 * survives the client disconnecting (navigation or hard reload).
 */
export interface DurableEmit {
  runId: string | null;
  /** Headline status line (persisted to progress.phase). */
  phase: (text: string) => void;
  /** 0-100 progress (persisted to progress.pct). */
  pct: (n: number) => void;
  /**
   * Named steps of the run (persisted to progress.steps).
   *
   * A percentage alone can't tell a slow step from a dead one. Jobs that are several long model
   * runs in sequence publish their checklist here so the UI names what is happening right now.
   */
  steps: (steps: RunStep[]) => void;
  /** Streaming text output; accumulated for the final agent_runs.output. */
  output: (text: string) => void;
  /** Arbitrary extra event for the live UI (NOT persisted). */
  raw: (type: string, payload?: Record<string, unknown>) => void;
}

export interface DurableOptions {
  skill: string;
  accountId?: string | null;
  args?: Record<string, unknown>;
  label?: string;
  /** Does the actual work. Return value (or accumulated output) is saved to agent_runs.output. */
  work: (emit: DurableEmit) => Promise<string | void>;
}

/**
 * Runs `work` as a durable SSE job:
 *  - creates an agent_runs row up front (so an in-flight job is discoverable after reload),
 *  - streams live events to the client while persisting progress to the row,
 *  - if the client disconnects, enqueues become no-ops (guarded) but the work KEEPS RUNNING
 *    and finishRun still records the final result.
 *
 * The first event sent is `{ type: "run", runId }` so the client can poll the row by id.
 */
export function durableSSE(opts: DurableOptions): Response {
  const encoder = new TextEncoder();
  let closed = false;
  let fullOutput = "";
  let lastOutputPersist = 0;

  const stream = new ReadableStream({
    async start(controller) {
      const enqueue = (type: string, payload: Record<string, unknown>) => {
        if (closed) return;
        try { controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type, ...payload })}\n\n`)); }
        catch { closed = true; }
      };

      const runId = await startRun(opts.skill, opts.accountId ?? null, opts.args);
      if (opts.label) await updateProgress(runId, { label: opts.label });
      enqueue("run", { runId });

      const emit: DurableEmit = {
        runId,
        phase: (text) => { void updateProgress(runId, { phase: text }); enqueue("phase", { text }); },
        pct: (n) => { void updateProgress(runId, { pct: n }); enqueue("pct", { pct: n }); },
        steps: (steps) => { void updateProgress(runId, { steps }); enqueue("steps", { steps }); },
        output: (text) => {
          fullOutput += text;
          enqueue("output", { text });
          const now = Date.now();
          if (now - lastOutputPersist > 1200) {
            lastOutputPersist = now;
            void updateProgress(runId, { partialOutput: fullOutput });
          }
        },
        raw: (type, payload = {}) => enqueue(type, payload),
      };

      try {
        const result = await opts.work(emit);
        const output = typeof result === "string" ? result : fullOutput;
        await finishRun(runId, "done", output);
        // The summary rides on the done event, not just onto the row. A job that streams its work
        // through emit.output() has already shown the client everything; a job that instead
        // RETURNS a summary string (the execute loop does) was streaming nothing, so an empty
        // done event left the card finished and blank — while the poll-fallback path, reading
        // agent_runs.output, showed the summary. Two code paths, two different answers for the
        // same run. This is the one that was wrong.
        enqueue("done", { text: output, runId });
      } catch (e) {
        await finishRun(runId, "error", fullOutput, String(e));
        enqueue("error", { text: String(e), message: String(e), runId });
      } finally {
        if (!closed) { try { controller.close(); } catch {} }
        closed = true;
      }
    },
    // Client disconnected (navigation/reload). Stop enqueuing, but DO NOT abort the work —
    // it finishes server-side and the result lands in agent_runs for rehydration.
    cancel() { closed = true; },
  });

  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" },
  });
}
