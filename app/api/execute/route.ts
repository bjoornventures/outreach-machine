import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { runExecuteGuarded } from "@/lib/execute";
import { durableSSE } from "@/lib/jobs/durable-sse";
import type { RunStep } from "@/lib/tracking-types";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

/**
 * POST /api/execute — walk the open to-dos and decide what happens to each one.
 *
 * TWO SHAPES, ON PURPOSE:
 *   ?dry=1  → JSON. Classifies and reports the three buckets, opens no work orders, spawns no
 *             agents. This is how the loop is tested without writing to a live board.
 *   default → an SSE stream (lib/jobs/durable-sse.ts), because a real run is several minutes of
 *             `claude -p` calls and the button must survive Adam navigating away mid-run.
 *
 * ⚠ A SECOND CONCURRENT RUN IS REFUSED WITH 409, NOT QUEUED. runExecuteGuarded takes the same
 * agent_runs lock the outreach autopilot uses. A queued second run would wake minutes later,
 * re-read a list the first run has already acted on, and open a duplicate work order per row.
 * The refusal is checked BEFORE the stream opens so the caller gets a status code, not an SSE
 * error event it has to parse.
 *
 * Nothing in this path sends anything. The loop drafts; Adam approves.
 */
export async function POST(req: Request) {
  // Session-gated by hand rather than through route(): route() insists on a NextResponse and the
  // non-dry path answers with an SSE stream.
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });

  const url = new URL(req.url);
  const body = (await req.json().catch(() => ({}))) as { dry?: boolean; limit?: number };
  const dry = url.searchParams.get("dry") === "1" || body.dry === true;
  const limit = Number(url.searchParams.get("limit") ?? body.limit ?? 0) || undefined;

  if (dry) {
    const { result } = await runExecuteGuarded({ dry: true, limit });
    return NextResponse.json({ ok: true, ...result });
  }

  // The lock, checked up front. runExecuteGuarded re-checks it when it actually claims the run —
  // this probe exists only so the HTTP answer can be a 409 instead of a stream that immediately
  // says "refused".
  const { activeRunId, sweepOrphanedRuns } = await import("@/lib/runs");
  const { EXECUTE_RUN_KIND } = await import("@/lib/execute");
  await sweepOrphanedRuns();
  const inFlight = await activeRunId(EXECUTE_RUN_KIND);
  if (inFlight) {
    return NextResponse.json({ error: "an execute loop is already running", runId: inFlight }, { status: 409 });
  }

  return durableSSE({
    skill: "execute",
    args: { limit: limit ?? null },
    label: "Execute loop",
    work: async (emit) => {
      emit.phase("Reading the open to-dos…");
      const steps: RunStep[] = [
        { key: "classify", label: "Classify the open to-dos", state: "running" },
        { key: "work", label: "Open work orders and draft", state: "pending" },
      ];
      emit.steps(steps);

      const { refused, runId, result } = await runExecuteGuarded({
        limit,
        onProgress: (done, total, label) => {
          emit.phase(label);
          emit.pct(Math.min(99, Math.round((done / Math.max(1, total)) * 100)));
          if (done > 0 && steps[0].state === "running") {
            steps[0].state = "done";
            steps[1].state = "running";
            emit.steps([...steps]);
          }
        },
      });

      if (refused) {
        // Reachable when a run claimed the lock between the probe above and the claim inside.
        emit.phase("Already running");
        return `Refused — an execute loop (${runId}) is already in flight.`;
      }

      steps[0].state = "done";
      steps[1].state = "done";
      emit.steps([...steps]);
      emit.pct(100);

      const c = result!.counts;
      return [
        `Considered ${result!.considered} to-dos.`,
        `${c.can_do} I could do, ${c.needs_question} need a question answered, ${c.cannot_do} are yours.`,
        `${result!.opened} work order(s) opened — nothing was sent.`,
      ].join(" ");
    },
  });
}
