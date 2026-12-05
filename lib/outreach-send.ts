// The send lane. One path from "this touch is due" to "this message went out".
//
// Before this file the same job was done in lib/email-pipeline.ts sendEmailBatch(), which
// selected rows, sent, and then wrote the result — with nothing holding the row in between.
// Two concurrent runners (the launchd cron firing while Adam presses "Run today's email",
// which is exactly how the schedule and the button are designed to coexist) could both select
// the same prospect. That is the shape of the double-send that reached a real person.
//
// The fix is three interlocks, deliberately redundant, because the failure mode is emailing a
// human twice and there is no undo:
//
//   1. claimTouch()  — a conditional UPDATE ... WHERE status='pending'. Exactly one caller
//                      wins. Taken BEFORE any network I/O.
//   2. messages_touch_once_idx — a partial unique index. Even if a claim were somehow bypassed,
//                      a second successful outbound row for the same touch cannot be inserted.
//   3. releaseTouch() — on failure, refuses to put a touch back to `pending` if a successful
//                      outbound already exists for it. A send that landed but failed its
//                      bookkeeping completes; it never re-queues.
//   4. the `onTheWire` flag — interlock 3 keys off the messages ROW, and the one failure that
//                      reaches the catch block is the row failing to insert. Anything that throws
//                      after sendEmail() reported success completes the touch instead of
//                      releasing it, whether or not the row made it.
//   5. completeTouch() — refuses to move a touch that already has a sent outbound back to
//                      `pending`, so the "undo a mis-click" path cannot re-arm a delivered send.
//
// Only email sends here. LinkedIn and Instagram touches are manual by policy and never enter
// this lane — see the channel-policy note at the top of lib/sequence-plan.ts.

import { db } from "@/lib/db";
import {
  sendEmail, getMailbox, mailboxCapacities, pickMailboxForNewThread,
  type MailboxCapacity,
} from "@/lib/email-send";
import { claimTouch, releaseTouch, completeTouch, dueTouches, anchorPlan } from "@/lib/touches";
import { getContact, updateContact, isSuppressed } from "@/lib/contacts";
import { renderTemplate, type CopyContext } from "@/lib/copy/index";
import { emailSteps, firstEmailKeys, isColdSequence, type SequenceKey } from "@/lib/sequence-plan";
// The daily first-touch budget. Defined with the other send budgets; enforced HERE, because this
// is the lane that sends — see the cap in sendDueTouches().
import { DAILY_NEW_BUDGET } from "@/lib/email-pipeline";
import type { Contact, DueTouch } from "@/lib/types";
import type { EmailMailbox } from "@/lib/email";

/** Gap between consecutive sends. Overridable so a warm-up week can be paced harder. */
const SEND_GAP_MS = Number(process.env.EMAIL_SEND_GAP_MS ?? 45_000);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface SendOutcome {
  touchId: string;
  contactId: string;
  ok: boolean;
  skipped?: string;
  error?: string;
  bounced?: boolean;
}

export interface SendBatchResult {
  attempted: number;
  sent: number;
  failed: number;
  bounced: number;
  skipped: number;
  outcomes: SendOutcome[];
  capacityExhausted: boolean;
}

/**
 * The pre-written email for this step, if generation produced one.
 *
 * `generated.steps` is 0-indexed by EMAIL STEP within the contact's own plan, NEVER by plan seq.
 * Under the LinkedIn-first order the standard plan's emails are seq 4, 5 and 6 (observation,
 * proof, close) → steps[0..2] and the high-value plan's are seq 6 and 8 → steps[0..1]; before the
 * reorder they were 1, 2, 6 and 4, 8. Those numbers moved, the mapping did not have to, because
 * it is derived from the plan below rather than written down. Getting it wrong sends the closing
 * email as the opener, or — as it did — never sends the high-value tier at all.
 *
 * Returns null for any cadence that is not a COLD one. post_loom follow-ups are not written by
 * the cold generator; their copy is lib/copy/loom.ts, resolved from template_key.
 */
function writtenStep(
  c: Contact, seq: number, sequenceKey: string, templateKey: string | null
): { subject: string | null; body: string; warnings: string[] } | null {
  // ⚠ `generated.steps` is the COLD sequence written for this person. It belongs to the cold
  // cadences and to nothing else. Mapping it onto post_loom by position sent loom follow-up 1 as
  // the cold opener — the observation email, to somebody who had already replied AND been sent a
  // personal Loom. Proven against the live database on 2026-08-23.
  if (!isColdSequence(sequenceKey)) return null;

  const gen = c.generated as { steps?: { subject?: string; body?: string }[] } | null;
  const steps = gen?.steps;
  if (!Array.isArray(steps) || !steps.length) return null;

  // The index is the position of this step among the PLAN's email steps — derived, never
  // hard-coded. The old literal map (1→0, 2→1, 5→2) was the standard plan's seq numbers, so the
  // high-value plan (whose emails are seq 4 and 8) fell through to `null` and deferred itself a
  // day, every day, forever: the entire high-value tier could never send.
  //
  // ⚠ MATCHED ON template_key, NOT seq — the rule this file's plan header states, and this was
  // the last place still breaking it. Deriving the index from the plan fixed WHICH numbers we
  // compare against but not WHAT we compare: rows already in the database were materialised
  // under the old email-first plan, where email_observation is seq 1, while emailSteps() now
  // returns the LinkedIn-first seqs 4/5/6. So `s.seq === seq` missed on every existing contact,
  // every email deferred itself a day, and the dashboard read "0 sent today" no matter how much
  // copy had been written. template_key survives renumbering; seq never did.
  const plan = emailSteps(sequenceKey as SequenceKey);
  const index = templateKey
    ? plan.findIndex((s) => s.template_key === templateKey)
    : plan.findIndex((s) => s.seq === seq);
  if (index < 0) return null;
  const step = steps[index];
  if (!step?.body?.trim()) return null;
  return {
    // Only the first email starts a thread and needs its own subject; the rest thread onto it.
    subject: index === 0 ? step.subject?.trim() || null : null,
    body: step.body.trim(),
    warnings: [],
  };
}

function copyContextFor(c: Contact): CopyContext {
  const gen = (c.generated ?? {}) as Record<string, unknown>;
  return {
    full_name: c.full_name,
    first_name: c.first_name,
    company: c.company,
    language: (c.language ?? "en") as "sv" | "en",
    website: c.website,
    loom_url: c.loom_url,
    value_snippet: typeof gen.value_snippet === "string" ? gen.value_snippet : null,
    asset_url: typeof (c.prep as Record<string, unknown>)?.asset_url === "string"
      ? String((c.prep as Record<string, unknown>).asset_url) : null,
    signals: c.signals,
    registry: c.registry,
  };
}

/**
 * Which mailbox owns this send.
 *
 * A follow-up MUST reuse the contact's assigned mailbox — a person emailed from two different
 * inboxes reads as a mailing list and breaks the thread. Only a genuinely new thread picks a
 * mailbox, and it picks the least-loaded one so warm-up capacity spreads evenly.
 */
async function mailboxFor(
  c: Contact, isFirstTouch: boolean, caps: MailboxCapacity[]
): Promise<{ mailbox: EmailMailbox; cap: MailboxCapacity } | null> {
  if (c.assigned_mailbox_id && !isFirstTouch) {
    const m = await getMailbox(c.assigned_mailbox_id);
    if (!m) return null;
    const cap = caps.find((x) => x.mailbox.id === m.id);
    // A follow-up on a mailbox that is out of capacity waits for tomorrow rather than
    // switching inboxes — continuity beats punctuality here.
    if (!cap || cap.remaining <= 0) return null;
    return { mailbox: m, cap };
  }
  const picked = await pickMailboxForNewThread(caps);
  return picked ? { mailbox: picked.mailbox, cap: picked } : null;
}

/**
 * Send one due email touch. Returns without sending — and without consuming the touch —
 * whenever anything is off, because a skipped send is always cheaper than a wrong one.
 */
export async function sendOneTouch(
  touch: DueTouch, caps: MailboxCapacity[]
): Promise<SendOutcome> {
  const base = { touchId: touch.id, contactId: touch.contact_id };

  if (touch.channel !== "email") {
    return { ...base, ok: false, skipped: "not an email touch — manual channels never auto-send" };
  }
  const c = await getContact(touch.contact_id);
  if (!c) return { ...base, ok: false, skipped: "contact vanished" };
  if (c.hold) return { ...base, ok: false, skipped: `held (${c.hold})` };
  if (!c.email) return { ...base, ok: false, skipped: "no email address" };

  // Re-checked at send time as well as at materialise time: an address can be suppressed by a
  // bounce that arrived after the plan was built.
  if (await isSuppressed(c.email)) {
    await completeTouch(touch.id, { status: "skipped", outcome: "suppressed" });
    await updateContact(c.id, { status: "unsubscribed", email_status: "unsub" });
    return { ...base, ok: false, skipped: "suppressed address" };
  }

  const isFirst = !c.thread_message_id;
  const chosen = await mailboxFor(c, isFirst, caps);
  if (!chosen) return { ...base, ok: false, skipped: "no mailbox capacity" };

  // ⚠ PREFER THE EMAIL THAT WAS ACTUALLY WRITTEN FOR THIS PERSON.
  //
  // Generation produces a full per-prospect sequence — subject and body, matched to a chosen
  // angle — and stores it in contacts.generated.steps. This lane used to ignore all of it and
  // render a generic template around `value_snippet`, which is the SECOND paragraph of that
  // email, not its opener. The result read as a fragment: a subject the body never answered,
  // followed by a sentence starting "And you never found out why" with nothing before it.
  //
  // The templates stay as the fallback for anything with no written copy (and for the LinkedIn
  // and Instagram steps, which are templated by design).
  // ⚠ A FIRST COLD EMAIL IS NEVER SENT FROM THE GENERIC TEMPLATE.
  //
  // The templates are a safety net, and they are the right thing for LinkedIn and Instagram —
  // those are deliberately identical for everyone and sent by hand. For email they are not:
  // rendered without a written step they produce a generic subject over a `value_snippet`
  // that is the SECOND paragraph of an email whose first paragraph does not exist, which reads
  // as a fragment.
  //
  // Copy is written by the generate step, but a touch can come DUE before generation reaches
  // it — which is exactly what a scheduled run found: seven A-tier contacts due to send with no
  // written email between them. Rather than mail them something worse than nothing, hold this
  // one and let generation catch up.
  //
  // ⚠ HELD, NOT DEFERRED. `due_at` IS LEFT ALONE — same rule as the daily-cap skip below, and
  // for the same reason.
  //
  // This used to push due_at a full day. That is what a run does with the day's batch: the early
  // send (step 4) runs BEFORE generate, so every first touch whose copy was not written yet got
  // dated +24h — and the generate step's urgent branch only looks at touches that are DUE, so
  // the people it was supposed to rescue had just been dated out of its own query. Generation
  // wrote copy for somebody else, step 6 found nothing new due, and the batch went out one day
  // later, minus the same slice, forever. Measured on 2026-08-29: 12 of 25 first emails sent,
  // the other 13 carrying due_at 15:0x — stamped by the previous day's run, not this one, and
  // 28 rows sitting in the "deferred, no copy" bucket that is supposed to be empty.
  //
  // Left due, the sequence is: early send holds it → generate sees it (still due) and writes it
  // → step 6 sends it, same tick. A contact generation genuinely cannot write for stays due and
  // is retried every tick, which costs nothing and keeps it visible on the funnel instead of
  // hiding it a day at a time.
  const written = writtenStep(c, touch.seq, touch.sequence_key, touch.template_key);
  if (!written) {
    await db.from("touches").update({
      note: "waiting on copy — held for the generate step, still due",
    }).eq("id", touch.id).eq("status", "pending");
    return { ...base, ok: false, skipped: "no written copy yet — held for the generate step" };
  }

  const copy = written;
  if (!copy.body.trim()) {
    await completeTouch(touch.id, {
      status: "failed",
      note: `no copy for template "${touch.template_key}": ${copy.warnings.join("; ")}`,
    });
    return { ...base, ok: false, error: `no copy for template ${touch.template_key}` };
  }

  // ── the interlock ──────────────────────────────────────────────────────────
  if (!(await claimTouch(touch.id))) {
    return { ...base, ok: false, skipped: "already claimed by another runner" };
  }

  // Flipped the instant sendEmail() reports success. Everything after that point is bookkeeping
  // over mail that has ALREADY left the building, so no failure past here may hand the touch back
  // to the queue — see the catch at the bottom.
  let onTheWire = false;

  try {
    const subject = copy.subject ?? c.thread_subject ?? `Re: ${c.company ?? "quick thought"}`;
    const res = await sendEmail(chosen.mailbox, {
      to: c.email,
      subject,
      body: copy.body,
      inReplyTo: isFirst ? null : c.thread_message_id,
      references: isFirst ? null : c.thread_message_id,
    });

    if (!res.ok) {
      // Log the failure against the touch so the timeline shows the attempt, then decide
      // whether it can ever be retried.
      // Check this insert. It failed for real during testing — an FK violation on mailbox_id —
      // and because the error was ignored, the failed send left NO trace on the contact's
      // timeline. A send that vanishes is worse than one that visibly failed.
      const { error: logErr } = await db.from("messages").insert({
        contact_id: c.id, touch_id: touch.id, channel: "email", direction: "outbound",
        mailbox_id: chosen.mailbox.id, seq: touch.seq, subject, body: copy.body,
        status: res.bounced ? "bounced" : "failed", error: res.error ?? null,
      });
      if (logErr) {
        console.error(`[outreach-send] could not record a failed send for ${c.email}: ${logErr.message}`);
      }

      if (res.bounced) {
        // A bounce is terminal: suppress the address so no future import can resurrect it.
        await db.from("email_suppression")
          .upsert({ email: c.email.toLowerCase(), reason: "bounced" }, { onConflict: "email" });
        await updateContact(c.id, {
          status: "bounced", email_status: "bounced", bounced_at: new Date().toISOString(),
        });
        await completeTouch(touch.id, { status: "failed", outcome: "bounced", note: res.error ?? null });
        return { ...base, ok: false, bounced: true, error: res.error };
      }
      await releaseTouch(touch.id, res.error ?? "send failed");
      return { ...base, ok: false, error: res.error };
    }

    onTheWire = true;

    // Success. The message row is what the unique index protects; if this insert conflicts,
    // the send has already been recorded and this run is a duplicate that must not proceed.
    const { error: msgErr } = await db.from("messages").insert({
      contact_id: c.id, touch_id: touch.id, channel: "email", direction: "outbound",
      mailbox_id: chosen.mailbox.id, seq: touch.seq, subject, body: copy.body,
      message_id: res.messageId, in_reply_to: isFirst ? null : c.thread_message_id,
      status: "sent",
    });
    if (msgErr && !/duplicate key|unique constraint/i.test(msgErr.message)) throw new Error(msgErr.message);

    const now = new Date().toISOString();
    await completeTouch(touch.id, { status: "done", outcome: "sent" });
    await updateContact(c.id, {
      status: c.status === "new" || c.status === "ready" || c.status === "scored" ? "active" : c.status,
      last_outbound_at: now,
      assigned_mailbox_id: chosen.mailbox.id,
      ...(isFirst ? { thread_message_id: res.messageId, thread_subject: subject } : {}),
    });

    // The FIRST touch going out is what anchors the rest of the plan — this is the moment the
    // pre-created LinkedIn connect touch (sitting there dateless since the lead was saved)
    // finally gets its due date.
    if (isFirst) await anchorPlan(c.id, now);

    chosen.cap.remaining = Math.max(0, chosen.cap.remaining - 1);
    chosen.cap.sent += 1;
    return { ...base, ok: true };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);

    // ⚠ NEVER RE-QUEUE MAIL THAT ALREADY WENT OUT.
    //
    // releaseTouch() refuses to re-queue a touch that has a SENT message row — but the row is
    // written after the send, and the line above it (`if (msgErr && !duplicate) throw`) throws on
    // exactly the case where that row does NOT exist. A failed insert therefore landed here with
    // the mail delivered and no evidence of it, releaseTouch() saw a clean touch, put it back to
    // `pending`, and the next tick emailed the same person a second time.
    //
    // Anything that fails after sendEmail() reported success completes instead. A touch wrongly
    // marked done costs one missing follow-up; a touch wrongly re-queued costs a double-send to a
    // real person, and there is no undo for that.
    if (onTheWire) {
      await completeTouch(touch.id, {
        status: "done", outcome: "sent",
        note: `sent, but the bookkeeping failed: ${message}`,
      });
      return { ...base, ok: true, error: message };
    }
    await releaseTouch(touch.id, message);
    return { ...base, ok: false, error: message };
  }
}

/**
 * Send every due auto touch, within today's warm-up capacity.
 *
 * Sends are strictly SEQUENTIAL with a gap between them. Not for rate-limit reasons — because
 * a burst of identical-shaped mail from one warming domain is exactly the pattern that gets a
 * young sending domain filtered.
 */
/**
 * How many FIRST emails have already gone out today.
 *
 * Counted from `messages`, which is the record of what actually left, not from touches — a touch
 * can be completed for reasons other than a send. Joined back to its touch for the template_key,
 * because `messages` stores `seq` and seq does not survive a plan renumbering (see writtenStep).
 *
 * The day boundary is UTC, matching every other "today" in this project.
 */
export async function firstTouchesSentToday(): Promise<number> {
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);

  const { data: sent, error } = await db.from("messages")
    .select("touch_id")
    .eq("direction", "outbound")
    .gte("created_at", dayStart.toISOString());
  if (error) throw new Error(error.message);

  const ids = (sent ?? []).map((m) => m.touch_id).filter((id): id is string => !!id);
  if (!ids.length) return 0;

  const keys = firstEmailKeys();
  let n = 0;
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await db.from("touches")
      .select("id").in("id", ids.slice(i, i + 100)).in("template_key", keys);
    n += (data ?? []).length;
  }
  return n;
}

export async function sendDueTouches(
  opts: {
    limit?: number;
    dryRun?: boolean;
    /**
     * Called after every touch, so the caller can prove this batch is still moving.
     *
     * ⚠ NOT COSMETIC — IT IS THE LIVENESS SIGNAL FOR THE WHOLE RUN.
     *
     * Sends are paced SEND_GAP_MS apart (45s), so a healthy batch of 60 spends 45 minutes
     * deliberately asleep inside this one loop. Without a per-touch signal the run looks
     * identical to one wedged on a dead socket, and whatever is watching must either kill
     * healthy sends or never kill anything. See the stall detector in lib/outreach-jobs.ts.
     */
    onSent?: (progress: { done: number; total: number; sent: number }) => void;
  } = {}
): Promise<SendBatchResult> {
  const result: SendBatchResult = {
    attempted: 0, sent: 0, failed: 0, bounced: 0, skipped: 0,
    outcomes: [], capacityExhausted: false,
  };

  const { data: settings } = await db.from("settings").select("kill_switch").eq("id", 1).maybeSingle();
  if (settings?.kill_switch) throw new Error("kill_switch is ON — sends are halted");

  const caps = await mailboxCapacities();
  const totalRemaining = caps.reduce((s, c) => s + c.remaining, 0);
  if (totalRemaining <= 0) {
    result.capacityExhausted = true;
    return result;
  }

  const due = await dueTouches({ auto: true, limit: opts.limit ?? totalRemaining });

  // NEW PEOPLE FIRST.
  //
  // dueTouches() returns oldest-due first, which is right for fairness and wrong for outcome:
  // follow-ups carried over from earlier batches hold older dates, so they consumed the day's
  // capacity ahead of first touches. Watched it happen — follow-ups climbed 11 → 13 while the
  // new-people counter sat at 18.
  //
  // A follow-up is the result of effort already spent; a first touch is the only thing that
  // grows the pipeline, and it is the number the whole operation is steered by. Within each
  // group the oldest still goes first.
  //
  // The keys are READ FROM THE PLANS, not listed here. The literal list was
  // ["email_observation", "email_high_value_first"] — correct for the old email-first order and a
  // silent liability under any reordering, because a stale entry does not fail, it just quietly
  // stops prioritising anything.
  const FIRST_KEYS = firstEmailKeys();
  const isFirst = (t: { template_key: string | null }) => FIRST_KEYS.includes(t.template_key ?? "");
  due.sort((a, b) =>
    (isFirst(b) ? 1 : 0) - (isFirst(a) ? 1 : 0) ||
    (a.due_at ?? "").localeCompare(b.due_at ?? ""));
  if (opts.dryRun) {
    result.attempted = due.length;
    result.outcomes = due.map((t) => ({ touchId: t.id, contactId: t.contact_id, ok: false, skipped: "dry run" }));
    return result;
  }

  // ── THE DAILY CAP ON NEW PEOPLE ─────────────────────────────────────────────
  //
  // 25 first emails a day. Everything else follows from that: each new person owes two email
  // follow-ups, so the steady state is 25 + 50 = 75 a day. 75 is an OUTCOME, not a second cap —
  // capping the total as well would starve follow-ups and push them further out, which is the
  // opposite of what a warming domain wants.
  //
  // This lives here because here is where sending happens. DAILY_NEW_BUDGET has existed all along
  // in lib/email-pipeline.ts, but it was only ever enforced in the legacy lib/email-day.ts, and
  // when the send lane moved onto contacts/touches it did not come along. The only cap left was
  // mailbox capacity — 4 boxes x 30 — so on 2026-08-25 the runner sent 41 first emails and 123
  // total against budgets of 25 and 75, from domains that are still warming.
  //
  // A first touch over budget is SKIPPED, not deferred: its due_at is left alone, so it stays
  // overdue and sorts to the front of tomorrow's batch. Deferring would push the whole queue back
  // a day every day, which is the failure this pipeline has already had once.
  const newBudget = DAILY_NEW_BUDGET;
  let firstsToday = await firstTouchesSentToday();

  for (const touch of due) {
    if (caps.reduce((s, c) => s + c.remaining, 0) <= 0) {
      result.capacityExhausted = true;
      break;
    }
    if (isFirst(touch) && firstsToday >= newBudget) {
      result.skipped += 1;
      result.outcomes.push({
        touchId: touch.id, contactId: touch.contact_id, ok: false,
        skipped: `daily cap reached — ${firstsToday}/${newBudget} new people today`,
      });
      continue;
    }
    result.attempted += 1;
    const outcome = await sendOneTouch(touch, caps);
    result.outcomes.push(outcome);
    // Counted from what actually left, so a skip or a failure never spends the day's budget.
    if (outcome.ok && isFirst(touch)) firstsToday += 1;
    if (outcome.ok) result.sent += 1;
    else if (outcome.bounced) { result.bounced += 1; result.failed += 1; }
    else if (outcome.skipped) result.skipped += 1;
    else result.failed += 1;

    // Report BEFORE the pace gap, not after: the gap is the longest silence in the run, and the
    // point is to have just spoken when it begins.
    opts.onSent?.({ done: result.attempted, total: due.length, sent: result.sent });

    if (outcome.ok && SEND_GAP_MS > 0) await sleep(SEND_GAP_MS);
  }
  return result;
}
