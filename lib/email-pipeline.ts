// Durable batch logic for the email pipeline: Generate (value+copy) and Send (initials + due
// follow-ups), respecting each mailbox's warm-up cap and one-inbox-per-prospect assignment.
// Used by the per-batch routes AND the durable /api/email/send/run runner.

import { supabaseAdmin } from "./supabase";
import { getSettings } from "./leads";
import { sleep } from "./limits";
import {
  listProspects, getProspect, saveGenerated, recordSent, recordFailure,
  markBounced, updateProspect, saveScore, sentTodayTotal, initialsSentToday,
} from "./email-prospects";
import { generateEmailCopy, composeStep } from "./email-copy";
import { scoreProspect } from "./email-scoring";
import { emailTotalSteps } from "./email-sequence";
import {
  mailboxCapacities, getMailbox, sendEmail, pickMailboxForNewThread, type MailboxCapacity,
} from "./email-send";
import type { EmailProspect } from "./email-types";

const db = supabaseAdmin;

export const GEN_BATCH = 3;
export const SCORE_BATCH = 5;
export const SEND_CHUNK = 5;

export interface EmailBatchResult { processed: number; remaining: number; detail: Record<string, number> }

/** Transient network failures (Supabase/`claude -p` bridge) killed 6 leads mid-run on 2026-08-11 with
 *  a bare `TypeError: fetch failed`. One retry with a short backoff turns a blip into a pause. */
async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try { return await fn(); } catch (e) {
      lastErr = e;
      const msg = e instanceof Error ? e.message : String(e);
      // Only retry transient transport errors — a validation/logic error won't fix itself.
      if (!/fetch failed|ECONNRESET|ETIMEDOUT|socket hang up|network|EAI_AGAIN/i.test(msg)) throw e;
      if (i < attempts - 1) await sleep(2000 * (i + 1));
    }
  }
  throw lastErr;
}

/** One cold email per COMPANY. The pool is per-contact, so without this a batch can pull 3 people at
 *  the same firm who all get the same sector-routed angle on the same day = reads as a blast. */
function companyKey(p: EmailProspect): string {
  return (p.company_domain || p.company || p.email || p.id).toString().trim().toLowerCase();
}

// ── score: sourced (unscored) → score/tier; tier C + disqualified drop to 'disqualified' ──
export async function scoreEmailBatch(ids?: string[]): Promise<EmailBatchResult> {
  let pool: EmailProspect[];
  if (ids?.length) {
    pool = (await Promise.all(ids.map((id) => getProspect(id)))).filter((p): p is EmailProspect => !!p && p.status === "sourced");
  } else {
    const sourced = await listProspects({ status: ["sourced"], limit: 500 });
    pool = sourced.filter((p) => p.score === null || p.score === undefined);
  }
  const batch = pool.slice(0, SCORE_BATCH);
  let scored = 0, disqualified = 0, failed = 0;
  for (const p of batch) {
    try {
      const s = await withRetry(() => scoreProspect(p));
      await withRetry(() => saveScore(p.id, s));
      if (s.disqualified || s.tier === "C") disqualified++; else scored++;
    } catch (e) {
      console.error(`score failed for ${p.company ?? p.email}:`, e instanceof Error ? e.message : e);
      failed++;
    }
  }
  return { processed: batch.length, remaining: pool.length - batch.length, detail: { scored, disqualified, failed } };
}

// A human-like pause between sends so a mailbox never fires in a metronomic burst. Cold email
// deliverability depends on spacing; the durable runner keeps executing server-side regardless.
function sendGapMs(): number {
  const base = Number(process.env.EMAIL_SEND_GAP_MS) || 0;
  if (base > 0) return base;
  return Math.round((20 + Math.random() * 25) * 1000); // 20–45s
}

// ── generate: sourced → generated (value + 3-step copy) ──────────────────────
export async function generateEmailBatch(ids?: string[]): Promise<EmailBatchResult> {
  // Only generate copy for SCORED survivors (Source → Score → Generate → Send). Disqualified/tier-C
  // leads were moved to status 'disqualified' by scoring, so 'sourced' here = kept leads.
  // orderBy score => a partial run always burns its budget on the BEST leads, not the newest.
  let pool: EmailProspect[];
  if (ids?.length) {
    // Explicit ids = a human picked these. Respect the choice, no dedupe.
    pool = (await Promise.all(ids.map((id) => getProspect(id)))).filter((p): p is EmailProspect => !!p && p.status === "sourced");
  } else {
    const scored = (await listProspects({ status: ["sourced"], limit: 200, orderBy: "score" }))
      .filter((p) => p.score !== null && p.score !== undefined);
    // Never mail a second person at a company that is already in flight (copy ready, contacted, or
    // in conversation), and never two from the same company inside one pool.
    const inFlight = await listProspects({ status: ["generated", "contacted", "replied", "booked"], limit: 1000 });
    const taken = new Set(inFlight.map(companyKey));
    pool = scored.filter((p) => {
      const k = companyKey(p);
      if (taken.has(k)) return false;
      taken.add(k);
      return true;
    });
  }
  const batch = pool.slice(0, GEN_BATCH);
  let generated = 0, failed = 0;
  for (const p of batch) {
    try {
      const gen = await withRetry(() => generateEmailCopy(p));
      await withRetry(() => saveGenerated(p.id, gen));
      generated++;
    } catch (e) {
      // Leave the prospect at 'sourced' so the next pass retries it, and don't kill the whole batch.
      console.error(`generate failed for ${p.company ?? p.email}:`, e instanceof Error ? e.message : e);
      failed++;
    }
  }
  return { processed: batch.length, remaining: pool.length - batch.length, detail: { generated, failed } };
}

// ── send: due follow-ups + new initials, within capacity ─────────────────────
type SendItem = { prospect: EmailProspect; kind: "initial" | "followup"; mailboxId: string; step: number };

/** Follow-ups whose next step is due now (active sequence, at least the initial sent, not exhausted). */
async function dueFollowups(limit: number): Promise<EmailProspect[]> {
  const nowIso = new Date().toISOString();
  const { data } = await db
    .from("email_prospects")
    .select("*")
    .eq("status", "contacted")
    .eq("sequence_status", "active")
    .not("next_due_at", "is", null)
    .lte("next_due_at", nowIso)
    .lt("step", emailTotalSteps()) // derived from EMAIL_GAPS — was hardcoded 4 from the old 4-touch sequence
    .order("next_due_at", { ascending: true })
    .limit(limit);
  return (data ?? []) as EmailProspect[];
}

/** Prospects with copy ready that haven't been emailed yet. */
async function pendingInitials(limit: number): Promise<EmailProspect[]> {
  return listProspects({ status: ["generated"], limit });
}

/** Count of work that could be sent right now given remaining mailbox capacity (for progress). */
async function sendableNowCount(caps: MailboxCapacity[]): Promise<number> {
  const totalCap = caps.reduce((s, c) => s + c.remaining, 0);
  if (totalCap <= 0) return 0;
  const follows = await dueFollowups(500);
  const capByMailbox = new Map(caps.map((c) => [c.mailbox.id, c.remaining]));
  let count = 0;
  for (const f of follows) {
    const rem = f.assigned_mailbox_id ? capByMailbox.get(f.assigned_mailbox_id) ?? 0 : 0;
    if (rem > 0) { count++; capByMailbox.set(f.assigned_mailbox_id!, rem - 1); }
  }
  const freeCap = [...capByMailbox.values()].reduce((s, r) => s + Math.max(0, r), 0);
  const initials = await pendingInitials(500);
  count += Math.min(initials.length, freeCap);
  return count;
}

/**
 * Pace is set by NEW PROSPECTS per day; total sends follow from it. 7 new/day x 3 touches = 21
 * emails/day at steady state ≈ 5.25 per inbox against a 30/inbox warm-up cap.
 *
 * Both numbers are enforced: DAILY_NEW_BUDGET caps first-touches (the real throttle), and
 * DAILY_SEND_BUDGET is the total ceiling that catches anything unexpected — e.g. a backlog of
 * overdue follow-ups all coming due at once, which is not new volume but is still mail going out.
 */
export const DAILY_NEW_BUDGET = Number(process.env.EMAIL_DAILY_NEW) || 7;
export const DAILY_SEND_BUDGET = Number(process.env.EMAIL_DAILY_BUDGET) || DAILY_NEW_BUDGET * 3;

export async function sendEmailBatch(): Promise<EmailBatchResult> {
  const settings = await getSettings();
  if (settings?.kill_switch) throw new Error("kill_switch is ON — email sends are halted");

  const sentToday = await sentTodayTotal();
  const budgetLeft = DAILY_SEND_BUDGET - sentToday;
  if (budgetLeft <= 0) {
    return { processed: 0, remaining: 0, detail: { sent: 0, budget_reached: 1 } };
  }

  const caps = await mailboxCapacities();
  const remainingByMailbox = new Map(caps.map((c) => [c.mailbox.id, c.remaining]));
  const totalCap = [...remainingByMailbox.values()].reduce((s, r) => s + Math.max(0, r), 0);
  if (totalCap <= 0) {
    // Nothing sendable now (caps exhausted / no warmed mailbox) — report outstanding work so the UI
    // shows it, but stop the runner (it resumes tomorrow when caps reset).
    return { processed: 0, remaining: await sendableNowCount(caps), detail: { sent: 0, blocked: 1 } };
  }

  // Build a send chunk: due follow-ups first (time-sensitive, same assigned mailbox), then initials.
  const chunk: SendItem[] = [];
  const chunkMax = Math.min(SEND_CHUNK, budgetLeft);

  for (const f of await dueFollowups(SEND_CHUNK * 3)) {
    if (chunk.length >= chunkMax) break;
    const mid = f.assigned_mailbox_id;
    if (!mid) continue;
    const rem = remainingByMailbox.get(mid) ?? 0;
    if (rem <= 0) continue; // its inbox is full today → wait
    if (!f.generated?.steps?.length) continue;
    chunk.push({ prospect: f, kind: "followup", mailboxId: mid, step: f.step + 1 });
    remainingByMailbox.set(mid, rem - 1);
  }

  // First-touches get their own, tighter ceiling — follow-ups above are obligations to people
  // already contacted, but every initial here commits two more sends over the next 10 days.
  const newLeft = DAILY_NEW_BUDGET - (await initialsSentToday());
  if (chunk.length < chunkMax && newLeft > 0) {
    let taken = 0;
    for (const p of await pendingInitials(SEND_CHUNK * 3)) {
      if (chunk.length >= chunkMax || taken >= newLeft) break;
      if (!p.generated?.steps?.length) continue;
      // Least-loaded mailbox with capacity left this pass.
      const capsNow: MailboxCapacity[] = caps.map((c) => ({ ...c, remaining: remainingByMailbox.get(c.mailbox.id) ?? 0 }));
      const chosen = await pickMailboxForNewThread(capsNow);
      if (!chosen) break; // all inboxes full → stop assigning
      chunk.push({ prospect: p, kind: "initial", mailboxId: chosen.mailbox.id, step: 1 });
      taken++;
      remainingByMailbox.set(chosen.mailbox.id, (remainingByMailbox.get(chosen.mailbox.id) ?? 1) - 1);
    }
  }

  // An empty chunk is the normal end of a day's sending, not a failure — but "0 sent" with no reason
  // reads as a broken button. Say WHY nothing went out so the UI can repeat it back.
  if (!chunk.length) {
    return {
      processed: 0,
      remaining: await sendableNowCount(caps),
      detail: { sent: 0, ...(newLeft <= 0 ? { new_budget_reached: 1 } : { nothing_ready: 1 }) },
    };
  }

  let sent = 0, failed = 0, bounced = 0, initials = 0, followups = 0;
  for (let i = 0; i < chunk.length; i++) {
    const item = chunk[i];
    const mailbox = await getMailbox(item.mailboxId);
    if (!mailbox) { failed++; continue; }
    const gen = item.prospect.generated!;
    const { subject, body } = composeStep(gen, item.step);
    // Follow-ups thread onto the initial email; keep the initial subject line for the thread.
    const threadSubject = item.kind === "followup" && item.prospect.thread_subject
      ? (subject.startsWith("Re:") ? subject : `Re: ${item.prospect.thread_subject}`)
      : subject;

    const result = await sendEmail(mailbox, {
      to: item.prospect.email,
      subject: threadSubject,
      body,
      inReplyTo: item.kind === "followup" ? item.prospect.thread_message_id : null,
      references: item.kind === "followup" ? item.prospect.thread_message_id : null,
    });

    if (result.ok) {
      await recordSent({
        prospect: item.prospect, mailbox_id: item.mailboxId, step: item.step,
        subject: threadSubject, body, message_id: result.messageId, in_reply_to: item.prospect.thread_message_id,
      });
      sent++;
      if (item.kind === "initial") initials++; else followups++;
    } else if (result.bounced) {
      await markBounced(item.prospect.id, item.prospect.email);
      await recordFailure(item.prospect.id, item.mailboxId, item.step, result.error ?? "bounced");
      bounced++;
    } else {
      await recordFailure(item.prospect.id, item.mailboxId, item.step, result.error ?? "send failed");
      failed++;
    }
    // Pace between sends (skip the pause after the last one).
    if (i < chunk.length - 1) await sleep(sendGapMs());
  }

  const remaining = await sendableNowCount(await mailboxCapacities());
  return { processed: chunk.length, remaining, detail: { sent, failed, bounced, initials, followups } };
}

// ── queue helpers (pending counts for the cockpit) ───────────────────────────
export async function pendingCounts(): Promise<{ toScore: number; toGenerate: number; toSend: number; dueFollowups: number }> {
  const [sourced, generated, follows] = await Promise.all([
    listProspects({ status: ["sourced"], limit: 1000 }),
    listProspects({ status: ["generated"], limit: 1000 }),
    dueFollowups(1000),
  ]);
  const toScore = sourced.filter((p) => p.score === null || p.score === undefined).length;
  const toGenerate = sourced.filter((p) => p.score !== null && p.score !== undefined).length;
  return { toScore, toGenerate, toSend: generated.length, dueFollowups: follows.length };
}

/** Force a follow-up/initial to be due now (used by a manual "send now"). */
export async function markDueNow(id: string): Promise<void> {
  await updateProspect(id, { next_due_at: new Date().toISOString(), sequence_status: "active" });
}

// ── durable runner wiring (mirrors lib/pipeline.ts BATCH_FN) ──────────────────
export type EmailMode = "score" | "generate" | "send";
export const EMAIL_BATCH_FN: Record<EmailMode, () => Promise<EmailBatchResult>> = {
  score: () => scoreEmailBatch(),
  generate: () => generateEmailBatch(),
  send: sendEmailBatch,
};

export async function emailPendingCount(mode: EmailMode): Promise<number> {
  const p = await pendingCounts();
  if (mode === "score") return p.toScore;
  if (mode === "generate") return p.toGenerate;
  return p.toSend + p.dueFollowups;
}
