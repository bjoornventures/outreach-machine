import { route, ok, fail } from "@/lib/api";
import { addReminder, completeTouch } from "@/lib/people";
export const runtime = "nodejs";
const idOf = (req: Request) => new URL(req.url).pathname.match(/\/api\/people\/([0-9a-f-]{36})/i)?.[1] ?? null;

/** POST /api/people/:id/reminder { due_at, label, channel? } */
export const POST = route(async (req) => {
  const id = idOf(req);
  if (!id) return fail("bad id", 400);
  const b = await req.json().catch(() => null) as { due_at?: string; label?: string; channel?: string } | null;
  if (!b?.due_at || Number.isNaN(Date.parse(b.due_at))) return fail("a due date is required", 400);
  return ok(await addReminder(id, { due_at: new Date(b.due_at).toISOString(), label: b.label ?? "Follow up", channel: b.channel }));
});

/** PATCH /api/people/:id/reminder { touchId, outcome? } → marks it done */
export const PATCH = route(async (req) => {
  const b = await req.json().catch(() => null) as { touchId?: string; outcome?: string } | null;
  if (!b?.touchId) return fail("touchId required", 400);
  await completeTouch(b.touchId, b.outcome);
  return ok({ ok: true });
});
