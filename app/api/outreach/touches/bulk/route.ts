import { route, ok, fail } from "@/lib/api";
import { completeTouch, scheduleNextStep } from "@/lib/touches";
import type { TouchStatus } from "@/lib/types";

export const runtime = "nodejs";

// POST /api/outreach/touches/bulk  { ids: string[], status, outcome? }
//
// "Mark all sent" after a batch of connects done by hand.
//
// Writes are SEQUENTIAL, not Promise.all. Firing parallel writes at this table is a
// documented past bug on the /track board — the concurrent updates raced and the board came
// back showing stale counts. A bulk action over a few dozen rows does not need the speed.
export const POST = route(async (req) => {
  const body = (await req.json().catch(() => ({}))) as {
    ids?: string[]; status?: string; outcome?: string | null;
  };
  const ids = (body.ids ?? []).filter((s): s is string => typeof s === "string" && !!s);
  if (!ids.length) return fail("no ids", 400);

  const status = (body.status ?? "done") as TouchStatus;
  let updated = 0;
  const errors: string[] = [];
  for (const id of ids) {
    try {
      const touch = await completeTouch(id, { status, outcome: body.outcome?.trim() || null });
      // ⚠ THE NEXT STEP MUST BE DATED HERE TOO.
      //
      // The single-touch endpoint does this; this one did not, and "Mark all sent" after a batch
      // of hand-worked connects is exactly the path a whole morning's work goes through. Without
      // it the following step stays undated, an undated touch can never come due, and every
      // contact cleared in bulk silently drops out of the cadence with nothing saying why.
      if (status === "done") await scheduleNextStep(touch.contact_id, touch.seq, touch.sequence_key);
      updated += 1;
    } catch (e) {
      errors.push(`${id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return ok({ ok: errors.length === 0, updated, errors });
});
