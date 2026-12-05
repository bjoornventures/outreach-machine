// The side effects of working a touch, in ONE place.
//
// WHY THIS FILE EXISTS
//
// lib/touches.ts owns the mark-as-sent write itself (completeTouch), and it is deliberately dumb:
// it flips a row and returns it. Everything that must ALSO happen when a step is worked — anchor
// the plan if this was the first thing ever sent, date the next step, unblock the DM when a
// connect comes back accepted, enrol the post-Loom sequence — lived inside
// app/api/outreach/touches/[id]/route.ts, i.e. inside an HTTP handler.
//
// That was fine while one page could work a touch. It stopped being fine the moment /track was
// merged onto this model: the LinkedIn follow-up board is where most manual steps are actually
// worked, and it needs the identical behaviour. Copying twenty lines of side effects into a second
// route is how the four contradictory mark-as-sent endpoints happened the first time — one of them
// idempotent, one deliberately not, and a real person messaged twice as a result.
//
// So: routes parse HTTP, this module decides what working a step MEANS.

import { completeTouch, anchorPlan, scheduleNextStep, enrolPostLoom, stopSequence } from "@/lib/touches";
import { getContact, updateContact, markReplied, markBooked } from "@/lib/contacts";
import type { Touch, TouchStatus } from "@/lib/types";

export interface WorkTouchResult {
  touch: Touch;
  /** The step that just became due, when completing this one scheduled one. */
  next: Touch | null;
}

/**
 * Work a touch and run every consequence of having worked it.
 *
 * `status` is normally "done". "pending" is accepted so a mis-click can be undone — completeTouch
 * refuses that for a touch that has already put mail on the wire, which is the interlock that
 * stops an undo turning into a second send.
 */
export async function workTouch(
  id: string,
  opts: { status?: TouchStatus; outcome?: string | null; note?: string | null } = {}
): Promise<WorkTouchResult> {
  const status = opts.status ?? "done";
  const touch = await completeTouch(id, {
    status,
    outcome: opts.outcome?.trim() || null,
    note: opts.note?.trim() || null,
  });

  let next: Touch | null = null;

  if (status === "done") {
    const contact = await getContact(touch.contact_id);
    if (contact) {
      const now = new Date().toISOString();
      await updateContact(contact.id, { last_outbound_at: now });

      // The first manual touch going out anchors the rest of the plan, exactly as the first auto
      // email does — otherwise a LinkedIn-first contact never gets due dates at all.
      if (!contact.last_outbound_at) await anchorPlan(contact.id, now);

      // And for everyone else, date the NEXT step now that this one is behind them. Without this
      // the cadence stalls silently: the following step stays undated, an undated touch can never
      // come due, and the person falls out of the queue with nothing saying why. This is the exact
      // failure the /track merge had to repair for 145 people by hand.
      next = await scheduleNextStep(touch.contact_id, touch.seq, touch.sequence_key);

      // A connect that came back accepted is what unblocks the DM step.
      if (touch.channel === "linkedin_connect" && opts.outcome === "accepted") {
        await updateContact(contact.id, { linkedin_status: "connected" });
      }
    }
  }

  // Outcomes that end the sequence. A reply is the most common one, and chasing someone who has
  // already answered is the fastest way to lose them.
  if (opts.outcome === "replied") {
    await markReplied(touch.contact_id);
    await stopSequence(touch.contact_id, "replied");
  } else if (opts.outcome === "booked") {
    await markBooked(touch.contact_id);
    await stopSequence(touch.contact_id, "booked");
  } else if (opts.outcome === "loom_sent") {
    // The Loom is the biggest thing given away. Before the post-Loom sequence existed the funnel
    // simply stopped here and the most invested people in the pipeline went quiet by default.
    const now = new Date().toISOString();
    await updateContact(touch.contact_id, { loom_sent_at: now });
    await enrolPostLoom(touch.contact_id, now);
  }

  return { touch, next };
}
