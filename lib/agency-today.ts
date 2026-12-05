// The agency half of /today — "what have I committed to, for whom, and what is stuck".
//
// lib/brief.ts already answers "who do I contact next", ordered by distance to money. It is a
// good answer to a different question. Once there are clients, the day is not made of outreach
// queues; it is made of commitments from calls, and the screen has to say which ones are mine
// today, which are sitting with the client, and which are blocked on something named.
//
// Rules carried over from brief.ts because they were learned the hard way:
//   * Every number is a count of THINGS, and named parts sum to the whole. Cards whose parts
//     don't add up are cards you stop reading.
//   * No row shipping. The Supabase egress cap has been blown once by sending rows to a
//     dashboard. This file makes TWO queries — open to-dos and live work orders — and both are
//     bounded by "not done", which is a small set by construction. Accounts and deals come from
//     one more call each. Nothing here polls.
//
// The split that makes the screen calming rather than alarming is owner: half of what is open on
// any given day is not Adam's to move. Surfacing 86 open items as one number is noise; surfacing
// "12 open, 5 at client" per account is a decision.

import { supabaseAdmin as db } from "./supabase";
import { computeMrr, dominantCurrency } from "./money";
import { wakeParkedTodos } from "./todo-wake";
import type { Account, Deal, Todo, WorkOrder } from "./tracking-types";

/**
 * Which half of the business a row belongs to.
 *
 * Adam, 2026-09-07: "what we have now is only outreach to-dos, so I want them separated from
 * client to-dos." They were one list because every account was a prospect, so the distinction cost
 * nothing to ignore — and the moment one client existed, chasing a cold lead and delivering paid
 * work sat in the same band with the same weight. They are different jobs with different stakes:
 * outreach work is speculative and interchangeable, client work is owed to someone who is paying.
 *
 * The split is `accounts.kind`.
 *
 * ⚠ `todos.account_id` IS NULLABLE, despite 0003 declaring it `not null` — a later migration
 * relaxed it, and `POST /api/todos/ingest` creates account-less rows whenever Adam pastes a note
 * without picking a client. Those go to `client` (7 Nov 2026): Today only shows the client lane,
 * labels an unfiled row "General", and a to-do added from Today's "+ Add" with no client picked
 * vanished into the hidden outreach lane the moment it was saved.
 */
export type TodayLane = "client" | "outreach";

/** A to-do plus the account name, which is all the UI needs to render a row. */
export interface TodayTodo {
  id: string;
  text: string;
  accountId: string | null;
  accountName: string | null;
  owner: Todo["owner"];
  state: Todo["state"];
  priority: Todo["priority"];
  dueOn: string | null;
  /**
   * Whole days from today to `dueOn`; negative when overdue, null when there is no date.
   * Computed here so "in 3 d" and the today/upcoming split can never disagree — both read the
   * same number, derived from the same Bali day key.
   */
  dueInDays: number | null;
  question: string | null;
  blockedReason: string | null;
  sourceUrl: string | null;
  sourceQuote: string | null;
  /** Whole days since the to-do was created. Drives the "10 d" age chip. */
  ageDays: number;
  /** Parked until this date. A row with one set is out of every count above — see `parked`. */
  snoozedUntil: string | null;
  snoozeReason: string | null;
  /** Past its due date. Computed here so the header counts and the chips can never disagree. */
  overdue: boolean;
  lane: TodayLane;
}

export interface TodayWorkOrder {
  id: string;
  title: string;
  accountId: string | null;
  accountName: string | null;
  status: WorkOrder["status"];
  stepDone: number;
  stepTotal: number;
  blockedReason: string | null;
  needs: string | null;
  updatedAt: string;
  lane: TodayLane;
}

/** One card in the PER CLIENT grid. Accounts with nothing open are omitted entirely. */
export interface TodayAccountCard {
  id: string;
  name: string;
  lane: TodayLane;
  kind: Account["kind"];
  /** Total open work: mine + at-client + team. The parts below sum to this. */
  open: number;
  mine: number;
  atClient: number;
  team: number;
  overdue: number;
  questions: number;
  blocked: number;
  /** Monthly recurring value, formatted by the caller. null when the account has no active deal. */
  mrr: number | null;
  currency: string;
}

export interface AgencyToday {
  /** Instant this was computed, so the header can say "as of 12:58" in the reader's timezone. */
  asOf: string;
  totals: { open: number; pressing: number; overdue: number; questions: number; upcoming: number };
  /** Mine, open, and either urgent, due today-or-earlier, or older than a week. */
  youToday: TodayTodo[];
  /**
   * Dated LATER than today. Real work, already scheduled, and deliberately not part of the day.
   *
   * Adam, 2026-09-09: "I want a separation of what needs to be done today and what is upcoming —
   * that should be separated from everything that needs to be done today, because I don't need to
   * do it today." The old split was pressing-vs-backlog on AGE, so twelve Clientco items dated the
   * 10th and the 11th all sat in today's band on the 9th, and the one thing that was actually due
   * had to be found among them. A future due date now beats every other signal: urgent doesn't
   * pull it forward, and neither does age. Nothing dated tomorrow is today's problem.
   *
   * It arrives on its own — on the due date the row falls out of here and into `youToday`, with no
   * click required. That is the whole promise of the band: put a date on it and stop carrying it.
   */
  upcoming: TodayTodo[];
  /** Everything else of mine that is open — the rest of the backlog, newest commitment first. */
  yourBacklog: TodayTodo[];
  /** Handed off or blocked, with no wake date. Shown so nothing silently rots with the other side. */
  waiting: TodayTodo[];
  /**
   * Deliberately parked, with the date it comes back. Separate from `waiting` because they are
   * different facts: waiting is "someone else has this and I don't know when", parked is "I decided
   * to leave this alone until the 29th". Blending them would put a decision back on the pile of
   * things that are quietly slipping, which is the whole thing parking exists to stop.
   */
  parked: TodayTodo[];
  inProgress: TodayWorkOrder[];
  accounts: TodayAccountCard[];
}

/** Local (Bali) day key, matching lib/limits.ts — a to-do due "today" must mean Adam's today. */
function localDayKey(d: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Makassar",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

/**
 * Whole days from `today` (a YYYY-MM-DD day key) to a due date. Negative = overdue, null = undated.
 *
 * Both sides are day keys parsed at UTC midnight, so this counts CALENDAR days and never drifts by
 * one across a timezone or a daylight-saving edge — "due tomorrow" has to mean tomorrow on the
 * screen, or the upcoming band is worse than no band.
 */
function dayGap(today: string, dueOn: string | null): number | null {
  if (!dueOn) return null;
  const a = Date.parse(`${today}T00:00:00Z`);
  const b = Date.parse(`${dueOn}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86_400_000);
}

function daysSince(iso: string, now: number): number {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.floor((now - t) / 86_400_000));
}

/**
 * "Pressing" is Alessandro's *drängen* — the subset that genuinely wants today. Everything is
 * urgent to a model asked to rank, so the definition is mechanical, not judged: flagged urgent,
 * or past due, or open long enough that it has clearly been avoided.
 */
const STALE_DAYS = 7;

function isPressing(t: TodayTodo): boolean {
  // A future due date is a veto, not a tiebreak. An item dated Friday is not pressing on Wednesday
  // however urgent it is or however long it has been open — it is scheduled, which is the opposite
  // of neglected. Rows like that are filtered out before this is called; the guard is here too so
  // the definition survives a future caller that forgets.
  if (t.dueInDays !== null && t.dueInDays > 0) return false;
  // DUE TODAY IS PRESSING. It was not, and the consequence was invisible until the upcoming band
  // made the day small enough to read: on 10 Sep, eight Clientco items dated the 10th — the whole
  // Friday prep — sat folded inside "Rest of outreach" because they were two days old and nobody
  // had flagged them urgent. A date is a promise about a day; the day it names is the one day it
  // has to be on the screen.
  return t.dueInDays === 0 || t.priority === "urgent" || t.overdue || t.ageDays >= STALE_DAYS;
}

export async function buildAgencyToday(): Promise<AgencyToday> {
  const now = Date.now();
  const today = localDayKey();

  // Wake first, read second. A park whose date has passed must be open work by the time this
  // function counts anything, or the screen spends a day disagreeing with the database.
  await wakeParkedTodos();

  // Two bounded queries. `state <> 'done'` is the bound — done work leaves the set forever, so
  // this stays small no matter how long the database runs.
  const [{ data: todoRows }, { data: woRows }, { data: acctRows }, { data: dealRows }] = await Promise.all([
    db
      .from("todos")
      .select("id, account_id, text, due_on, owner, state, priority, question, blocked_reason, source_url, source_quote, created_at, snoozed_until, snooze_reason")
      .neq("state", "done")
      .order("created_at", { ascending: true }),
    db
      .from("work_orders")
      .select("id, account_id, contact_id, title, steps, step_done, status, blocked_reason, needs, updated_at")
      // ⚠ 'failed' BELONGS HERE. It was not in this list, and the consequence was that work the
      // agent ATTEMPTED AND COULD NOT FINISH disappeared from every screen in the app.
      //
      // The arrangement /execute exists to serve is Adam's own: "you start creating that proposal
      // and I check it after." A run that fails and leaves no trace breaks the second half of it —
      // he is waiting to check something that was never made, and nothing tells him. Observed:
      // "Draft svar till Cole + fortsätt bygga konceptet" failed on 7 Sep and sat invisible while
      // the Cole to-do it was supporting came due.
      //
      // A failure is not noise to be filtered out of the day. It is the loudest thing the loop can
      // report, because it is the only state that needs a human to decide what happens next.
      // 'dismissed' (0044) is absent on purpose — it is the exit from this band. See the note there.
      .in("status", ["running", "blocked", "failed"])
      .order("updated_at", { ascending: false }),
    db.from("accounts").select("id, name, kind, status").neq("kind", "internal"),
    db.from("deals").select("account_id, amount, currency, interval, status").eq("status", "active"),
  ]);

  const accounts = (acctRows ?? []) as Pick<Account, "id" | "name" | "kind" | "status">[];
  const nameById = new Map(accounts.map((a) => [a.id, a.name]));
  /** kind → lane. A prospect's work is outreach; an unfiled to-do (no account) is Adam's own and shows on Today. */
  const laneById = new Map<string, TodayLane>(
    accounts.map((a) => [a.id, a.kind === "client" ? "client" : "outreach"]),
  );
  const laneOf = (accountId: string | null): TodayLane =>
    accountId ? laneById.get(accountId) ?? "outreach" : "client";

  const dealsByAccount = new Map<string, Deal[]>();
  for (const d of (dealRows ?? []) as Deal[]) {
    const list = dealsByAccount.get(d.account_id) ?? [];
    list.push(d);
    dealsByAccount.set(d.account_id, list);
  }

  const todos: TodayTodo[] = ((todoRows ?? []) as (Todo & { created_at: string })[]).map((r) => ({
    id: r.id,
    text: r.text,
    accountId: r.account_id,
    accountName: r.account_id ? nameById.get(r.account_id) ?? null : null,
    owner: r.owner ?? "me",
    state: r.state ?? "open",
    priority: r.priority ?? "normal",
    dueOn: r.due_on,
    question: r.question,
    blockedReason: r.blocked_reason,
    sourceUrl: r.source_url,
    sourceQuote: r.source_quote,
    ageDays: daysSince(r.created_at, now),
    dueInDays: dayGap(today, r.due_on),
    overdue: !!r.due_on && r.due_on < today,
    lane: laneOf(r.account_id),
    snoozedUntil: r.snoozed_until,
    snoozeReason: r.snooze_reason,
  }));

  // ── PARKED WORK LEAVES THE DAY ENTIRELY ─────────────────────────────────────────────────────
  // Not "shown greyed out", not "sorted to the bottom" — out of `todos` before a single number is
  // computed, so the header counts, the per-account cards and the lane bands cannot disagree about
  // it. A prospect who has told Adam she is waiting must not add 1 to "overdue" every morning; the
  // waiting was agreed, and a count that includes agreed waiting is a count he learns to ignore.
  //
  // It comes back on its own — wakeParkedTodos() ran at the top of this function.
  const parked = todos
    .filter((t) => !!t.snoozedUntil)
    .sort((a, b) => (a.snoozedUntil ?? "").localeCompare(b.snoozedUntil ?? ""));
  const parkedIds = new Set(parked.map((t) => t.id));
  const live = todos.filter((t) => !parkedIds.has(t.id));

  const mine = live.filter((t) => t.owner === "me" && t.state === "open");

  // Dated later than today leaves the day first — before pressing is even considered. See the note
  // on `upcoming` above: this is a veto, so nothing scheduled can be dragged back by age or flag.
  const upcoming = mine
    .filter((t) => t.dueInDays !== null && t.dueInDays > 0)
    .sort((a, b) => (a.dueInDays ?? 0) - (b.dueInDays ?? 0) || b.ageDays - a.ageDays);
  const upcomingIds = new Set(upcoming.map((t) => t.id));
  const due = mine.filter((t) => !upcomingIds.has(t.id));

  const pressing = due.filter(isPressing);
  const rest = due.filter((t) => !isPressing(t));

  // Pressing first, most overdue first, then oldest. The top of this list is the next thing done.
  pressing.sort((a, b) => {
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    if (a.priority !== b.priority) return a.priority === "urgent" ? -1 : 1;
    return b.ageDays - a.ageDays;
  });
  rest.sort((a, b) => a.ageDays - b.ageDays);

  const waiting = live
    .filter((t) => t.state === "waiting" || t.state === "blocked")
    .sort((a, b) => b.ageDays - a.ageDays);

  // Per-account roll-up. Only accounts with open work get a card — Alessandro hides the 21
  // clients with nothing open, and that is most of why his screen reads as finishable.
  const cards = new Map<string, TodayAccountCard>();
  for (const t of live) {
    if (!t.accountId) continue;
    const acct = accounts.find((a) => a.id === t.accountId);
    if (!acct) continue;

    let card = cards.get(t.accountId);
    if (!card) {
      const deals = dealsByAccount.get(t.accountId) ?? [];
      const mrr = computeMrr(deals);
      card = {
        id: acct.id,
        name: acct.name,
        kind: acct.kind,
        lane: acct.kind === "client" ? "client" : "outreach",
        open: 0,
        mine: 0,
        atClient: 0,
        team: 0,
        overdue: 0,
        questions: 0,
        blocked: 0,
        mrr: mrr > 0 ? mrr : null,
        currency: dominantCurrency(deals),
      };
      cards.set(t.accountId, card);
    }

    card.open++;
    if (t.owner === "me") card.mine++;
    else if (t.owner === "client") card.atClient++;
    else card.team++;
    if (t.overdue) card.overdue++;
    if (t.question) card.questions++;
    if (t.state === "blocked") card.blocked++;
  }

  // Most open work first; a paying account outranks an equal-sized unpaid one.
  const accountCards = [...cards.values()].sort(
    (a, b) => b.overdue - a.overdue || b.open - a.open || (b.mrr ?? 0) - (a.mrr ?? 0),
  );

  // A failure stays loud only while it is still the latest word on that job. Once a later run of the
  // SAME order (same title) has finished, or is running, the failure is history, not something to decide
  // (18 Nov 2026: 54 failed cards on Today, 47 of them already redone, e.g. four "What to answer Simon
  // Pryce" from an expired login, all superseded by the run at 04:30).
  const failedRows = ((woRows ?? []) as WorkOrder[]).filter((w) => w.status === "failed");
  const supersededIds = new Set<string>();
  if (failedRows.length) {
    const titles = [...new Set(failedRows.map((w) => w.title))];
    const { data: laterRows } = await db
      .from("work_orders")
      .select("title, status, updated_at")
      .in("title", titles)
      .in("status", ["done", "running", "blocked"]);
    const latestOk = new Map<string, string>();
    for (const r of (laterRows ?? []) as { title: string; updated_at: string }[]) {
      if ((latestOk.get(r.title) ?? "") < r.updated_at) latestOk.set(r.title, r.updated_at);
    }
    // and one card per job: the same order failing four times is one problem, shown by its newest failure
    const newestFailed = new Map<string, string>();
    for (const w of failedRows) {
      if ((newestFailed.get(w.title) ?? "") < (w.updated_at ?? "")) newestFailed.set(w.title, w.updated_at ?? "");
    }
    for (const w of failedRows) {
      if ((w.updated_at ?? "") < (newestFailed.get(w.title) ?? "")) { supersededIds.add(w.id); continue; }
      const ok = latestOk.get(w.title);
      if (ok && ok > (w.updated_at ?? "")) supersededIds.add(w.id);
    }
  }

  const inProgress: TodayWorkOrder[] = ((woRows ?? []) as WorkOrder[]).filter((w) => !supersededIds.has(w.id)).map((w) => ({
    id: w.id,
    title: w.title,
    accountId: w.account_id,
    accountName: w.account_id ? nameById.get(w.account_id) ?? null : null,
    status: w.status,
    stepDone: w.step_done ?? 0,
    stepTotal: Array.isArray(w.steps) ? w.steps.length : 0,
    blockedReason: w.blocked_reason,
    needs: w.needs,
    updatedAt: w.updated_at,
    // a job on a prospect's card (Prepare value, Make carousel, Recut clip…) is the outreach machine's own work, not client work (30 Nov 2026:
    // 22 such jobs filled Today's "In progress", red and orange, none of them his to do)
    lane: !w.account_id && (w as WorkOrder & { contact_id?: string | null }).contact_id ? "outreach" : laneOf(w.account_id),
  }));

  return {
    asOf: new Date().toISOString(),
    totals: {
      open: live.length,
      pressing: pressing.length,
      overdue: live.filter((t) => t.overdue).length,
      questions: live.filter((t) => !!t.question).length,
      upcoming: upcoming.length,
    },
    youToday: pressing,
    upcoming,
    yourBacklog: rest,
    waiting,
    parked,
    inProgress,
    accounts: accountCards,
  };
}
