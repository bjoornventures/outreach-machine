// Throughput control — how much of the backlog lands on today.
//
// This is the core of scripts/pace-queue.mts, lifted out so the script and POST /api/outreach/pace
// run the SAME code. It used to live only in the script, which meant the only way to change the
// pace was a terminal; the dashboard could show "606 connects to send" and offer no way to decide
// how fast they go out.
//
// The bug this pass exists to fix, restated because it is easy to reintroduce:
//
//   The first scheduling pass anchored each contact on its next PENDING step, without asking
//   whether that step was WORKABLE. For the 743 people whose connect went out but has not come
//   back accepted, the next pending step is a LinkedIn DM that is correctly blocked — so they were
//   paced into the queue as cards that say "waiting". A day's 25 slots held 14 blocked DMs and 5
//   Instagram warm-ups, and none of the 606 connects sitting there ready to send.
//
// So: pick each contact's first ELIGIBLE step, order those by channel priority, and hand out day
// slots. A queue you can't work is worse than an empty one — it trains you to ignore the queue.

import { db } from "@/lib/db";
import { fetchAllPages } from "@/lib/supabase";
import { CLOSED_CONTACT_STATUSES } from "@/lib/types";

const DAY_MS = 86_400_000;
const CLOSED = CLOSED_CONTACT_STATUSES as string[];

/**
 * Highest-value action first. A connect is the cheapest thing that grows the pipeline; an
 * Instagram warm-up is the last resort on someone who ignored everything else.
 *
 * `task` sits at the top because high-value prep GATES a personalised send — it blocks money.
 */
export const CHANNEL_PRIORITY: Record<string, number> = {
  task: 0,
  linkedin_dm: 1, // they accepted; this is the warmest thing on the board
  linkedin_connect: 2,
  phone: 3,
  instagram_dm: 4,
  instagram_engage: 5,
};

export const DEFAULT_PER_DAY = 25;

/**
 * The FLOOR for automatic (email) sends per day, not the ceiling.
 *
 * ⚠ THIS CONSTANT USED TO BE THE CEILING, AND IT WAS THROWING AWAY MOST OF THE LANE. Measured
 * 2026-09-08: the four mailboxes could safely send 120 emails that day (their warm-up caps, summed)
 * and pacing was dating 30. 182 contacts were sitting with copy already written and no send date.
 * The email lane has no scarce resource to protect — that is the LinkedIn lane, which has been
 * restricted six times — so a hand-set number below the mailboxes' own safe capacity was pure lost
 * volume.
 *
 * The real limiter is, and should be, the warm-up ramp in lib/email.ts (5/day climbing to target
 * over 30 days, per mailbox). autoPerDayDefault() reads it, so the pace follows the ramp on its own
 * as the domains age instead of needing this number edited every few weeks.
 */
export const DEFAULT_AUTO_PER_DAY = 30;

/**
 * How many email touches a day to schedule: whatever the mailboxes can safely carry.
 *
 * Never throws — a mailbox table that cannot be read falls back to the floor rather than pacing
 * the whole lane to zero.
 */
export async function autoPerDayDefault(): Promise<number> {
  try {
    const { getMailboxes } = await import("./email-send");
    const { mailboxCurrentCap } = await import("./email");
    const cap = (await getMailboxes())
      .filter((m) => m.status === "active" || m.status === "warming")
      .reduce((sum, m) => sum + mailboxCurrentCap(m), 0);
    return Math.max(DEFAULT_AUTO_PER_DAY, cap);
  } catch {
    return DEFAULT_AUTO_PER_DAY;
  }
}

interface TouchRow {
  id: string; contact_id: string; seq: number; status: string; due_at: string | null;
  auto: boolean; channel: string; outcome: string | null;
  depends_on_seq: number | null; depends_on_outcome: string | null; sequence_key: string;
}
interface ContactRow {
  id: string; hold: string | null; status: string; score: number | null; full_name: string | null;
}

export interface PacePlan {
  perDay: number;
  autoPerDay: number;
  /** How many people have a workable manual step waiting for a slot. */
  manual: number;
  /** How many have an automatic (email) step waiting for a slot. */
  auto: number;
  /** Channel mix of the first day's manual slots — the answer to "what will tomorrow look like". */
  mix: Record<string, number>;
  /** Days to clear the backlog at this pace. */
  manualDays: number;
  autoDays: number;
  /** The writes, ready to apply. */
  writes: { id: string; due_at: string }[];
  /**
   * Pending touches carrying a date that is no longer the contact's next eligible step. They must
   * be cleared, or a touch that stopped being next keeps surfacing in the queue forever.
   */
  stale: string[];
}

/**
 * Work out the schedule without writing anything.
 *
 * Reads every touch and every contact once. That is deliberate and it is NOT the render path —
 * this runs on an explicit "re-pace" press, not on page load. The dashboard's own arithmetic
 * ("606 connects = 24 days at 25/day") is done client-side off the funnel counts precisely so
 * nothing this heavy happens just to draw a number.
 */
export async function planPace(
  opts: { perDay?: number; autoPerDay?: number } = {}
): Promise<PacePlan> {
  const perDay = Math.max(1, Math.round(opts.perDay ?? DEFAULT_PER_DAY));
  // An explicit number still wins; the default now tracks the mailboxes' warm-up capacity.
  const autoPerDay = Math.max(1, Math.round(opts.autoPerDay ?? (await autoPerDayDefault())));

  const touches = await fetchAllPages<TouchRow>((f, t) => db.from("touches")
    .select("id,contact_id,seq,status,due_at,auto,channel,outcome,depends_on_seq,depends_on_outcome,sequence_key")
    .range(f, t));
  const contacts = await fetchAllPages<ContactRow>((f, t) => db.from("contacts")
    .select("id,hold,status,score,full_name").range(f, t));

  const per = new Map<string, TouchRow[]>();
  for (const t of touches) {
    const a = per.get(t.contact_id) ?? [];
    a.push(t);
    per.set(t.contact_id, a);
  }

  const manual: { t: TouchRow; c: ContactRow }[] = [];
  const auto: { t: TouchRow; c: ContactRow }[] = [];
  for (const c of contacts) {
    if (c.hold || CLOSED.includes(c.status)) continue; // parked, or the sequence already ended
    const next = firstEligible(per.get(c.id) ?? []);
    if (!next) continue;
    (next.auto ? auto : manual).push({ t: next, c });
  }

  manual.sort((a, b) =>
    (CHANNEL_PRIORITY[a.t.channel] ?? 9) - (CHANNEL_PRIORITY[b.t.channel] ?? 9) ||
    (b.c.score ?? 0) - (a.c.score ?? 0));
  auto.sort((a, b) => (b.c.score ?? 0) - (a.c.score ?? 0));

  const dayStart = new Date();
  dayStart.setHours(9, 0, 0, 0);
  const slotTime = (i: number, cap: number): string => {
    const day = Math.floor(i / cap);
    const within = (i % cap) * Math.floor((8 * 60) / cap); // spread across an 8-hour working day
    return new Date(dayStart.getTime() + day * DAY_MS + within * 60_000).toISOString();
  };

  const writes: { id: string; due_at: string }[] = [];
  manual.forEach(({ t }, i) => writes.push({ id: t.id, due_at: slotTime(i, perDay) }));
  auto.forEach(({ t }, i) => writes.push({ id: t.id, due_at: slotTime(i, autoPerDay) }));

  const keep = new Set(writes.map((w) => w.id));
  // ⚠ ONLY UNSCHEDULE PEOPLE THIS PASS ACTUALLY SCHEDULED.
  //
  // "Every pending dated touch not in the writes is stale" swept up the contacts the loop above
  // deliberately SKIPPED — the parked ones. Their dates were cleared, and resumeContact() only
  // re-dates touches that are OVERDUE, so a contact unparked after a re-pace came back with no
  // dated touch at all: invisible to dueTouches(), to the queue, to the sender and to the funnel,
  // with nothing anywhere saying why, and no path back except another re-pace. Reproduced against
  // the live database on 2026-08-23 (7 touches dated → 7 cleared → 0 after resume).
  //
  // A contact this pass scheduled keeps exactly one dated touch. A contact it did not consider
  // keeps whatever schedule it already had.
  const scheduled = new Set([...manual, ...auto].map(({ c }) => c.id));
  const stale = touches
    .filter((t) => t.status === "pending" && t.due_at && !keep.has(t.id) && scheduled.has(t.contact_id))
    .map((t) => t.id);

  const mix: Record<string, number> = {};
  for (const { t } of manual.slice(0, perDay)) mix[t.channel] = (mix[t.channel] ?? 0) + 1;

  return {
    perDay, autoPerDay,
    manual: manual.length,
    auto: auto.length,
    mix,
    manualDays: Math.ceil(manual.length / perDay),
    autoDays: Math.ceil(auto.length / autoPerDay),
    writes, stale,
  };
}

/**
 * Apply a plan. Clears the stale dates FIRST — if the writes went in first, a touch that stopped
 * being next would keep its old date for the whole run and could be worked in the meantime.
 *
 * Every write re-checks `status = 'pending'`, so a touch completed by hand while this is running
 * is never dragged back onto the board.
 */
export async function applyPace(
  plan: PacePlan,
  onProgress?: (done: number, total: number, label: string) => void | Promise<void>
): Promise<{ cleared: number; dated: number }> {
  const total = plan.stale.length + plan.writes.length;
  let done = 0;

  for (let i = 0; i < plan.stale.length; i += 100) {
    const chunk = plan.stale.slice(i, i + 100);
    await db.from("touches").update({ due_at: null }).in("id", chunk).eq("status", "pending");
    done += chunk.length;
    await onProgress?.(done, total, "clearing stale dates");
  }

  for (let i = 0; i < plan.writes.length; i++) {
    const w = plan.writes[i];
    await db.from("touches").update({ due_at: w.due_at }).eq("id", w.id).eq("status", "pending");
    done++;
    // One heartbeat per 50 rows: often enough that the run never looks dead, rare enough that
    // the progress writes don't double the run's own database traffic.
    if (i % 50 === 0 || i === plan.writes.length - 1) await onProgress?.(done, total, "dating touches");
  }

  return { cleared: plan.stale.length, dated: plan.writes.length };
}

/**
 * A contact's first step that is pending AND whose dependency is satisfied.
 *
 * Mirrors isEligible() in lib/sequence-plan.ts minus the due-date test — this function decides
 * what the due date SHOULD be, so it cannot also require one.
 */
function firstEligible(ts: TouchRow[]): TouchRow | null {
  const sorted = [...ts].sort((a, b) => a.seq - b.seq);
  for (const t of sorted) {
    if (t.status !== "pending") continue;
    if (t.depends_on_seq != null) {
      const dep = sorted.find((s) => s.seq === t.depends_on_seq && s.sequence_key === t.sequence_key);
      if (dep && dep.status !== "done") continue;
      if (dep && t.depends_on_outcome && dep.outcome !== t.depends_on_outcome) continue;
    }
    return t;
  }
  return null;
}
