import { supabaseAdmin } from "@/lib/content/supabase";
import type { RunProgress } from "@/lib/content/supabase";

// ── the agent_runs seam (M5) ─────────────────────────────────────────────────────────────────
// The hub's `agent_runs` table predates this merge: its discriminator column is `kind`, it has no
// `client_id`, and the outreach autopilot has been writing to it for a year. Migration 0030
// deliberately leaves it alone, so the translation lives here instead of in the schema.
//
//   content `skill`      → `kind = "content:<skill>"`
//   content `account_id` → `args.account_id`
//
// The prefix is load-bearing twice over. It scopes the orphan sweep below — without it the sweep
// would mark every long-running OUTREACH run as failed on each dev-server restart, which is how
// you silently kill the email autopilot — and it keeps a content run named `research` from
// colliding with an outreach run of the same name in every "is one already running" guard.
export const KIND_PREFIX = "content:";
export const kindFor = (skill: string) => `${KIND_PREFIX}${skill}`;
export const skillOf = (kind: string) =>
  kind.startsWith(KIND_PREFIX) ? kind.slice(KIND_PREFIX.length) : kind;

/** Row as stored → row as every content component already expects to read it. */
export function toAgentRun(row: Record<string, unknown>): Record<string, unknown> {
  const args = (row.args ?? {}) as Record<string, unknown>;
  return { ...row, skill: skillOf(String(row.kind ?? "")), account_id: args.account_id ?? null };
}

// All agent work runs inside THIS Next server process, so a run row still marked
// "running" from before this process booted is provably dead (killed dev server,
// Mac sleep, crash). Those zombie rows used to spin in the Activity feed forever
// and keep buttons like Research's "Refresh all" disabled until a manual DB edit.
const BOOT_TIME = new Date().toISOString();
let sweptOrphans = false;

/**
 * One-shot per process: mark pre-boot "running" rows as error. Called from the
 * agent-runs GET (polled by every feed), so it runs shortly after any restart.
 * Edge case: an HMR reload of this module re-arms the sweep with a later BOOT_TIME,
 * which can transiently flag a genuinely-running job — harmless, since its own
 * finishRun overwrites the status when it completes.
 */
export async function sweepOrphanedRuns() {
  if (sweptOrphans) return;
  sweptOrphans = true;
  const { error } = await supabaseAdmin
    .from("agent_runs")
    .update({
      status: "error",
      error: "Interrupted — the server restarted while this was running. Start it again.",
      completed_at: new Date().toISOString(),
    })
    .eq("status", "running")
    .like("kind", `${KIND_PREFIX}%`)
    .lt("started_at", BOOT_TIME);
  if (error) sweptOrphans = false; // transient failure — retry on the next poll
}

/** Create an agent_run record and return its ID */
export async function startRun(skill: string, accountId: string | null, args?: Record<string, unknown>): Promise<string | null> {
  const base = {
    kind: kindFor(skill),
    // account_id rides in args because the hub's agent_runs has no such column and 0030 does
    // not add one. Every content read filters on `args->>account_id`.
    args: { ...(args ?? {}), account_id: accountId },
    status: "running" as const,
  };
  try {
    const { data, error } = await supabaseAdmin
      .from("agent_runs")
      .insert({ ...base, progress: {} })
      .select("id")
      .single();
    if (!error && data) return (data as { id: string }).id;
  } catch {}
  // Fallback for DBs where the `progress` column hasn't been migrated yet — still create
  // the run row so logging + the activity feed work (reload-rehydration needs the column).
  try {
    const { data } = await supabaseAdmin.from("agent_runs").insert(base).select("id").single();
    return (data as { id: string } | null)?.id ?? null;
  } catch { return null; }
}

/**
 * Persist live progress for an in-flight run so a navigation/reload can rehydrate it.
 * Merges the patch into the existing progress jsonb (read-modify-write — fine for the
 * low write rate of these jobs; keeps phase while only pct changes, etc.).
 */
export async function updateProgress(id: string | null, patch: RunProgress) {
  if (!id) return;
  try {
    const { data } = await supabaseAdmin.from("agent_runs").select("progress").eq("id", id).single();
    const prev = ((data as { progress: RunProgress | null } | null)?.progress) ?? {};
    const next = { ...prev, ...patch };
    if (typeof next.partialOutput === "string" && next.partialOutput.length > 5000) {
      next.partialOutput = next.partialOutput.slice(-5000);
    }
    await supabaseAdmin.from("agent_runs").update({ progress: next }).eq("id", id);
  } catch {}
}

/** Mark a run as done or errored */
export async function finishRun(id: string | null, status: "done" | "error", output?: string, error?: string) {
  if (!id) return;
  const base = {
    status,
    output: output?.slice(0, 5000) ?? null,
    error: error ?? null,
    completed_at: new Date().toISOString(),
  };
  try {
    const { error: upErr } = await supabaseAdmin
      .from("agent_runs")
      .update({ ...base, progress: { phase: status === "done" ? "Done" : "Failed", pct: 100 } })
      .eq("id", id);
    if (!upErr) return;
  } catch {}
  // Fallback without `progress` so the run still resolves on un-migrated DBs.
  try { await supabaseAdmin.from("agent_runs").update(base).eq("id", id); } catch {}
}
