import { route, ok, fail } from "@/lib/api";
import { getLead, setStatus } from "@/lib/leads";

export const runtime = "nodejs";

// POST /api/leads/disqualify { id, disqualified } — manually move a lead to the DQ bucket (sinks it
// to the bottom of the Score list) or restore it.
export const POST = route(async (req) => {
  const body = (await req.json().catch(() => ({}))) as { id?: string; disqualified?: boolean };
  if (!body.id) return fail("id is required", 400);
  if (body.disqualified === false) {
    // Restore. A lead that was already messaged must NOT be rewound to "scored" — that re-enters it
    // into Generate → Send and DMs the person a second time. Send it back to message_sent instead;
    // only a never-messaged lead returns to the scored pool.
    const lead = await getLead(body.id);
    const restored = lead && (lead.message_count ?? 0) > 0 ? "message_sent" : "scored";
    await setStatus(body.id, restored);
  } else {
    await setStatus(body.id, "disqualified");
  }
  return ok({ updated: true });
});
