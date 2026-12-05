import { route, ok } from "@/lib/api";
import { supabaseAdmin } from "@/lib/supabase";

export const runtime = "nodejs";

/**
 * Is the Mac worker alive? The hosted hub cannot see launchd, so it reads the trace the worker
 * leaves in the database: the newest agent_runs row of any kind. The sidebar's sync dot is this.
 *   fresh  < 2 h   green
 *   stale  < 26 h  amber (one missed day, e.g. the Mac was asleep)
 *   dead   older   red
 */
export const GET = route(async () => {
  const { data } = await supabaseAdmin
    .from("agent_runs").select("kind,started_at,status")
    .order("started_at", { ascending: false }).limit(1);
  const last = data?.[0] as { kind: string; started_at: string; status: string } | undefined;
  const ageMs = last ? Date.now() - new Date(last.started_at).getTime() : null;
  const state = ageMs === null ? "unknown" : ageMs < 2 * 3600e3 ? "fresh" : ageMs < 26 * 3600e3 ? "stale" : "dead";
  return ok({ state, lastKind: last?.kind ?? null, lastAt: last?.started_at ?? null, lastStatus: last?.status ?? null });
});
