import { route, ok } from "@/lib/api";
import { buildTrackBoard } from "@/lib/track-board";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

// GET /api/track[?archive=1] — the LinkedIn follow-up board.
//
// MERGED ONTO contacts + touches (2026-08-24). This used to read the legacy `leads` table, which
// meant the board Adam works every day and the model everything else reads were two separate
// records of the same people with nothing joining them. 145 follow-ups were due here and Today
// could not see one of them, because Today reads dueTouches() and those people had no dated touch.
//
// The RESPONSE SHAPE is deliberately close to what this endpoint served before: /track's interface
// is better for the work than a flat queue, so the interface stayed and only the source moved. The
// board itself lives in lib/track-board.ts — the column rules are data logic, not HTTP.
//
// `archive=1` additionally materialises the four archive lists. The default read does not: "no
// reply, ran out" alone is 266 people, and paying for them on every render of a section that is
// collapsed by default is the kind of read that cost 20MB a page load once.
export const GET = route(async (req) => {
  const archive = new URL(req.url).searchParams.get("archive") === "1";
  return ok(await buildTrackBoard({ archive }));
});

// POST /api/track — legacy LinkedIn inbox sync. GONE, not dormant.
//
// This read Adam's LinkedIn inbox through the headless MCP browser, which loads a full profile
// page per conversation — the scraping behaviour that restricted the account four times. The code
// was deleted rather than disabled, because dormant code gets switched back on. Replies are read
// by hand and moved on the board; acceptance comes from the Connections.csv import, which costs
// one page load and touches no session.
