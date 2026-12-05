import { route, ok } from "@/lib/api";
import { getFunnel } from "@/lib/funnel";

export const runtime = "nodejs";

// GET /api/outreach/funnel — every stage, with the action that moves people out of it.
//
// Cached for 60s. `?force=1` after an action that changed the numbers, so a fresh read is a
// deliberate choice rather than the default cost of opening a tab.
export const GET = route(async (req) => {
  const force = new URL(req.url).searchParams.get("force") === "1";
  return ok({ ok: true, funnel: await getFunnel({ force }) });
});
