import { NextResponse } from "next/server";
import { runOutreachDay, type OutreachDayStep, type OutreachDayResult } from "@/lib/outreach-day";
import { startBackgroundRun } from "@/lib/outreach-jobs";
import { supabaseAdmin } from "@/lib/supabase";
import { sweepOrphanedRuns } from "@/lib/runs";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

/**
 * The unified autopilot — token-gated (no session cookie; a cron curl hits it).
 *
 * ⚠ RETURNS IMMEDIATELY. The work is detached.
 *
 * This used to hold the HTTP request open for the whole run. A real tick — 30 contacts scored
 * and 10 emails written, each a `claude -p` spawn — takes about fifteen minutes, which is longer
 * than the 900s timeout in email-cron.sh. So curl gave up, the log recorded an empty line, and
 * the autopilot looked broken on a run that had actually completed and written everything it was
 * supposed to. The shell lock released early too, which is worse: it made overlapping ticks
 * possible on a job that must never run twice at once.
 *
 * Now the route starts the run, returns its id, and `startBackgroundRun` guards on `activeRunId`
 * so a second tick lands on the same run instead of racing it.
 *
 * Query flags: ?send=0 for a plumbing dry run (everything happens, no mail leaves), ?source=0 to
 * skip the Apify top-up.
 */
// Mirrors the ORDER the day actually runs in — this array only supplies the progress index, so a
// stale copy makes the bar jump backwards. `send` moved ahead of source/score on 2026-09-07; see
// the block comment in lib/outreach-day.ts for why.
const STEPS: OutreachDayStep[] = [
  "replies", "bookings", "send", "source", "score", "generate", "handoff", "queue", "done",
];

export async function POST(req: Request) {
  const url = new URL(req.url);
  const token = req.headers.get("x-cron-token") ?? url.searchParams.get("token");
  if (!process.env.CRON_TOKEN || token !== process.env.CRON_TOKEN) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const send = url.searchParams.get("send") !== "0";
  const source = url.searchParams.get("source") !== "0";

  const { runId, alreadyRunning } = await startBackgroundRun(
    "outreach_day", STEPS.length, "Autopilot…",
    async (h) => {
      const result = await runOutreachDay({
        send, source,
        onProgress: (step, label) => h.report(STEPS.indexOf(step), STEPS.length, label),
      });
      return result as unknown as Record<string, unknown>;
    }
  );

  return NextResponse.json({
    ok: true,
    runId,
    started: !alreadyRunning,
    note: alreadyRunning
      ? "a run was already in flight; this tick attached to it rather than racing it"
      : "started — it continues in the background, watch agent_runs or the Send tab",
  });
}

/**
 * GET /api/outreach/cron?runId=… — what that run actually DID, in one line.
 *
 * ⚠ THIS EXISTS BECAUSE THE AUTOPILOT COULD NOT BE OBSERVED.
 *
 * POST returns the instant the run is detached, so every line in email-cron.log said
 * `{"ok":true,…,"started":true}` and nothing else — for weeks. A tick that sent 47 emails and a
 * tick that hung on IMAP for two and a half hours wrote the SAME log line, which is why a stalled
 * autopilot is indistinguishable from a healthy one until someone queries the database by hand.
 *
 * The shell polls this after starting a run and logs the summary, so the log records outcomes.
 * Token-gated like POST: /api/outreach/runs is session-gated and a cron curl has no cookie.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const token = req.headers.get("x-cron-token") ?? url.searchParams.get("token");
  if (!process.env.CRON_TOKEN || token !== process.env.CRON_TOKEN) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const runId = url.searchParams.get("runId");
  if (!runId) return NextResponse.json({ error: "runId required" }, { status: 400 });

  // Heal a row orphaned by a restart before reporting on it, or the shell waits out its whole
  // budget on a run that is already dead.
  await sweepOrphanedRuns();

  const { data } = await supabaseAdmin
    .from("agent_runs").select("status,progress,output,error,started_at,completed_at")
    .eq("id", runId).maybeSingle();
  if (!data) return NextResponse.json({ error: "no such run" }, { status: 404 });

  const row = data as {
    status: string; progress?: { label?: string; done?: number; total?: number };
    output?: string | null; error?: string | null;
    started_at?: string; completed_at?: string | null;
  };

  const seconds = row.started_at
    ? Math.round((new Date(row.completed_at ?? Date.now()).getTime() - new Date(row.started_at).getTime()) / 1000)
    : null;

  return NextResponse.json({
    ok: true,
    status: row.status,
    seconds,
    summary: summarise(row.status, row.output, row.error, row.progress?.label),
  });
}

/**
 * One line a human can read at a glance in a log file. Leads with what was SENT, because that is
 * the number that decides whether a day happened, and names anything that went wrong after it —
 * mailbox errors especially, since those are what precede a stall.
 */
function summarise(
  status: string,
  output: string | null | undefined,
  error: string | null | undefined,
  label: string | undefined,
): string {
  if (status === "running") return `still running${label ? ` — ${label}` : ""}`;
  if (status === "error") return `FAILED: ${error ?? "no reason recorded"}`;

  let r: Partial<OutreachDayResult>;
  try { r = JSON.parse(output ?? "{}") as Partial<OutreachDayResult>; }
  catch { return "done, but its output was not readable"; }

  const parts = [
    `sent ${r.send?.sent ?? 0}`,
    `failed ${r.send?.failed ?? 0}`,
    `bounced ${r.send?.bounced ?? 0}`,
    `skipped ${r.send?.skipped ?? 0}`,
    `replies ${r.replies?.human ?? 0}`,
    `booked ${r.bookings?.booked ?? 0}`,
    `scored ${r.score?.scored ?? 0}`,
    `written ${r.generate?.written ?? 0}`,
  ];
  if (r.send?.capacityExhausted) parts.push("CAPACITY EXHAUSTED");

  const problems: string[] = [];
  for (const e of r.replies?.mailboxErrors ?? []) problems.push(`mailbox: ${e}`);
  for (const e of r.skipped ?? []) problems.push(e);

  // A tick that ships nothing is the failure this whole endpoint exists to make visible, so say
  // so in words rather than leaving a reader to notice a zero among eight numbers.
  const head = (r.send?.sent ?? 0) === 0 ? "SENT NOTHING — " : "";
  return head + parts.join(", ") + (problems.length ? ` | ${problems.slice(0, 6).join("; ")}` : "");
}
