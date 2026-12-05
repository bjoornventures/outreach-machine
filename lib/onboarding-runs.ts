import { bjoornDb } from "@/lib/db";

// Onboarding brand-asset generation writes its run bookkeeping to the hub's
// `agent_runs` (moved from the old BV Dashboard project 7 Nov 2026: the skill goes in `kind`). (The onboarding UI reconstructs progress from the
// filesystem via /api/onboarding/assets, so this row is bookkeeping only.)
export async function startRun(
  skill: string,
  clientId: string | null,
  args?: Record<string, unknown>
): Promise<string | null> {
  try {
    const { data } = await bjoornDb
      .from("agent_runs")
      .insert({ kind: skill, client_id: clientId, args: args ?? {}, status: "running", progress: {} })
      .select("id")
      .single();
    return (data as { id: string } | null)?.id ?? null;
  } catch {
    return null;
  }
}

export async function finishRun(
  id: string | null,
  status: "done" | "error",
  output?: string,
  error?: string
) {
  if (!id) return;
  try {
    await bjoornDb
      .from("agent_runs")
      .update({
        status,
        output: output?.slice(0, 20000) ?? null,
        error: error ?? null,
        completed_at: new Date().toISOString(),
      })
      .eq("id", id);
  } catch {}
}
