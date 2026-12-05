import { route, ok, fail } from "@/lib/api";
import { workTouch } from "@/lib/touch-actions";
import type { TouchStatus } from "@/lib/types";

export const runtime = "nodejs";

const STATUSES: TouchStatus[] = ["pending", "claimed", "done", "skipped", "failed"];

// POST /api/outreach/touches/<id>  { status, outcome?, note? }
//
// THE one mark-as-sent. It replaces four endpoints that disagreed with each other:
// /api/message/sent (idempotent by design, after a double-send reached a real person),
// /api/track/log (deliberately NOT idempotent), /api/leads/status with fromStatus, and
// /api/brands/touches/[id]. One path, one meaning.
//
// The side effects moved to lib/touch-actions.ts when /track was merged onto this model: the
// LinkedIn board works most of the manual touches in the system and needs identical behaviour,
// and a second copy of "what working a step means" is precisely how the four contradictory
// endpoints happened the first time.
//
// `pending` is accepted so a mis-click can be undone — it clears completed_at.
export const POST = route(async (req) => {
  const id = new URL(req.url).pathname.split("/").filter(Boolean).pop();
  if (!id) return fail("missing id", 400);

  const body = (await req.json().catch(() => ({}))) as {
    status?: string; outcome?: string | null; note?: string | null;
  };
  const status = body.status as TouchStatus | undefined;
  if (!status || !STATUSES.includes(status)) return fail("invalid status", 400);

  const { touch } = await workTouch(id, { status, outcome: body.outcome, note: body.note });
  return ok({ ok: true, touch });
});
