// How many connection requests may go out today.
//
// ⚠ READ THIS BEFORE RAISING A NUMBER.
//
// The account has been restricted SIX times (latest 2026-08-27, lifts 2026-08-29). Every one of
// them was the same enforcement system: the message says LinkedIn "hämtat en ovanligt stor mängd
// profilinformation" — the SCRAPING detector, which counts PROFILE PAGE LOADS cumulatively over
// weeks. It is not the invite limiter, and "I sent them one by one, by hand" is no defence: a
// connection request IS a profile load, and a hand-worked list of 60 a day builds the same
// cumulative count a headless scraper does. Restriction #5 was a Chrome extension scraping every
// profile Adam opened; that extension is gone, which leaves volume as the remaining lever.
//
// So the number below is not a throttle on the software — there is no software sending anything,
// every request is sent by hand in LinkedIn. It is the size of the list the board is willing to
// PUT IN FRONT OF HIM in a day. The old constants here (SAFE_DAILY_CONNECT = 120) were written
// for the MCP era, were imported by nothing after the pivot to manual, and are what this file
// used to say was safe. They were not.

/**
 * The day the current restriction lifts. The ramp below is measured from here, because an account
 * coming off a flag is on probation and its thresholds are lower than before it.
 * Local date — the machine is on Bali time and a "day" is Adam's day.
 */
export const RAMP_START = "2026-08-29";

/**
 * The steady-state ceiling once the ramp is served. Adam asked for ~30; this is 25 because the
 * post-restriction plan in his own KB caps at 20–25 (~100/week) and #6 arrived 22 days after #5 at
 * a higher rate than that. Raise it here, in one place, if he decides otherwise.
 */
export const DAILY_CONNECT_CEILING = 25;

/** Never above this, whatever anyone configures. Two restrictions in a month is the evidence. */
export const HARD_DAILY_CONNECT = 30;

/**
 * The ramp, from Adam's post-restriction plan: 8–10/day for three days, 15 through day seven,
 * then the ceiling. Day 1 is RAMP_START itself.
 */
const RAMP: { throughDay: number; allowance: number }[] = [
  { throughDay: 3, allowance: 8 },
  { throughDay: 7, allowance: 15 },
];

/** Local calendar day (not UTC) — the count resets at Adam's midnight, not at 07:00 his time. */
export function localDayKey(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Start of the local day, as an ISO instant — the boundary for "how many today". */
export function startOfLocalDay(d: Date = new Date()): string {
  const s = new Date(d);
  s.setHours(0, 0, 0, 0);
  return s.toISOString();
}

/** 1 on RAMP_START, 2 the next day, … 0 before it (the restriction has not lifted yet). */
export function rampDay(now: Date = new Date()): number {
  const start = new Date(`${RAMP_START}T00:00:00`);
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  return Math.floor((today.getTime() - start.getTime()) / 86_400_000) + 1;
}

/**
 * How many requests today's column is allowed to hold.
 *
 * Zero while the restriction is still in force — showing a day's list to an account that cannot
 * send is how a queue gets worked in one burst the hour it comes back, which is the single worst
 * thing to do to an account on probation.
 */
export function dailyConnectAllowance(now: Date = new Date()): number {
  const day = rampDay(now);
  if (day < 1) return 0;
  const step = RAMP.find((r) => day <= r.throughDay);
  return Math.min(step ? step.allowance : DAILY_CONNECT_CEILING, HARD_DAILY_CONNECT);
}

/** What the header says about why today's number is what it is. */
export function allowanceReason(now: Date = new Date()): string {
  const day = rampDay(now);
  if (day < 1) return "restricted until 29 Aug — send nothing";
  if (day <= 7) return `ramp day ${day} — back off the restriction`;
  return "steady state";
}

// ── unrelated helpers that live here for historical reasons ──────────────────────────────────
// Used by the EMAIL pipeline (lib/email-pipeline.ts), which is a different lane entirely — it
// sends over SMTP and touches no LinkedIn surface. Kept here because that is where it imports
// them from.

/** A randomized human-like pause (ms), so a send cadence is never metronomic. */
export function jitterMs(minSeconds = 12, maxSeconds = 35): number {
  return Math.round((minSeconds + Math.random() * (maxSeconds - minSeconds)) * 1000);
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
