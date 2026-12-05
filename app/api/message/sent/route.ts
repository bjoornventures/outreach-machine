import { route, ok, fail } from "@/lib/api";
import { logMessageSent, dmsToday, dmsPerDay, getLead } from "@/lib/leads";

export const runtime = "nodejs";

// GET /api/message/sent — how many FIRST DMs went out today, plus the last 7 local days.
// Counted from dm_sent events (not lead rows), so leads that later reply or get archived
// still count on the day they were messaged.
export const GET = route(async () => {
  const [today, days] = await Promise.all([dmsToday(), dmsPerDay(7)]);
  return ok({ today, days });
});

// POST /api/message/sent { id } — Adam sent the banner + DM BY HAND; record it. This flips the lead
// to message_sent, starts the follow-up cadence (message_count=1, next_followup_at=+first gap) and
// logs the dm_sent event, exactly as the old automated send did — just triggered by his manual ✓.
//
// IDEMPOTENT. This button means "the FIRST DM went out", so pressing it twice for the same lead must
// be a no-op. It wasn't: a second press ran logMessageSent again, which bumped message_count to 2,
// logged a `follow_up_sent` event for a follow-up that never happened, and jumped next_followup_at to
// the SECOND gap — so that lead's cadence silently skipped a touch. Real follow-ups are logged from
// the Track tab (/api/track/log), which still increments normally.
export const POST = route(async (req) => {
  const { id } = (await req.json().catch(() => ({}))) as { id?: string };
  if (!id) return fail("id required", 400);
  const lead = await getLead(id);
  if (!lead) return fail("contact not found", 404);
  if ((lead.message_count ?? 0) > 0 || lead.status === "message_sent") {
    return ok({ ok: true, alreadySent: true });
  }
  await logMessageSent(id);
  return ok({ ok: true });
});
