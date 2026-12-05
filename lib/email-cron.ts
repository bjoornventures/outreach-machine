// The email machine's autopilot. Thin wrapper around runEmailDay (lib/email-day) — the exact same
// engine the "Run today" button uses, so the schedule and the button can never drift apart.
// Sync replies + booked calls, top the lead pool up when it runs low, keep the pipeline flowing
// (score → generate), send the due batch within warm-up caps, and pre-draft the next nurture nudge
// for anyone who replied but hasn't booked. Sending nurture nudges stays human-approved (drafts
// only) to protect deliverability.
//
// A cron tick writes the SAME `email_day` run row the button writes. That is not cosmetic: before
// it did, an autopilot tick left no trace in the UI at all, which is how a launchd agent that had
// been failing on every single fire since 2026-08-12 went unnoticed for ten days. If the dashboard
// can't show the last tick, a dead autopilot looks exactly like a quiet one.

import { supabaseAdmin } from "./supabase";
import { runEmailDay, type EmailDayResult, type EmailDayStep } from "./email-day";

export type EmailCronResult = EmailDayResult;

export const DAY_KIND = "email_day";

export const DAY_STEP_LABEL: Record<EmailDayStep, string> = {
  replies: "Checking for replies…",
  bookings: "Checking booked calls…",
  source: "Topping up the lead pool…",
  score: "Scoring new leads…",
  generate: "Writing invites…",
  send: "Sending today's emails + follow-ups…",
  nurture: "Drafting nudges for repliers…",
  done: "Done",
};

export const DAY_STEP_ORDER: EmailDayStep[] = [
  "replies", "bookings", "source", "score", "generate", "send", "nurture", "done",
];

/**
 * Open the run row. Split from the run itself because the button has to answer the browser with an
 * id to poll immediately — the day behind it takes minutes.
 */
export async function startDayRun(): Promise<string | undefined> {
  const total = DAY_STEP_ORDER.length;
  const run = await supabaseAdmin
    .from("agent_runs")
    .insert({ kind: DAY_KIND, status: "running", progress: { done: 0, total, label: DAY_STEP_LABEL.replies } })
    .select("id").single();
  return run.data?.id as string | undefined;
}

/**
 * Run the day and keep its `agent_runs` row in step with it. `trigger` is stamped on the output so
 * the UI can say whether the last run was the button or the schedule. Pass `runId` to adopt a row
 * opened earlier by startDayRun().
 */
export async function runEmailDayTracked(
  opts: {
    score?: boolean; generate?: boolean; source?: boolean; send?: boolean;
    trigger: "button" | "cron"; runId?: string;
  }
): Promise<{ runId: string | undefined; result: EmailDayResult }> {
  const total = DAY_STEP_ORDER.length;
  const runId = opts.runId ?? (await startDayRun());

  try {
    const result = await runEmailDay({
      ...opts,
      onStep: async (step) => {
        if (!runId) return;
        await supabaseAdmin.from("agent_runs").update({
          progress: { done: DAY_STEP_ORDER.indexOf(step), total, label: DAY_STEP_LABEL[step], hb: Date.now() },
        }).eq("id", runId);
      },
    });
    if (runId) {
      await supabaseAdmin.from("agent_runs").update({
        status: "done",
        completed_at: new Date().toISOString(),
        progress: { done: total, total, label: DAY_STEP_LABEL.done },
        output: JSON.stringify({ ...result, trigger: opts.trigger }),
      }).eq("id", runId);
    }
    return { runId, result };
  } catch (e) {
    const message = e instanceof Error ? e.message : "run failed";
    if (runId) {
      await supabaseAdmin.from("agent_runs").update({
        status: "error", completed_at: new Date().toISOString(), error: message,
      }).eq("id", runId);
    }
    throw e;
  }
}

export async function runEmailCron(
  opts: { score?: boolean; generate?: boolean; source?: boolean; send?: boolean } = {}
): Promise<EmailCronResult> {
  const { result } = await runEmailDayTracked({ ...opts, trigger: "cron" });
  return result;
}
