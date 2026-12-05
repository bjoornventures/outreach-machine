import { route, ok, fail } from "@/lib/api";
import { runOutreachDay, type OutreachDayStep } from "@/lib/outreach-day";
import { startRun, updateRun, finishRun, activeRunId } from "@/lib/runs";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

const STEPS: OutreachDayStep[] = [
  "replies", "bookings", "source", "score", "generate", "send", "handoff", "queue", "done",
];

// POST /api/outreach/day  { send?: boolean, source?: boolean }
//
// The one button. Writes the SAME run row the cron writes, so the schedule and the button can
// never drift apart — that property is why lib/email-cron.ts was a thin wrapper rather than a
// second implementation, and it is preserved here.
//
// A run already in flight is refused rather than queued: two concurrent runners would both
// walk the due list, and although claimTouch() means only one could actually send each touch,
// the second would spend a minute doing nothing useful and muddy the run log.
export const POST = route(async (req) => {
  const body = (await req.json().catch(() => ({}))) as { send?: boolean; source?: boolean };

  if (await activeRunId("outreach_day")) {
    return fail("an outreach day is already running", 409);
  }

  const { id } = await startRun("outreach_day", STEPS.length, "Starting…");
  try {
    const result = await runOutreachDay({
      send: body.send,
      source: body.source,
      onProgress: (step, label) => {
        void updateRun(id, { done: STEPS.indexOf(step), total: STEPS.length, label });
      },
    });
    await finishRun(id, "done", { done: STEPS.length, total: STEPS.length, label: "Done" }, {
      output: JSON.stringify(result),
    });
    return ok({ ok: true, run: id, result });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await finishRun(id, "error", { done: 0, total: STEPS.length, label: "Failed" }, { error });
    return fail(error);
  }
});
