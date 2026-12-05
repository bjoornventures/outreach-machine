// Follow-up cadence engine — pure, testable. No DB or network imports.
//
// `gaps` are CUMULATIVE day-offsets from the initial message (day 0).
// Default gaps [2, 5] → DM day 0 → follow-up 1 on day 2 → follow-up 2 on day 5
// (so FU2 is 3 days after FU1), then STOP. 3 messages total.
// A reply ends the sequence early (handled by the caller setting status 'replied').

import type { SequenceStatus } from "./types";

export const DEFAULT_GAPS = [2, 5];

const DAY_MS = 24 * 60 * 60 * 1000;

export function addDays(iso: string, days: number): string {
  return new Date(new Date(iso).getTime() + days * DAY_MS).toISOString();
}

/** Whole days from `iso` to now (negative = in the future). */
export function daysSince(iso: string, now: Date = new Date()): number {
  return Math.floor((now.getTime() - new Date(iso).getTime()) / DAY_MS);
}

/** Total messages the sequence will send (1 initial + one per gap). */
export function totalSteps(gaps: number[]): number {
  return gaps.length + 1;
}

/**
 * Given the last message time and how many messages have been sent, compute the next
 * follow-up date and the sequence status. `messageCount` is 1-based (1 = initial sent).
 */
export function computeFollowup(
  lastMessagedAt: string | null,
  messageCount: number,
  gaps: number[] = DEFAULT_GAPS
): { next_followup_at: string | null; sequence_status: SequenceStatus } {
  if (!lastMessagedAt || messageCount <= 0) {
    return { next_followup_at: null, sequence_status: "active" };
  }
  const gapIdx = messageCount - 1; // after msg 1 → gaps[0], after msg 2 → gaps[1], …
  if (gapIdx >= gaps.length) {
    return { next_followup_at: null, sequence_status: "complete" };
  }
  // gaps are cumulative offsets from day 0, but we schedule from the LAST message — so the
  // increment is the difference from the previous offset (e.g. [2,5] → +2 then +3).
  const prevOffset = gapIdx === 0 ? 0 : gaps[gapIdx - 1];
  const increment = Math.max(0, gaps[gapIdx] - prevOffset);
  return { next_followup_at: addDays(lastMessagedAt, increment), sequence_status: "active" };
}

/** Human label for where a contact sits in the sequence. */
export function stepLabel(messageCount: number, gaps: number[] = DEFAULT_GAPS): string {
  const total = totalSteps(gaps);
  if (messageCount <= 0) return "Not messaged";
  if (messageCount === 1) return `Initial sent · 1 of ${total}`;
  return `Follow-up ${messageCount - 1} sent · ${messageCount} of ${total}`;
}

/** Label for the action the user is about to take next. */
export function nextActionLabel(messageCount: number, gaps: number[] = DEFAULT_GAPS): string {
  const total = totalSteps(gaps);
  if (messageCount <= 0) return "Send first message";
  if (messageCount >= total) return "Sequence complete";
  return `Send follow-up ${messageCount} of ${gaps.length}`;
}

export type DayBucket = { key: string; label: string; date: string };

/** YYYY-MM-DD in local time. */
export function dayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Bucket a next-due date into an agenda key. Overdue and today both collapse into "today"
 * so nothing slips; future dates get their own day key.
 */
export function bucketFor(nextDueIso: string, now: Date = new Date()): DayBucket {
  const due = new Date(nextDueIso);
  const todayKey = dayKey(now);
  const dueKey = dayKey(due);
  // Overdue or due today → today's bucket.
  if (due.getTime() <= now.getTime() || dueKey === todayKey) {
    return { key: todayKey, label: "Today", date: todayKey };
  }
  const tomorrow = new Date(now.getTime() + DAY_MS);
  if (dueKey === dayKey(tomorrow)) return { key: dueKey, label: "Tomorrow", date: dueKey };
  const label = due.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  return { key: dueKey, label, date: dueKey };
}
