import { route, ok, fail } from "@/lib/api";
import { updateContact, promoteToHighValue } from "@/lib/contacts";
import { stopSequence } from "@/lib/touches";
import { contactsByIds } from "@/lib/lead-stages";

export const runtime = "nodejs";
export const maxDuration = 300;

const ACTIONS = ["disqualify", "promote", "restore"] as const;
type BulkAction = (typeof ACTIONS)[number];

interface Body { ids?: string[]; action?: BulkAction }

// POST /api/outreach/bulk { ids, action }
//
// SEQUENTIAL WRITES, and this is not a style choice.
//
// Firing these as a Promise.all is a documented past failure against this table: promoteToHighValue()
// reads the contact, writes the tier and then materialises a plan, and concurrent writers
// interleaved those steps into duplicate touch rows for the same person. One at a time is slow in
// the abstract and instant in practice — this runs over a checkbox selection, not over 1,400 rows.
//
// Per-id failures are collected, never thrown: one contact that has been deleted underneath the
// page must not cost the other forty-nine their disqualification.
export const POST = route(async (req) => {
  const body = (await req.json().catch(() => ({}))) as Body;
  const ids = [...new Set(body.ids ?? [])].filter(Boolean);
  const action = body.action;

  if (!action || !ACTIONS.includes(action)) return fail(`unknown action: ${action}`, 400);
  if (!ids.length) return fail("no ids", 400);
  if (ids.length > 500) return fail("too many ids in one call (max 500)", 400);

  // `restore` needs to know whether each contact was already scored, so it can put them back at
  // the right point in the funnel rather than resetting everyone to "new".
  const existing = action === "restore" ? await contactsByIds(ids) : [];
  const scoredIds = new Set(existing.filter((c) => c.score !== null).map((c) => c.id));

  let done = 0;
  const errors: { id: string; error: string }[] = [];

  for (const id of ids) {
    try {
      if (action === "promote") {
        // The LANE, not the fit grade. promoteToHighValue also materialises the high-value plan.
        await promoteToHighValue(id);
      } else if (action === "disqualify") {
        // Exactly what PATCH /contacts/<id> {action:"stop"} does, in the same order — the two
        // paths must not diverge, or a lead dropped from the table ends up in a different state
        // from one dropped from its own row.
        //
        // Killing the pending touches FIRST matters. `status:'disqualified'` is in
        // CLOSED_CONTACT_STATUSES so the queue stops showing them, but the touch rows survive
        // that write untouched, and any runner that reads `touches` directly would keep working
        // a person nobody meant to contact again.
        await stopSequence(id, "no");
        // Both columns: `status` is what every sequence and funnel count keys off, `disqualified`
        // is what the scoring rubric writes and reads. Setting only one leaves the person
        // half-dead — visible in one view, gone in the other.
        await updateContact(id, { status: "disqualified", disqualified: true });
      } else {
        // Undo of an accidental disqualification: puts them back at the point in the funnel their
        // data says they reached. It deliberately does NOT un-skip the touches stopSequence()
        // killed — silently re-arming a cadence that was explicitly stopped is how someone gets
        // messaged twice. They re-enter as a lead; the plan re-materialises when they are worked.
        await updateContact(id, {
          status: scoredIds.has(id) ? "scored" : "new",
          disqualified: false,
        });
      }
      done++;
    } catch (e) {
      errors.push({ id, error: e instanceof Error ? e.message : String(e) });
    }
  }

  return ok({ ok: true, action, requested: ids.length, done, errors });
});
