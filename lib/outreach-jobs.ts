// Background runs for the Leads stage.
//
// WHY THIS IS DETACHED AND NOT AWAITED
//
// Scoring and copywriting are `claude -p` spawns — seconds each, and lib/claude.ts gates the whole
// process at two concurrent spawns, so 50 contacts is minutes. /api/score/run does the same work
// but AWAITS the whole loop inside the request, which means the browser holds an open fetch for
// the duration: navigate away mid-run and the tab shows nothing, come back and the button is a
// dead spinner until the poll catches up. Here the request does three things and returns:
//
//   1. refuse to start a second run of the same kind,
//   2. write the agent_runs row,
//   3. hand the work to a detached promise and reply with the run id.
//
// The UI then polls GET /api/outreach/runs, which is the same apparatus the email pages already
// use. Nothing about the run lives in the browser, so closing the tab costs nothing.
//
// Every run wraps itself in try/catch and ALWAYS calls finishRun. A run row left "running" is
// worse than a failed one: activeRunId() will refuse to start the next one for six minutes, and
// that orphaned-`running` state is exactly what froze the bulk buttons before.

import { startRun, updateRun, finishRun, activeRunId, sweepOrphanedRuns } from "@/lib/runs";

/** Run kinds owned by the Leads page. Deliberately distinct from the legacy "score"/"generate"
 *  pipeline kinds — those are a different runner over email_prospects, and sharing a kind would
 *  make each one's double-run guard block the other. */
// `outreach_day` joins these because it is the same shape of job: long-running, detached, and
// guarded to one at a time. The cron used to hold its HTTP request open for the whole run, and a
// tick that scored 30 and wrote 10 took 15 minutes — longer than curl's own 900s timeout, so the
// autopilot logged an empty body on a run that had in fact succeeded.
export const LEAD_RUN_KINDS = ["outreach_score", "outreach_generate", "outreach_source", "outreach_day"] as const;
export type LeadRunKind = (typeof LEAD_RUN_KINDS)[number];

export interface RunHandle {
  runId: string | undefined;
  /** Push progress to the run row. Safe to call as often as you like — it is one small update. */
  report: (done: number, total: number, label?: string, detail?: Record<string, number>) => Promise<void>;
}

export interface StartResult {
  runId: string | undefined;
  alreadyRunning: boolean;
}

/**
 * Start a background run, or report that one is already in flight.
 *
 * `work` gets a handle and returns whatever should be recorded as the run's output. It runs after
 * this function has already returned — do not rely on anything request-scoped inside it.
 */
export async function startBackgroundRun(
  kind: LeadRunKind,
  total: number,
  label: string,
  work: (h: RunHandle) => Promise<Record<string, unknown>>
): Promise<StartResult> {
  // Heal rows orphaned by a dev-server restart first, or the guard below reads a dead run as live.
  await sweepOrphanedRuns();
  const existing = await activeRunId(kind);
  if (existing) return { runId: existing, alreadyRunning: true };

  const { id: runId, error: startError } = await startRun(kind, total, label);
  if (!runId) {
    // Say it once, loudly. The work still proceeds — see startRun's header for why refusing to
    // send over a bookkeeping failure is the worse trade — but an untracked run is unguarded, so
    // this line is the only warning anyone gets.
    console.error(`[${kind}] could not open a run row (${startError ?? "unknown"}) — this run will be INVISIBLE and the double-run guard is off for it.`);
  }
  const handle: RunHandle = {
    runId,
    report: (done, t, l, detail) => updateRun(runId, { done, total: t, label: l ?? label, detail }),
  };

  // Detached on purpose — see the header. `void` + an inner catch, because an unhandled rejection
  // here would take the dev server down and leave the run row "running" forever.
  void (async () => {
    let done = 0;
    let lastLabel = label;
    let startedAt = Date.now();
    // Stamped by every report() the WORK makes — never by the keep-alive beat below, or a wedged
    // run would keep resetting its own stall timer and never be caught.
    let lastProgressAt = Date.now();
    let lastBeatAt = Date.now();

    // ⚠ THE HEARTBEAT IS WHAT STOPS A SECOND SENDER FROM STARTING.
    //
    // `activeRunId` treats six minutes of silence as death, and until now the only heartbeat was
    // `report()` — which fires at STEP BOUNDARIES. A step that takes longer than six minutes
    // therefore looked dead while it was still working, and the next cron tick started a second
    // run against the same mailbox caps. That is not hypothetical: on 2026-09-02 the reply check
    // hung on IMAP and the 05:05 and 06:01 runs overlapped by more than an hour.
    //
    // The step timeouts (lib/email-inbox.ts, lib/outreach-inbox.ts) stop THAT hang. This stops
    // the general case, because "slow" and "dead" must never look the same to the guard: while
    // this run lives, its row keeps beating regardless of which step it is in.
    // The deadline is the other half of the heartbeat, and it is NOT optional.
    //
    // A beat that runs for the life of the promise means a permanently hung run beats forever —
    // which would swap "duplicate sender" for "no sender ever again", because activeRunId would
    // see a live run and refuse every subsequent tick.
    //
    // ⚠ THE DEADLINE MEASURES STALL, NOT RUNTIME. A wall-clock cap is the wrong instrument here
    // and the first version of this got it wrong: sends are paced SEND_GAP_MS apart (45s by
    // default), so a perfectly healthy batch of 60 emails spends 45 minutes asleep on purpose. A
    // 45-minute runtime cap would have executed the send it was meant to protect. What actually
    // distinguishes a hung run from a slow one is whether it is still REPORTING — so that is what
    // is measured, with a much larger absolute ceiling behind it as a backstop.
    //
    // Failing the row does not kill the detached promise (JS cannot), so a ghost may still be
    // mid-send. That is survivable precisely here: claimTouch() is a conditional
    // `UPDATE … WHERE status='pending'` and messages_touch_once_idx is a partial unique index, so
    // two runners cannot send the same touch twice. The cost of a ghost is wasted work, not a
    // second email to a real person.
    const STALL_MS = 20 * 60 * 1000;      // no progress at all for this long = wedged
    const HARD_CEILING_MS = 3 * 60 * 60 * 1000;  // backstop; a day has never legitimately taken this
    let expired = false;

    const BEAT_MS = 60_000;
    const beat = setInterval(() => {
      const now = Date.now();

      // ⚠ A CLOSED LAPTOP IS NOT A STALLED RUN.
      //
      // Both clocks below are wall-clock, and this is a MacBook that sleeps. On 2026-09-04 the
      // machine slept mid-run: the 13:05 tick fired at 13:17 (launchd replaying a missed slot on
      // wake), 14:00/15:00/15:45 never fired at all, and on the next wake this interval saw
      // "no progress for 32 minutes" and failed a run that was working — it went on to send 73
      // emails. Timers do not fire while the system is asleep, so a gap far larger than the
      // interval is proof of suspension, not of a wedged process. Forgive that time on both
      // clocks rather than charging the run for hours it did not get to run.
      const sinceLastBeat = now - lastBeatAt;
      lastBeatAt = now;
      if (sinceLastBeat > 3 * BEAT_MS) {
        lastProgressAt += sinceLastBeat;
        startedAt += sinceLastBeat;
        return;
      }

      const stalledFor = now - lastProgressAt;
      const ranFor = now - startedAt;
      if (stalledFor >= STALL_MS || ranFor >= HARD_CEILING_MS) {
        if (expired) return;
        expired = true;
        clearInterval(beat);
        const why = stalledFor >= STALL_MS
          ? `made no progress for ${Math.round(stalledFor / 60000)} minutes (last step: ${lastLabel})`
          : `ran for ${Math.round(ranFor / 60000)} minutes`;
        void finishRun(runId, "error", { done, total, label }, {
          error: `Stalled — ${why}. Failed so the next tick is not blocked.`,
        });
        return;
      }
      void handle.report(done, total, lastLabel);
    }, BEAT_MS);
    if (typeof beat.unref === "function") beat.unref();

    try {
      const output = await work({
        ...handle,
        report: async (d, t, l, detail) => {
          done = d;
          if (l) lastLabel = l;
          lastProgressAt = Date.now();
          await handle.report(d, t, l, detail);
        },
      });
      // A run that already blew its deadline has been failed and possibly superseded by the next
      // tick. Do not resurrect its row as "done" — that would hide the stall that caused it.
      if (!expired) {
        await finishRun(runId, "done", { done, total, label }, { output: JSON.stringify(output) });
      }
    } catch (e) {
      if (!expired) {
        await finishRun(runId, "error", { done, total, label }, {
          error: e instanceof Error ? e.message : String(e),
        });
      }
    } finally {
      clearInterval(beat);
    }
  })();

  return { runId, alreadyRunning: false };
}
