import { route, ok } from "@/lib/api";
import { supabaseAdmin } from "@/lib/supabase";
import { sweepOrphanedRuns } from "@/lib/runs";
import { LEAD_RUN_KINDS } from "@/lib/outreach-jobs";

export const runtime = "nodejs";

interface RunRow {
  id: string; kind: string; status: string;
  progress?: { done: number; total: number; label?: string; detail?: Record<string, number> };
  output?: string | null; error?: string | null;
  started_at?: string; completed_at?: string | null;
}

// GET /api/outreach/runs — the latest run per Leads run kind, for the page to poll.
//
// sweepOrphanedRuns() first, always. A run row still "running" from before this server booted is
// provably dead, and until it is swept the double-run guard refuses to start a new one — that
// orphaned-`running` state is what froze the bulk buttons the last time this broke.
export const GET = route(async () => {
  await sweepOrphanedRuns();
  const { data } = await supabaseAdmin
    .from("agent_runs")
    .select("id,kind,status,progress,output,error,started_at,completed_at")
    .in("kind", LEAD_RUN_KINDS as unknown as string[])
    .order("started_at", { ascending: false })
    .limit(30);

  const latest: Record<string, RunRow> = {};
  for (const r of (data ?? []) as RunRow[]) if (!latest[r.kind]) latest[r.kind] = r; // first = newest
  return ok({ ok: true, runs: latest });
});
