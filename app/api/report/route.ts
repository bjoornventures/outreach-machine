import { route, ok, fail } from "@/lib/api";
import { loadReport } from "@/lib/moves";

export const runtime = "nodejs";

/**
 * GET /api/report?kind=morning|evening → { title, lines, push, moves_count }.
 * morning (08:00 Bali): today's moves, a line each. evening (20:00): what the machine did today (sent per platform, what didn't go out when the
 * sender's log can be read, replies and whether they're answered, calls booked) and the moves still open. Plain words; `push` fits a phone (≤ 180).
 */
export const GET = route(async (req) => {
  const kind = new URL(req.url).searchParams.get("kind");
  if (kind !== "morning" && kind !== "evening") return fail("kind must be morning or evening", 400);
  return ok(await loadReport(kind));
});
