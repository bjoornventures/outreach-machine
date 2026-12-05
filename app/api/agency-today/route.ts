import { route, ok } from "@/lib/api";
import { buildAgencyToday } from "@/lib/agency-today";
import { scanMeetings } from "@/lib/meetings/scan";
import { matchUnmatched } from "@/lib/meetings/match";
import { isHosted } from "@/lib/runtime";

export const runtime = "nodejs";

/**
 * GET /api/agency-today — commitments, work in flight, and the per-client roll-up.
 *
 * Split from /api/brief on purpose. The brief is the outreach lane and is cached behind
 * getFunnel(); this is client work and must be live, because a to-do ticked thirty seconds ago
 * has to be gone on the next load or the list stops being trusted.
 *
 * Runs the free half of the sweep first (filesystem scan + matcher, no AI) so a call Fathom
 * synced an hour ago is already attached to its account. Failing that must never take the page
 * down — every count below is still correct without it.
 */
export const GET = route(async () => {
  // The vault scan is worker-only; the hosted hub reads what the last worker tick left in the DB.
  if (!isHosted()) {
    try { await scanMeetings(); await matchUnmatched(); } catch { /* the roll-up is still valid */ }
  }
  return ok(await buildAgencyToday());
});
