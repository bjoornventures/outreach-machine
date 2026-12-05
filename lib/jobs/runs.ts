import { db } from "@/lib/db";
import type { RunProgress } from "@/lib/tracking-types";

// All agent work runs inside THIS Next server process, so a run row still marked
// "running" from before this process booted is provably dead (killed dev server,
// Mac sleep, crash). Sweep those to error so the UI never spins forever.
const BOOT_TIME = new Date().toISOString();
let sweptOrphans = false;

export async function sweepOrphanedRuns() {
  if (sweptOrphans) return;
  sweptOrphans = true;
  const { error } = await db
    .from("tracking_runs")
    .update({
      status: "error",
      error: "Interrupted — the server restarted while this was running. Start it again.",
      completed_at: new Date().toISOString(),
    })
    .eq("status", "running")
    .lt("started_at", BOOT_TIME);
  if (error) sweptOrphans = false; // transient failure — retry on the next poll
}

/** Create an agent_run record and return its ID */
export async function startRun(
  skill: string,
  accountId: string | null,
  args?: Record<string, unknown>
): Promise<string | null> {
  try {
    const { data } = await db
      .from("tracking_runs")
      .insert({ skill, account_id: accountId, args: args ?? {}, status: "running", progress: {} })
      .select("id")
      .single();
    return (data as { id: string } | null)?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Live progress state, held in memory per run.
 *
 * This used to read the row back before every write. A job that emits a phase, a percentage and a
 * step list in the same tick then fired three overlapping read-modify-writes, all reading the same
 * "before" row — last write won and the other two keys vanished. That is exactly how a run ended up
 * persisted with a phase but no steps, so a reload mid-run rehydrated a card with nothing on it.
 *
 * The writer is always this process (the work runs here), so the authoritative merged state can
 * simply be kept here and written whole. Writes are chained per run id so they land in order.
 */
const progressState = new Map<string, RunProgress>();
const progressChain = new Map<string, Promise<void>>();

/** Persist live progress for an in-flight run so a navigation/reload can rehydrate it. */
export async function updateProgress(id: string | null, patch: RunProgress) {
  if (!id) return;
  const next = { ...(progressState.get(id) ?? {}), ...patch };
  if (typeof next.partialOutput === "string" && next.partialOutput.length > 5000) {
    next.partialOutput = next.partialOutput.slice(-5000);
  }
  progressState.set(id, next);

  const write = (progressChain.get(id) ?? Promise.resolve()).then(async () => {
    try { await db.from("tracking_runs").update({ progress: progressState.get(id) }).eq("id", id); }
    catch {}
  });
  progressChain.set(id, write);
  await write;
}

/** Mark a run as done or errored */
export async function finishRun(
  id: string | null,
  status: "done" | "error",
  output?: string,
  error?: string
) {
  if (!id) return;
  // Drain queued progress writes first — a late one landing after this would resurrect
  // "running" progress on a row that is already done.
  try { await progressChain.get(id); } catch {}
  try {
    await db
      .from("tracking_runs")
      .update({
        status,
        output: output?.slice(0, 20000) ?? null,
        error: error ?? null,
        completed_at: new Date().toISOString(),
        // Keep the step list on a finished run — which step failed is the useful part of an error.
        progress: {
          ...(progressState.get(id) ?? {}),
          phase: status === "done" ? "Done" : "Failed",
          pct: 100,
          partialOutput: undefined,
        },
      })
      .eq("id", id);
  } catch {}
  progressState.delete(id);
  progressChain.delete(id);
}
