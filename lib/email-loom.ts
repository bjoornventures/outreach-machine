// The post-Loom sequence for the email pipeline.
//
// Deliberately thin: every message, the gap and the step count come from lib/loom-followup.ts, the
// same module the LinkedIn /track board uses. A Loom is a Loom — the follow-up should not depend on
// which channel happened to carry it, and copy that lives in two places drifts within a week.
//
// The only real difference from LinkedIn is delivery: LinkedIn is manual by policy (automating
// account actions is what got the account restricted five times), while email goes out from the
// assigned mailbox in the existing thread, so Adam presses Send and the send actually happens here.

import { supabaseAdmin } from "./supabase";
import { getSettings } from "./leads";
import { getProspect, logMessage } from "./email-prospects";
import { getMailbox, sendEmail } from "./email-send";
import {
  buildLoomFollowup, computeLoomFollowup, LOOM_GAP_DAYS, LOOM_STEPS, type LoomStatus,
} from "./loom-followup";
import type { EmailProspect } from "./email-types";

const db = supabaseAdmin;

async function cadence(): Promise<{ gapDays: number; steps: number }> {
  const s = await getSettings();
  return {
    gapDays: s.loom_followup_gap_days || LOOM_GAP_DAYS,
    steps: s.loom_followup_steps || LOOM_STEPS,
  };
}

/** The Loom went out in the thread — start the sequence. */
export async function startEmailLoomSequence(id: string, atIso?: string): Promise<void> {
  const at = atIso ? new Date(atIso).toISOString() : new Date().toISOString();
  const { gapDays, steps } = await cadence();
  const { loom_next_at, loom_status } = computeLoomFollowup(at, 0, gapDays, steps);
  await db.from("email_prospects")
    .update({ loom_step: 0, loom_next_at, loom_status })
    .eq("id", id);
}

/**
 * Stop the sequence. Called when they answer (`replied`) or when the answer is a no (`stopped`) —
 * an inbound message must never be followed by the next scheduled nudge.
 */
export async function stopEmailLoomSequence(id: string, status: LoomStatus = "replied"): Promise<void> {
  await db.from("email_prospects")
    .update({ loom_status: status, loom_next_at: null })
    .eq("id", id);
}

/** Everyone whose next post-Loom follow-up is due now, oldest first. */
export async function dueLoomFollowups(): Promise<EmailProspect[]> {
  const { data } = await db
    .from("email_prospects")
    .select("*")
    .not("loom_sent_at", "is", null)
    .eq("loom_status", "active")
    .lte("loom_next_at", new Date().toISOString())
    .not("status", "in", '("disqualified","booked")')
    .order("loom_next_at", { ascending: true });
  return (data ?? []) as EmailProspect[];
}

/** Count only, for the Topbar badge and the Today brief. */
export async function dueLoomFollowupCount(): Promise<number> {
  const { count } = await db
    .from("email_prospects")
    .select("*", { count: "exact", head: true })
    .not("loom_sent_at", "is", null)
    .eq("loom_status", "active")
    .lte("loom_next_at", new Date().toISOString())
    .not("status", "in", '("disqualified","booked")');
  return count ?? 0;
}

/** The message this prospect gets next, or null once the sequence is done. */
export function nextLoomMessage(p: EmailProspect, steps: number = LOOM_STEPS): string | null {
  const step = (p.loom_step ?? 0) + 1;
  if (step > steps) return null;
  return buildLoomFollowup(p.full_name ?? p.first_name ?? "", p.language === "sv" ? "sv" : "en", step);
}

/**
 * Send the next follow-up in the existing thread and advance the step.
 *
 * `text` lets Adam edit the message before it goes — the template is a starting point, and a
 * prospect who mentioned something specific deserves that mentioned back.
 */
export async function sendLoomFollowup(
  id: string, text?: string
): Promise<{ ok: true; step: number } | { ok: false; error: string }> {
  const p = await getProspect(id);
  if (!p) return { ok: false, error: "prospect not found" };
  if (!p.assigned_mailbox_id) return { ok: false, error: "prospect has no assigned mailbox" };

  const { gapDays, steps } = await cadence();
  const step = (p.loom_step ?? 0) + 1;
  if (step > steps) return { ok: false, error: "sequence complete" };

  const body = (text ?? nextLoomMessage(p, steps) ?? "").trim();
  if (!body) return { ok: false, error: "no message for this step" };

  const mailbox = await getMailbox(p.assigned_mailbox_id);
  if (!mailbox) return { ok: false, error: "assigned mailbox not found" };

  // Same thread as the Loom, so it reads as one conversation rather than a new campaign.
  const subject = p.thread_subject
    ? (p.thread_subject.startsWith("Re:") ? p.thread_subject : `Re: ${p.thread_subject}`)
    : "Re:";

  const r = await sendEmail(mailbox, {
    to: p.email, subject, body,
    inReplyTo: p.thread_message_id, references: p.thread_message_id,
  });
  if (!r.ok) return { ok: false, error: r.error ?? "send failed" };

  await logMessage({
    prospect_id: id, mailbox_id: mailbox.id, direction: "outbound",
    subject, body, message_id: r.messageId, in_reply_to: p.thread_message_id, status: "sent",
  });

  const at = new Date().toISOString();
  const { loom_next_at, loom_status } = computeLoomFollowup(at, step, gapDays, steps);
  await db.from("email_prospects")
    .update({ loom_step: step, loom_next_at, loom_status, last_sent_at: at })
    .eq("id", id);

  return { ok: true, step };
}
