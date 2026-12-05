import { route, ok } from "@/lib/api";
import { loomLane } from "@/lib/followups";

export const runtime = "nodejs";

/**
 * GET /api/followups — the Loom lane for the follow-ups screen.
 *
 * The WhatsApp half of that screen is /api/whatsapp; the two stay separate because they are two
 * different nurtures on two different cadences, and merging them would mean one endpoint that has
 * to be re-read whenever either of them changes. Thrown errors are handled by route().
 */
export const GET = route(async () => {
  const people = await loomLane();
  const now = new Date().toISOString();
  return ok({
    count: people.length,
    due: people.filter((p) => p.next_at !== null && p.next_at <= now).length,
    // Sequence spent, or never scheduled. Either way nothing will ever bring them back on its
    // own, which is exactly the group that used to disappear.
    exhausted: people.filter((p) => p.exhausted).length,
    people,
  });
});
