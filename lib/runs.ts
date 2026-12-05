// Durable run tracking over the existing `agent_runs` table — the same mechanism the
// Score/Generate/Send bulk runners use (see /api/score/run). Any bulk LinkedIn action that
// wraps itself in a run keeps executing server-side even if the browser navigates away, and
// the UI re-attaches by polling. All LinkedIn browser calls are additionally serialized on
// `linkedinChain` (lib/linkedin.ts), so multiple runs never touch the account concurrently.
import { supabaseAdmin } from "@/lib/supabase";

// A run with no heartbeat for this long is treated as dead by the double-run guard. Each chunk of a
// long send (followup) heartbeats via updateRun and a single chunk tops out at ~5 min, so 6 min of
// silence means the process died — NOT that a legit run is merely slow. This is what stops a 30–45
// min follow-up run from being double-started once the old 15-min age cutoff expired mid-send.
const HEARTBEAT_STALE_MS = 6 * 60 * 1000;

// Any agent_runs row still "running" from BEFORE this server process booted is provably dead
// (dev-server restart, crash, Mac sleep-kill) — the run executes entirely in-process, so it can't
// still be alive across a reboot. Sweep those to error on the next poll so the UI's bulk buttons
// (Score/Generate/Send, the follow-up board, QueueStrip) never disable forever. Mirrors the
// tracking_runs sweep in lib/jobs/runs.ts — the outreach agent_runs table had no sweep at all.
const BOOT_TIME = new Date().toISOString();

// ⚠ THE SWEEP MUST KEEP RUNNING, NOT RUN ONCE.
//
// This used to be a one-shot latch: the first call swept and every call after it returned
// immediately, for the life of the process. So a run that died AFTER that first sweep — the
// common case, since the sweep happens early and the deaths happen hours later — stayed "running"
// until the server was restarted. That is exactly what happened to the outreach_day run of
// 2026-09-02 07:05, which sat orphaned for hours with the bulk buttons disabled behind it.
//
// A throttle gives the same protection the latch was reaching for (this is called from every poll,
// and the sweep is a query) without ever stopping.
const SWEEP_INTERVAL_MS = 60 * 1000;
let lastSweep = 0;
export async function sweepOrphanedRuns(): Promise<void> {
  if (Date.now() - lastSweep < SWEEP_INTERVAL_MS) return;
  lastSweep = Date.now();

  // ⚠ BOOT_TIME alone is not proof of death.
  //
  // In dev, route modules compile LAZILY, so this module is first evaluated whenever the first
  // route that imports it is hit — and a hot reload re-evaluates it, resetting both BOOT_TIME and
  // the throttle. A live background run that started before that moment then matches
  // `started_at < BOOT_TIME` and gets marked "Interrupted — the server restarted", while it is
  // still happily scoring contacts. Observed exactly that: a run that scored its contact fine
  // reported back to the UI as a failure the user was told to retry.
  //
  // The heartbeat is the actual liveness signal (updateRun stamps `progress.hb` on every tick).
  // Fetch the candidates, and only bury the ones that have also stopped beating.
  const { data, error } = await supabaseAdmin
    .from("agent_runs")
    .select("id,progress,started_at")
    .eq("status", "running")
    .lt("started_at", BOOT_TIME);
  if (error) { lastSweep = 0; return; } // transient failure — retry on the next poll

  const dead = (data ?? []).filter((r) => {
    const p = (r as { progress?: RunProgress }).progress;
    const beat = p?.hb ?? new Date((r as { started_at: string }).started_at).getTime();
    return Date.now() - beat >= HEARTBEAT_STALE_MS;
  }).map((r) => (r as { id: string }).id);
  if (!dead.length) return;

  const { error: upErr } = await supabaseAdmin
    .from("agent_runs")
    .update({
      status: "error",
      error: "Interrupted — the server restarted while this was running. Start it again.",
      completed_at: new Date().toISOString(),
    })
    .in("id", dead);
  if (upErr) lastSweep = 0;
}

export interface RunProgress { done: number; total: number; label?: string; detail?: Record<string, number>; hb?: number }
export interface RunRow {
  id: string; kind: string; status: "queued" | "running" | "done" | "error";
  progress?: RunProgress; error?: string | null;
  started_at?: string; completed_at?: string | null;
}

/**
 * Queue a run for the Mac worker from the hosted hub.
 *
 * The hosted copy of the hub cannot execute worker work (no vault, no Claude CLI, no minutes of
 * runtime), so a button there writes a `queued` row and the worker's next tick picks it up,
 * oldest first, and runs it through startBackgroundRun() as if the button had been pressed on the
 * Mac. `args` carries whatever the kind needs. Requires migration 0046 (status check widened).
 */
export async function enqueueRun(
  kind: string, args?: Record<string, unknown>, label?: string,
): Promise<{ id: string | undefined; error?: string }> {
  const row = { kind, status: "queued", args: args ?? null, progress: { done: 0, total: 0, label: label ?? kind } };
  const { data, error } = await supabaseAdmin.from("agent_runs").insert(row).select("id").single();
  if (data?.id) return { id: data.id as string };
  return { id: undefined, error: error?.message ?? "insert returned no row" };
}

/** Oldest queued run of any of `kinds`, or null. The worker claims it by flipping status to running. */
export async function nextQueuedRun(kinds: readonly string[]): Promise<{ id: string; kind: string; args: Record<string, unknown> | null } | null> {
  const { data } = await supabaseAdmin
    .from("agent_runs").select("id,kind,args")
    .eq("status", "queued").in("kind", [...kinds])
    .order("started_at", { ascending: true }).limit(1);
  const r = data?.[0] as { id: string; kind: string; args: Record<string, unknown> | null } | undefined;
  return r ?? null;
}

/** Returns the id of a live in-flight run for `kind`, or null. Guards against double-runs. */
export async function activeRunId(kind: string): Promise<string | null> {
  const { data } = await supabaseAdmin
    .from("agent_runs").select("id,started_at,progress")
    .eq("kind", kind).eq("status", "running")
    .order("started_at", { ascending: false }).limit(1);
  const r = data?.[0] as { id: string; started_at: string; progress?: RunProgress } | undefined;
  if (!r) return null;

  // ⚠ BOOT_TIME IS NOT PROOF OF DEATH HERE EITHER — THE SAME TRAP AS THE SWEEP ABOVE.
  //
  // This used to read `started_at < BOOT_TIME → return null`, on the reasoning that a run
  // predating this process cannot still be executing in it. That reasoning is sound for a real
  // restart and WRONG in dev, where a hot reload re-evaluates this module and resets BOOT_TIME
  // under a run that is still going. Observed on 2026-09-07: two execute loops eleven seconds
  // apart, both classifying the same to-dos, because the second caller's BOOT_TIME was newer than
  // the first run's row and the guard therefore reported nothing in flight.
  //
  // sweepOrphanedRuns() already learned this and requires a STALE HEARTBEAT before it buries a
  // pre-boot row. The guard now uses the identical rule, so the two agree by construction: a run
  // that is still beating is live, whenever it started. The cost is that a genuinely dead pre-boot
  // run holds the lock for up to HEARTBEAT_STALE_MS — the same six minutes every other kind
  // already waits, and far cheaper than two loops writing over each other.
  const lastBeat = r.progress?.hb ?? new Date(r.started_at).getTime();
  if (Date.now() - lastBeat < HEARTBEAT_STALE_MS) return r.id;
  return null;
}

/**
 * Confirm THIS run is the one holding the lock, now that its row exists.
 *
 * activeRunId() + startRun() is a read followed by a write, and two callers can pass the read
 * before either writes — which is exactly how a "guarded" loop still ran twice. Postgres has no
 * lock to take here without a schema change, so the claim is settled AFTER the fact instead:
 * whoever's row has the earliest started_at wins, and everyone else stands down. Both callers see
 * the same rows and apply the same rule, so exactly one of them keeps going.
 *
 * Ties on started_at fall back to the id, which is arbitrary but stable — the point is only that
 * both sides pick the SAME winner.
 */
export async function claimedRun(kind: string, myRunId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("agent_runs").select("id,started_at,progress")
    .eq("kind", kind).eq("status", "running")
    .order("started_at", { ascending: true }).limit(10);
  // A read failure must not hand out the lock to everyone: fail closed only for the caller that
  // cannot verify, and let the run that can verify proceed.
  if (error) return false;

  const live = (data ?? []).filter((r) => {
    const row = r as { started_at: string; progress?: RunProgress };
    const beat = row.progress?.hb ?? new Date(row.started_at).getTime();
    return Date.now() - beat < HEARTBEAT_STALE_MS;
  }) as { id: string; started_at: string }[];
  if (!live.length) return true;

  const winner = live.reduce((a, b) => {
    const ta = new Date(a.started_at).getTime(), tb = new Date(b.started_at).getTime();
    if (ta !== tb) return ta < tb ? a : b;
    return a.id < b.id ? a : b;
  });
  return winner.id === myRunId;
}

/**
 * Open a run row.
 *
 * ⚠ A FAILED INSERT HERE MAKES A RUN INVISIBLE — AND UNGUARDED.
 *
 * The error used to be discarded (`const { data } = await …`). When Supabase stalled, this
 * returned undefined, every later updateRun/finishRun no-opped on the undefined id, and the work
 * ran anyway — sending real email while leaving no trace at all. Worse, `activeRunId` has no row
 * to find, so the double-run guard is off for exactly the ticks that failed. Both of
 * 2026-09-03's first two ticks did this: 41 emails went out, zero run rows were written.
 *
 * So: retry once (the failure is transient — a direct insert measured 284ms minutes later), and
 * return the reason when it still fails so the caller can say so out loud rather than shrug.
 *
 * It deliberately does NOT throw. Refusing to send because a bookkeeping row could not be written
 * would turn a monitoring blip into a lost day, and double-sends are already prevented at the
 * touch level by claimTouch() plus messages_touch_once_idx.
 */
export async function startRun(
  kind: string, total: number, label?: string,
): Promise<{ id: string | undefined; error?: string }> {
  const row = { kind, status: "running", progress: { done: 0, total, label: label ?? kind } };

  for (let attempt = 1; attempt <= 2; attempt++) {
    const { data, error } = await supabaseAdmin.from("agent_runs").insert(row).select("id").single();
    if (data?.id) return { id: data.id as string };
    if (attempt === 2) {
      return { id: undefined, error: error?.message ?? "insert returned no id" };
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return { id: undefined, error: "unreachable" };
}

export async function updateRun(id: string | undefined, progress: RunProgress): Promise<void> {
  if (!id) return;
  // Stamp a heartbeat so the double-run guard can tell a live-but-slow run from a dead one.
  await supabaseAdmin.from("agent_runs").update({ progress: { ...progress, hb: Date.now() } }).eq("id", id);
}

export async function finishRun(
  id: string | undefined,
  status: "done" | "error",
  progress: RunProgress,
  extra: { output?: string; error?: string } = {},
): Promise<void> {
  if (!id) return;
  await supabaseAdmin.from("agent_runs")
    .update({ status, completed_at: new Date().toISOString(), progress, ...extra })
    .eq("id", id);
}

/** Latest run per kind (for the page/queue to poll). Most-recent wins per kind. */
export async function latestRuns(kinds: string[], limit = 40): Promise<Record<string, RunRow>> {
  await sweepOrphanedRuns(); // heal runs orphaned by a restart before the UI reads their status
  const { data } = await supabaseAdmin
    .from("agent_runs")
    .select("id,kind,status,progress,error,started_at,completed_at")
    .in("kind", kinds).order("started_at", { ascending: false }).limit(limit);
  const latest: Record<string, RunRow> = {};
  for (const r of (data ?? []) as RunRow[]) if (!latest[r.kind]) latest[r.kind] = r;
  return latest;
}
