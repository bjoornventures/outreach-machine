// One-button email day. Email ONLY — LinkedIn is manual by design and nothing here touches it.
//
// The order is deliberate: replies first (a reply kills the sequence, so anyone who answered must be
// pulled out BEFORE the sender picks today's batch — otherwise they get chased for an email they
// already answered), then bookings, then top up the written-copy buffer, then send today's initials
// + due follow-ups, then pre-draft nurture nudges for repliers (Adam sends those by hand).
//
// Same engine the cron uses (lib/email-cron delegates here) so the button and the schedule can never
// drift apart.

import { syncAllMailboxes, type SyncResult } from "./email-inbox";
import { syncAllBookings } from "./email-calcom";
import { ensureAccountsForBookedProspects } from "./email-accounts";
import {
  scoreEmailBatch, generateEmailBatch, sendEmailBatch, pendingCounts,
  DAILY_SEND_BUDGET, DAILY_NEW_BUDGET, SEND_CHUNK,
} from "./email-pipeline";
import { listProspects, saveNurtureDraft, initialsSentToday } from "./email-prospects";
import { draftNurture } from "./email-copy";
import { totalRemainingToday } from "./email-send";
import { runSource } from "./source-run";

/** Most invites one press of the button will write. Keeps the run in minutes, not hours. */
const GEN_CAP = 10;

/**
 * Sourcing top-up. The autopilot used to score, write and send but never REFILL — so a hands-off
 * week drained the pool and then sent zero without ever looking broken. This tops it up, but only
 * when it's actually low, because unlike every other step here sourcing costs Apify credits.
 *
 * Runway = leads that still have a first email ahead of them (unscored + scored-unwritten +
 * written-unsent). Below two days of new-send budget, pull one more grid cell.
 *
 * Mode alternates registry → brands so both brand engines march through their own cursors:
 * registry (Allabolag) qualifies on affordability before spending anything, brands (Meta ads +
 * Maps) finds the ones with budget already in the air. Service leads are the legacy funnel — the
 * ones already in the table keep flowing, but new sourcing follows the brand pivot.
 * Override with EMAIL_AUTOSOURCE_MODES ("off" disables the step entirely).
 */
const AUTOSOURCE_MODES = (process.env.EMAIL_AUTOSOURCE_MODES ?? "registry,brands")
  .split(",").map((m) => m.trim()).filter(Boolean);
const RUNWAY_DAYS = 2;

export type EmailDayStep = "replies" | "bookings" | "source" | "score" | "generate" | "send" | "nurture" | "done";

export type { RepliedPerson as NewReplier } from "./email-inbox";

export interface EmailDayResult {
  at: string;
  replies: {
    /** Replies newly matched in this run (not the lifetime total) — humans AND auto-responders. */
    found: number;
    /** The subset written by an actual person. This is the number that means anything. */
    human: number;
    bounces: number;
    scanned: number;
    people: import("./email-inbox").RepliedPerson[];
    mailboxErrors: string[];
  };
  /** `accountsCreated` = booked prospects promoted onto the Prospects tab this run. */
  bookings: { booked: number; events: number; accountsCreated: number; accountNames: string[] };
  /** `mode` is null when the pool was already deep enough to skip the (paid) top-up. */
  sourced: { mode: string | null; inserted: number; duplicates: number; runwayBefore: number };
  scored: { processed: number };
  generated: { processed: number; skippedBufferFull: boolean };
  sent: { total: number; initials: number; followups: number; failed: number; bounced: number; blocked: boolean; budgetReached: boolean; newBudgetReached: boolean; initialsToday: number; newBudget: number; skipped: boolean };
  nurture: { drafted: number };
  /** What's left after the run — so the panel can say "nothing else due today" and mean it. */
  after: { toSend: number; dueFollowups: number; toGenerate: number; capacityLeft: number };
  errors: string[];
}

const EMPTY: EmailDayResult = {
  at: "",
  replies: { found: 0, human: 0, bounces: 0, scanned: 0, people: [], mailboxErrors: [] },
  bookings: { booked: 0, events: 0, accountsCreated: 0, accountNames: [] },
  sourced: { mode: null, inserted: 0, duplicates: 0, runwayBefore: 0 },
  scored: { processed: 0 },
  generated: { processed: 0, skippedBufferFull: false },
  sent: { total: 0, initials: 0, followups: 0, failed: 0, bounced: 0, blocked: false, budgetReached: false, newBudgetReached: false, initialsToday: 0, newBudget: DAILY_NEW_BUDGET, skipped: false },
  nurture: { drafted: 0 },
  after: { toSend: 0, dueFollowups: 0, toGenerate: 0, capacityLeft: 0 },
  errors: [],
};

/** Run `batchFn` until it stops making progress, capped at `maxIters`. Sums the detail counters. */
async function drain(
  batchFn: () => Promise<{ processed: number; remaining: number; detail: Record<string, number> }>,
  maxIters: number
) {
  const detail: Record<string, number> = {};
  let processed = 0;
  for (let i = 0; i < maxIters; i++) {
    const r = await batchFn();
    processed += r.processed;
    for (const [k, v] of Object.entries(r.detail)) detail[k] = (detail[k] ?? 0) + v;
    if (r.processed <= 0) break;
  }
  return { processed, detail };
}

/** Pre-draft a nudge for replied-not-booked prospects that don't have one waiting (bounded). */
async function draftNurtures(limit = 5): Promise<number> {
  const replied = await listProspects({ status: ["replied"], limit: 100 });
  const need = replied.filter((p) => !p.nurture_draft).slice(0, limit);
  let drafted = 0;
  for (const p of need) {
    await saveNurtureDraft(p.id, await draftNurture(p, p.last_reply_snippet, p.nurture_step));
    drafted++;
  }
  return drafted;
}

export interface EmailDayOpts {
  score?: boolean;
  generate?: boolean;
  /** Sourcing top-up. Defaults on; costs Apify credits, so `?source=0` turns it off for a tick. */
  source?: boolean;
  /** `send: false` is the plumbing dry run — everything else happens, no mail leaves. */
  send?: boolean;
  /** Progress callback — the durable run row uses it so the button can show what's happening. */
  onStep?: (step: EmailDayStep, result: EmailDayResult) => void | Promise<void>;
}

export async function runEmailDay(opts: EmailDayOpts = {}): Promise<EmailDayResult> {
  const result: EmailDayResult = structuredClone(EMPTY);
  result.at = new Date().toISOString();
  const tick = async (step: EmailDayStep) => { await opts.onStep?.(step, result); };
  const fail = (label: string, e: unknown) => {
    result.errors.push(`${label}: ${e instanceof Error ? e.message : String(e)}`);
  };

  // ── 1. Replies + bounces ───────────────────────────────────────────────────
  // The repliers come straight out of the sync (see RepliedPerson) — reading them back off the
  // `replied` status afterwards loses anyone applyReply() moved on (a "no" → unsubscribed).
  await tick("replies");
  try {
    const results: SyncResult[] = await syncAllMailboxes();
    result.replies.found = results.reduce((s, r) => s + r.replies, 0);
    result.replies.bounces = results.reduce((s, r) => s + r.bounces, 0);
    result.replies.scanned = results.reduce((s, r) => s + r.scanned, 0);
    result.replies.mailboxErrors = results.filter((r) => r.error).map((r) => `${r.mailbox}: ${r.error}`);
    result.replies.people = results.flatMap((r) => r.people);
    // Support-desk receipts and out-of-office notices are replies to the mail server, not to Adam.
    result.replies.human = result.replies.people.filter((p) => p.intent !== "auto_reply").length;
  } catch (e) { fail("replies", e); }

  // ── 2. Booked calls (stops the chase) ──────────────────────────────────────
  await tick("bookings");
  try {
    const b = await syncAllBookings();
    // Anyone who booked belongs on the Prospects tab with everyone else, historical bookings included.
    const promoted = await ensureAccountsForBookedProspects();
    result.bookings = {
      booked: b.booked, events: b.events,
      accountsCreated: promoted.created, accountNames: promoted.names,
    };
    if (promoted.error) fail("prospects", promoted.error);
  } catch (e) { fail("bookings", e); }

  // ── 3. Refill the pool before working it, so today's score/generate has something to chew on ──
  if (opts.source !== false && AUTOSOURCE_MODES.length && AUTOSOURCE_MODES[0] !== "off") {
    await tick("source");
    try {
      const p = await pendingCounts();
      const runway = p.toScore + p.toGenerate + p.toSend;
      result.sourced.runwayBefore = runway;
      if (runway < DAILY_NEW_BUDGET * RUNWAY_DAYS) {
        // Alternate by day so successive dry days don't hammer the same engine.
        const mode = AUTOSOURCE_MODES[Math.floor(Date.now() / 86_400_000) % AUTOSOURCE_MODES.length];
        const r = await runSource({ mode });
        result.sourced = { mode, inserted: r.inserted, duplicates: r.duplicates, runwayBefore: runway };
      }
    } catch (e) { fail("source", e); }
  }

  // ── 4. Keep copy flowing so nothing is "not ready" when he presses the button ──
  if (opts.score !== false) {
    await tick("score");
    try { result.scored.processed = (await drain(() => scoreEmailBatch(), 12)).processed; }
    catch (e) { fail("score", e); }
  }
  if (opts.generate !== false) {
    await tick("generate");
    try {
      // Generation is slow (~45-140s/lead). Two limits, both needed:
      //   buffer — how much written copy is worth holding (2 days of NEW first-touches, not of the
      //            total send budget: follow-ups reuse copy already written, so counting them made
      //            the target 150 when ~50 was the real need).
      //   GEN_CAP — a hard ceiling per press, so the button is minutes not hours. At 25/day the
      //            buffer refills over a few presses instead of one that never seems to end.
      const buffer = DAILY_NEW_BUDGET * 2;
      const { toSend } = await pendingCounts();
      const need = Math.min(GEN_CAP, Math.max(0, buffer - toSend));
      if (need <= 0) result.generated.skippedBufferFull = true;
      else result.generated.processed = (await drain(() => generateEmailBatch(), Math.ceil(need / 3))).processed;
    } catch (e) { fail("generate", e); }
  }

  // ── 5. Send today's initials + due follow-ups, within warm-up caps ─────────
  // `send: false` is the plumbing dry run — used to prove a freshly installed cron can reach the
  // dashboard without putting mail in front of a prospect to find out.
  await tick("send");
  if (opts.send === false) result.sent.skipped = true;
  else try {
    const { processed, detail } = await drain(
      () => sendEmailBatch(),
      Math.max(1, Math.ceil(DAILY_SEND_BUDGET / SEND_CHUNK) + 2)
    );
    void processed;
    result.sent = {
      total: detail.sent ?? 0,
      initials: detail.initials ?? 0,
      followups: detail.followups ?? 0,
      failed: detail.failed ?? 0,
      bounced: detail.bounced ?? 0,
      blocked: (detail.blocked ?? 0) > 0,
      budgetReached: (detail.budget_reached ?? 0) > 0,
      newBudgetReached: (detail.new_budget_reached ?? 0) > 0,
      initialsToday: await initialsSentToday(),
      newBudget: DAILY_NEW_BUDGET,
      skipped: false,
    };
  } catch (e) { fail("send", e); }

  // ── 6. Pre-draft the next nudge for repliers (Adam sends it by hand) ───────
  await tick("nurture");
  try { result.nurture.drafted = await draftNurtures(5); }
  catch (e) { fail("nurture", e); }

  // ── what's left ────────────────────────────────────────────────────────────
  try {
    const [p, capacityLeft] = await Promise.all([pendingCounts(), totalRemainingToday()]);
    result.after = { toSend: p.toSend, dueFollowups: p.dueFollowups, toGenerate: p.toGenerate, capacityLeft };
  } catch (e) { fail("counts", e); }

  await tick("done");
  return result;
}

export const DAY_BUDGETS = { newPerDay: DAILY_NEW_BUDGET, totalPerDay: DAILY_SEND_BUDGET };
