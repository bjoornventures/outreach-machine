import { route, ok } from "@/lib/api";
import { loomsData, loomsPeople } from "@/lib/looms";

export const runtime = "nodejs";

/**
 * GET /api/looms: the one tab for everyone who pressed the button or said yes, both lists (4 Nov 2026, Adam: "go into one tab, see everyone who pressed the
 * button, basically all the Looms I need to send"). Three piles: record the Loom, send the page, follow up. Plus the numbers that decide whether the button works.
 */
// ?people=1: everyone on the Dream 100, for the box that adds someone who wrote back.
export const GET = route(async (req) => ok(new URL(req.url).searchParams.get("people") ? { people: await loomsPeople() } : await loomsData()));
