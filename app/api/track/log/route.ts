import { route, ok, fail } from "@/lib/api";
import { workTouch } from "@/lib/touch-actions";
import { pauseContact, resumeContact, stopSequence, enrolPostLoom } from "@/lib/touches";
import { getContact, updateContact, markReplied, markBooked } from "@/lib/contacts";
import { ensureAccountForContact } from "@/lib/contact-accounts";
import { invalidateFunnel } from "@/lib/funnel";

export const runtime = "nodejs";

// POST /api/track/log { id, touchId?, action, days? }
//
// `id` is a CONTACT id now, not a lead id, and every action writes through lib/touches +
// lib/contacts. That is the whole point of the merge: before it, marking a follow-up sent here
// advanced a row in `leads` that nothing else in the system read, so the same work had to be
// done twice and Today's scoreboard never saw any of it. One action, one write, counted once.
//
// actions: "sent" | "replied" | "yes" | "no" | "booked" | "loom_sent" | "loom_followup"
//          | "loom_stop" | "snooze" | "save" | "resume" | "stop"
export const POST = route(async (req) => {
  const body = (await req.json().catch(() => ({}))) as {
    id?: string; touchId?: string; action?: string; days?: number;
  };
  const id = body.id;
  if (!id) return fail("id is required", 400);

  // Any of these changes a number the funnel caches for 60s. Dropping the cache here is what
  // stops the Send tab and Today reporting yesterday's figure straight after an action.
  const done = <T,>(v: T): T => { invalidateFunnel(); return v; };

  switch (body.action) {
    // ── working a step ───────────────────────────────────────────────────────
    case "sent":
    case "loom_followup": {
      // The touch id is required: "sent" means THIS step went out, and guessing which one from
      // the contact is how a follow-up gets logged against the banner it was following up on.
      if (!body.touchId) return fail("touchId is required to log a step as sent", 400);
      const { touch, next } = await workTouch(body.touchId, { status: "done" });
      return done(ok({ ok: true, touch, next }));
    }

    // ── the reply branch ─────────────────────────────────────────────────────
    case "replied":
      await markReplied(id);
      await stopSequence(id, "replied");
      return done(ok({ updated: true }));

    case "yes":
      // They answered and they are interested — the old `loom_queued` status. `reply_intent` is
      // what the Send-loom column keys off, so this is the field that moves the card.
      await markReplied(id, { intent: "interested" });
      await stopSequence(id, "replied");
      return done(ok({ updated: true }));

    case "loom_sent": {
      // The Loom is the biggest thing given away. Enrolling in the eight follow-ups is not
      // optional — before that sequence existed the funnel simply stopped here and the most
      // invested people in the pipeline went quiet by default.
      const now = new Date().toISOString();
      await updateContact(id, { loom_sent_at: now });
      await stopSequence(id, "replied");
      await enrolPostLoom(id, now);
      return done(ok({ updated: true }));
    }

    case "booked": {
      const contact = await getContact(id);
      if (!contact) return fail("not found", 404);
      await markBooked(id);
      await stopSequence(id, "booked");
      // An ACCOUNT IS EARNED BY BOOKING A CALL. Creating it here is what makes the next step —
      // call prep — one click away instead of a hunt through /prospects.
      const account = await ensureAccountForContact({ ...contact, status: "booked" }, {});
      return done(ok({ updated: true, accountId: account.accountId }));
    }

    case "no":
      await stopSequence(id, "no");
      await updateContact(id, { status: "disqualified", disqualified: true });
      return done(ok({ updated: true }));

    case "loom_stop":
    case "stop":
      // Give up, but say so. Silence is not an outcome — a conversation left running forever is
      // a slot that never frees up.
      await stopSequence(id, "no");
      await updateContact(id, { status: "completed" });
      return done(ok({ updated: true }));

    // ── parking ──────────────────────────────────────────────────────────────
    case "snooze": {
      const days = typeof body.days === "number" ? body.days : 14;
      const until = new Date(Date.now() + days * 86_400_000).toISOString();
      await pauseContact(id, "snoozed", until);
      return done(ok({ updated: true }));
    }
    case "save":
      await pauseContact(id, "saved");
      return done(ok({ updated: true }));
    case "resume": {
      // The clamp lives in resumeContact(): anything that went overdue while parked is pushed out
      // rather than fired on the next tick.
      const { flattened } = await resumeContact(id);
      return done(ok({ updated: true, flattened }));
    }

    default:
      return fail("unknown action", 400);
  }
});
