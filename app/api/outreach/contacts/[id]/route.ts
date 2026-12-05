import { route, ok, fail } from "@/lib/api";
import { getContact, updateContact, promoteToHighValue, resolveLinkedIn, resolveInstagram } from "@/lib/contacts";
import { listTouches, pauseContact, resumeContact, stopSequence, enrolPostLoom } from "@/lib/touches";
import { ensureAccountForContact } from "@/lib/contact-accounts";
import type { Contact, ContactHold } from "@/lib/types";

export const runtime = "nodejs";

function idFrom(url: string): string | null {
  return new URL(url).pathname.split("/").filter(Boolean).pop() ?? null;
}

export const GET = route(async (req) => {
  const id = idFrom(req.url);
  if (!id) return fail("missing id", 400);
  const contact = await getContact(id);
  if (!contact) return fail("not found", 404);
  return ok({ ok: true, contact, touches: await listTouches(id) });
});

// PATCH /api/outreach/contacts/<id>
// Field edits, plus the named actions that have side effects beyond a column write.
export const PATCH = route(async (req) => {
  const id = idFrom(req.url);
  if (!id) return fail("missing id", 400);

  const body = (await req.json().catch(() => ({}))) as
    Partial<Contact> & { action?: string; hold?: ContactHold | null; until?: string | null };

  switch (body.action) {
    case "promote":
      return ok({ ok: true, contact: await promoteToHighValue(id) });
    case "pause":
      await pauseContact(id, body.hold ?? "paused", body.until ?? null);
      return ok({ ok: true, contact: await getContact(id) });
    case "resume": {
      // The clamp lives in resumeContact(): anything that went overdue while parked is pushed
      // out rather than fired on the next tick.
      const { flattened } = await resumeContact(id);
      return ok({ ok: true, contact: await getContact(id), flattened });
    }
    case "loom_sent": {
      // The Loom is the biggest thing given away — a personal breakdown of their business.
      // Before the post-Loom sequence existed the funnel simply STOPPED here, so the most
      // invested people in the pipeline went quiet by default. Enrolling is not optional.
      const now = new Date().toISOString();
      await updateContact(id, { loom_url: body.loom_url ?? null, loom_sent_at: now });
      await enrolPostLoom(id, now);
      return ok({ ok: true, contact: await getContact(id) });
    }
    case "booked": {
      // An ACCOUNT IS EARNED BY BOOKING A CALL, never by interest alone — one sweep that
      // promoted everyone who looked warm created 514 spurious accounts and 514 vault folders.
      const contact = await getContact(id);
      if (!contact) return fail("not found", 404);
      await updateContact(id, { status: "booked", booked_at: new Date().toISOString() });
      await stopSequence(id, "booked");
      const promoted = await ensureAccountForContact(
        { ...contact, status: "booked" },
        { callAt: (body as { call_at?: string }).call_at ?? null }
      );
      return ok({ ok: true, contact: await getContact(id), account: promoted });
    }
    case "stop":
      await stopSequence(id, "no");
      await updateContact(id, { status: "disqualified", disqualified: true });
      return ok({ ok: true, contact: await getContact(id) });
    case "resolve_linkedin": {
      const r = await resolveLinkedIn(id);
      return ok({ ok: true, resolved: r.ok, url: r.url, contact: await getContact(id) });
    }
    case "resolve_instagram": {
      const r = await resolveInstagram(id);
      return ok({ ok: true, resolved: r.ok, handle: r.handle, contact: await getContact(id) });
    }
  }

  // Plain field edit. `action` is stripped so it can never be written as a column.
  const { action: _a, until: _u, ...patch } = body;
  void _a; void _u;
  return ok({ ok: true, contact: await updateContact(id, patch) });
});
