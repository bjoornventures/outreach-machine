// The daily execution brief — "what do I do today", as a flat ordered list.
//
// Every other page in this dashboard answers "what is the state of X". None of them answered the
// only question that matters on a Monday morning: what do I actually execute on, in what order.
//
// This file counts the WORK, not the accounts. Rules:
//   * Order is by DISTANCE TO MONEY, never by channel. A booked call beats a reply, a reply beats
//     a follow-up, a follow-up beats top-of-funnel lead work.
//   * A task only appears when there is something to do. An empty brief means the day is clear.
//   * Every number is a PEOPLE count, and where a queue is split into named parts, the parts sum
//     to the whole. A dashboard whose parts do not add up is one you stop believing.
//   * Nothing here pages rows. This is the most-loaded page in the app and the Supabase egress cap
//     has been blown once already by shipping rows to a dashboard; the whole outreach half of the
//     brief now costs ONE call — getFunnel(), which is head-only counts behind a 60s cache.
//
// The outreach lane used to read `leads` and `email_prospects` and link to /score, /source, /track,
// /brands and /email. Those tables are the legacy model and those pages are gone: the brief was
// showing stale counts behind links that 404'd. It reads the unified funnel now.

import { supabaseAdmin as db } from "./supabase";
import { getFunnel, type Stage } from "./funnel";
import { dayKey } from "./followup";
import { loomLane } from "./followups";
import { sanitizePlan } from "./value-plan";

export type BriefLane = "calls" | "replies" | "followups" | "outreach" | "admin";

export interface BriefTask {
  /** Stable key — used for React keys and for "done for today" dismissal later. */
  id: string;
  lane: BriefLane;
  /** The imperative. Always starts with a verb. */
  title: string;
  /** One line of why / what state they're in. */
  detail: string;
  count: number;
  href: string;
  /** urgent = someone is waiting on Adam. */
  urgent?: boolean;
  // No `progress` and no inline `action` any more. Both existed for the connect-request task —
  // a 25/day quota bar and a "mark all sent" button — and connect requests are no longer tracked
  // here at all. Every task now links to the page that performs it, which is the only place that
  // can honestly record the work as done.
  /** ISO instant this task is scheduled for. Formatted client-side, in the READER's timezone. */
  when?: string;
  /**
   * WHO this is about. Adam: "Re-book one call — I have no idea what call it is or for who."
   * A count alone makes you open another tab to find out, which is the thing this page exists to
   * stop. Named for anything under ~6 people; big queues stay anonymous because 169 names is noise.
   */
  who?: string[];
  /**
   * How many of `count` belong to TODAY. Absent means all of them do.
   *
   * ⚠ THIS IS THE DIFFERENCE BETWEEN A DAY AND A BACKLOG, AND THE PAGE WAS SHOWING A BACKLOG.
   *
   * Every queue task here reported its full depth as the thing to do: "Send 214 banner messages",
   * "Score 900 leads", "Answer 63 replies", "Review 126 weak-fit leads". Summed, the brief asked
   * for about 1,470 actions in one day. Not one of those numbers was wrong — they are all honest
   * counts of what is waiting — and the list was still useless, because a day that cannot be
   * finished cannot be started either. You open it, you cannot see a bottom, and you close it.
   *
   * The model this is copied from is Alessandro's own, from the 2026-09-06 call: he opens one
   * screen, it says twenty-three to-dos, and he works them. Twenty-three is not all the work his
   * agency owes anyone. It is the part of it that is today.
   *
   * So `count` keeps meaning exactly what it meant — everything waiting, the honest denominator —
   * and `todayCount` is what to actually do before tonight. The renderer leads with the second and
   * keeps the first behind it, so nothing is hidden and nothing is impossible.
   */
  todayCount?: number;
  /**
   * True when the work is ONE RUN, not N actions.
   *
   * Scoring, copy-writing and disqualification are batch jobs behind a button: "Score 900 leads" is
   * a single click, and printing 900 next to a verb made the cheapest item on the page look like
   * the most expensive one. Marked as a batch, the number becomes what it really is — queue depth,
   * not workload.
   */
  batch?: boolean;
}

/**
 * What a day of hand-worked LinkedIn holds, across every task that spends the same account.
 *
 * The banner openers, the DM cadence and the rest of the manual queue are three tasks and one
 * budget: they are all Adam, by hand, in the same LinkedIn account — the account that has been
 * restricted six times for cumulative profile loads (see lib/limits.ts, which sets the same
 * ceiling for connection requests and explains why raising it is not a tuning decision).
 *
 * Listing them separately at full depth implied 280 LinkedIn actions were available in a day. They
 * are not, at any price, and the brief should not be the one screen in the app that says otherwise.
 */
const LINKEDIN_DAY = 25;

/**
 * Replies to answer in a day.
 *
 * Replies are the most valuable rows in the funnel and the brief is right to put them near the top
 * — but sixty-three of them is a week, and calling it today's work is how sixty-three became
 * sixty-three. Twenty is a morning: enough to clear the oldest and still leave room for the calls
 * above it, which outrank replies on distance to money.
 */
const REPLIES_DAY = 20;

/** Spread one day's budget across the LinkedIn tasks in priority order, warmest first. */
function linkedInBudget(): (want: number) => number {
  let left = LINKEDIN_DAY;
  return (want: number) => {
    const take = Math.min(want, Math.max(0, left));
    left -= take;
    return take;
  };
}

export interface BriefBlocker {
  id: string;
  title: string;
  detail: string;
  /** POST here to clear it, when it's one click. */
  fixHref?: string;
}

export interface Brief {
  date: string;
  blockers: BriefBlocker[];
  tasks: BriefTask[];
  /**
   * Today's throughput.
   *
   * There is no DM quota any more. `DAILY_DM_TARGET = 25` paced a connect queue this dashboard no
   * longer owns — connects are worked from a list in chat and are not tracked — so a fixed 25 could
   * only ever invent work that wasn't due or hide work that was. The honest denominator is what is
   * actually due and unblocked right now.
   */
  scoreboard: {
    /** First emails to people never contacted before — the daily number that matters. */
    newToday: number;
    newTarget: number;
    /**
     * People MOVED today — a reply answered, a Loom sent, a call booked.
     *
     * The counterweight to `newToday`. Effort and outcome came apart in the most visible way
     * possible — 34 new people reached against a target of 25, one call in the diary — and a
     * scoreboard carrying only the effort number rewards sending more. Deliberately has no
     * target: how many conversations move is what the pipeline gives back, not something to
     * decide to do more of.
     */
    conversationsMoved: number;
    /** Manual touches Adam worked by hand today. */
    manualDone: number;
    /** Still due today. */
    manualDue: number;
    /** Of those, the ones whose dependency is satisfied — i.e. genuinely workable now. */
    manualWorkable: number;
    /** Emails the cron sent BY ITSELF today. Reported, never a to-do. */
    emailsSent: number;
    /** Today's total mailbox capacity, so `emailsSent` has a scale. */
    emailCapacity: number;
  };
  /** Everything currently in flight, for the "pipeline at a glance" row. */
  pipeline: {
    /** Messaged on LinkedIn, ball with them. */
    liWaiting: number;
    /** Email sequences open and running on their own. */
    emailRunning: number;
    loomsOut: number;
    callsBooked: number;
  };
  todos: { id: string; text: string; due_on: string | null; account_id: string | null; account_name: string }[];
}

type CountQ = PromiseLike<{ count: number | null }>;
const n = async (q: CountQ): Promise<number> => (await q).count ?? 0;
const meetings = () => db.from("meetings").select("*", { count: "exact", head: true });
const accounts = () => db.from("accounts").select("*", { count: "exact", head: true });
const contacts = () => db.from("contacts").select("*", { count: "exact", head: true });

/**
 * Which migrations are written but not yet applied.
 *
 * This used to be a hand-maintained list of one-column probes — and the list was the problem.
 * A migration only got a probe if someone remembered to write one, so 0010, 0011 and 0012
 * never had any, and nothing in the app could say whether they were live. 0013 sat unapplied
 * from 16 Aug with the feature it backed silently degrading.
 *
 * Now the ledger answers directly: every .sql file in supabase/migrations that has no row in
 * schema_migrations is pending, whether or not anyone thought to describe it. Strictly better,
 * and it stops drifting the moment a migration is added.
 *
 * Falls back to the bootstrap message when the ledger itself is missing, which is the one
 * genuinely hand-applied step (see 0018_schema_migrations.sql).
 */
async function pendingMigrations(): Promise<{ file: string; consequence: string }[]> {
  const { data, error } = await db.from("schema_migrations").select("version");
  if (error) {
    // A missing ledger is a real blocker; a transient network error must not invent one and
    // send Adam to run DDL he has already run.
    if (/does not exist|schema cache/i.test(error.message)) {
      return [{
        file: "0018_schema_migrations.sql",
        consequence: "The migration ledger isn't set up. Paste this one file into the Supabase SQL editor, then `npm run migrate` handles every migration after it automatically.",
      }];
    }
    return [];
  }

  const applied = new Set((data ?? []).map((r) => String(r.version)));
  let files: string[] = [];
  try {
    const { readdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    files = readdirSync(join(process.cwd(), "supabase", "migrations"))
      .filter((f) => f.endsWith(".sql")).sort();
  } catch {
    return [];
  }

  return files
    .filter((f) => !applied.has(f.replace(/\.sql$/, "")))
    .map((file) => ({
      file,
      consequence: "Written but not applied — whatever it backs is silently degraded until it runs. `npm run migrate`.",
    }));
}

/** The prospect fields the calls/chase tasks need. Read once, used by several tasks. */
interface ProspectLite {
  id: string; name: string; company: string | null; status: string;
  /** The join key for every automatic close. See the missing-email blocker below. */
  email: string | null;
  next_call_at: string | null; next_call_kind: string | null; next_call_confirmed: boolean | null;
  last_outbound_at: string | null; last_inbound_at: string | null;
  has_call_prep: boolean;
}

/** "Erik Thorn (Clientco Group)" — company in brackets only when it adds something. */
function label(p: { name: string; company: string | null }): string {
  if (!p.company || p.company === p.name) return p.name;
  return `${p.name} (${p.company})`;
}

const DAY = 86400000;
/** Whole days since an instant. */
const daysAgo = (iso: string): number => Math.floor((Date.now() - new Date(iso).getTime()) / DAY);
const hoursAgo = (iso: string): number => Math.floor((Date.now() - new Date(iso).getTime()) / 3600000);

/**
 * The stage clock (10 Nov 2026). Henrik Thorn, the best fit on the list, pressed yes on 6 Nov and had nothing four days later, and
 * no screen said so. Three things a day may not pass over in silence: a yes with no card, a page that is live but never went out,
 * and a page that was sent and then went quiet. Each one is a task with the name on it.
 * A Loom owed more than a day goes above everything, longest wait first (12 Nov 2026: Henrik had waited 128 h).
 */
async function dream100StageClock(): Promise<BriefTask[]> {
  const { data, error } = await db.from("contacts").select("id,full_name,updated_at,value_plan").eq("dream100", true)
    .in("value_plan->>status", ["yes", "loom_owed", "page_live", "sent", "booked"]).limit(400);
  if (error || !data) return [];
  const out: BriefTask[] = [];
  const loomsLate: { h: number; task: BriefTask }[] = [];
  for (const r of data as { id: string; full_name: string | null; updated_at: string; value_plan: unknown }[]) {
    const v = sanitizePlan(r.value_plan);
    const name = r.full_name ?? "someone";
    const href = `/people/${r.id}`;
    if ((v.status === "yes" || v.status === "loom_owed") && !v.page_sent_at) {
      const since = v.pressed?.at ?? v.yes_at ?? r.updated_at;
      const h = hoursAgo(since);
      if (Date.now() - new Date(since).getTime() > 24 * 3600_000) {
        loomsLate.push({ h, task: { id: `loom-${r.id}`, lane: "followups", urgent: true, title: `Record ${name}'s Loom — waiting ${h} h`,
          detail: `Said yes ${h < 48 ? "a day" : `${Math.floor(h / 24)} days`} ago and has had nothing since. Record it and send the page today.`, count: 1, href, who: [name] } });
        continue;
      }
      out.push({ id: `card-${r.id}`, lane: "followups", urgent: h >= 2, title: `Send the card to ${name}`,
        detail: `Said yes ${h < 48 ? `${h} h` : `${Math.floor(h / 24)} days`} ago and has had nothing since. The card goes out within 2 hours.`, count: 1, href, who: [name] });
      continue;
    }
    if (v.status === "page_live" && !v.page_sent_at) {
      out.push({ id: `page-unsent-${r.id}`, lane: "followups", urgent: true, title: `Send ${name}'s page`, detail: "The page is live but never went out.", count: 1, href, who: [name] });
      continue;
    }
    // the warmest thing on the list: they wrote back and nobody has answered (10 Nov 2026: Tobias and Anders wrote "intresserad" and sat unseen)
    if (v.reply?.at && (!v.answered_at || v.answered_at < v.reply.at)) {
      const h = hoursAgo(v.reply.at);
      out.push({ id: `answer-${r.id}`, lane: "replies", urgent: h >= 2, title: `Answer ${name}: they wrote back`,
        detail: `${h < 48 ? `${h} h` : `${Math.floor(h / 24)} days`} ago on ${v.reply.channel ?? "email"}: "${String(v.reply.snippet ?? "").replace(/\s+/g, " ").slice(0, 120)}". Book the call in the answer.`, count: 1, href: `/people/${r.id}#talk`, who: [name] });
      continue;
    }
    if (v.page_sent_at && !v.booked_at && !(v.reply?.at && v.reply.at > v.page_sent_at)) {
      // his answer is a touch too (markAnswered no longer moves checkin_at, 12 Nov 2026)
      const last = [v.page_sent_at, v.checkin_at, v.answered_at].filter((x): x is string => !!x).sort().pop()!;
      const d = daysAgo(last);
      if (d >= 3) out.push({ id: `stall-${r.id}`, lane: "followups", urgent: false, title: `Move ${name} on`,
        detail: `Page sent ${daysAgo(v.page_sent_at)} days ago, ${v.page_fu_n ?? 0} follow-up${(v.page_fu_n ?? 0) === 1 ? "" : "s"}, no reply, no booking. The next touch carries something new or closes it.`, count: 1, href, who: [name] });
    }
  }
  return [...loomsLate.sort((a, b) => b.h - a.h).map((x) => x.task), ...out.sort((a, b) => Number(!!b.urgent) - Number(!!a.urgent))];
}

/**
 * How long a silence is allowed to run before it becomes a to-do.
 * Vilgot Östlund no-showed on 13 Aug and the thread simply stopped — Adam's own words: "I know I
 * need to follow up with him now, but that's just a reminder in my head."
 */
const CHASE_AFTER_DAYS = 3;

/**
 * The prospect roster the calls lane runs on.
 *
 * Falls back to the pre-0016 column set if that migration hasn't been run yet. Without this the
 * whole select errors, `data` comes back null, and the calls lane silently EMPTIES — the re-book
 * task would vanish rather than merely losing its date, which is a worse failure than the one 0016
 * fixes. The blocker list still tells Adam to run it.
 */
async function prospectRoster(): Promise<{ data: unknown[] | null }> {
  const FULL = "id, name, company, email, status, next_call_at, next_call_kind, next_call_confirmed, last_outbound_at, last_inbound_at, has_call_prep:call_prep";
  const LEGACY = "id, name, company, email, status, has_call_prep:call_prep";
  const full = await db.from("accounts").select(FULL).eq("kind", "prospect");
  if (!full.error) return { data: full.data as unknown[] };
  const legacy = await db.from("accounts").select(LEGACY).eq("kind", "prospect");
  return { data: (legacy.data ?? null) as unknown[] | null };
}

export async function buildBrief(): Promise<Brief> {
  const today = dayKey(new Date());

  const [
    funnel,
    prospectRes, meetingsToProcess, meetingsUnmatched,
    liCallsBooked,
    todoRows, accountRows,
    waDue, waRoster,
    loomPeople,
  ] = await Promise.all([
    // ── The entire outreach half of the brief, in one call ──
    // getFunnel() already computes every stage, its label, its action and where the work is done,
    // and caches for 60s. Re-deriving any of these counts here would both cost a second round of
    // disk IO and let the brief and the Send page disagree about the same number.
    getFunnel(),

    // ── Calls ──
    // One read of the whole prospect roster instead of a count per stage. It's six rows, and every
    // calls-lane task needs the same fields — including the names, which counts can't give.
    prospectRoster(),
    n(meetings().eq("status", "matched")),
    n(meetings().eq("status", "unmatched")),

    // From `accounts`, NOT from any outreach status. An outreach "booked" records that a call was
    // once booked off that person and never moves again, so it still counted Elias (told him on the
    // call it wasn't a fit) and Carl (a partner, never a buyer). The account row is the live truth
    // about where someone actually stands.
    n(accounts().eq("kind", "prospect").in("status", ["call_booked", "sales_call_booked", "no_show"])),

    db.from("todos").select("id, text, due_on, account_id").eq("done", false),
    db.from("accounts").select("id, name"),

    // ── The warm nurtures ──
    // Two head-only counts, not rows. These people are the whole reason the brief exists on a
    // quiet day: nothing in the cold funnel reminds you about someone who already said yes, and
    // a weekly WhatsApp check-in has no cron behind it — it only happens if the day says so.
    n(contacts().eq("wa_status", "active").lte("wa_next_at", new Date().toISOString())),
    n(contacts().eq("wa_status", "active")),

    // The Loom lane as ROWS, not a count, because the follow-up task below needs the two numbers
    // the `loom_sent` stage cannot give: how many are actually due today, and how many have run
    // the sequence out. Bounded at 300 by loomLane() itself.
    loomLane(),
  ]);

  // Stage lookup. Every count below comes from a named stage rather than being recomputed, so the
  // brief can never drift from the Send page's version of the same number.
  const stage = (list: Stage[], key: string): number =>
    list.find((st) => st.key === key)?.count ?? 0;

  const toAnswer = stage(funnel.replies, "to_answer");
  const loomsOut = stage(funnel.replies, "loom_sent");
  const liToMessage = stage(funnel.send, "li_to_message");
  const liFollowup = stage(funnel.send, "li_followup");
  const liWaiting = stage(funnel.send, "li_messaged");
  const unscored = stage(funnel.leads, "unscored");
  const needsCopy = stage(funnel.leads, "needs_copy");
  const lowFit = stage(funnel.leads, "low_fit");
  const noChannel = stage(funnel.leads, "no_channel");

  // What's left in the manual queue once the two named LinkedIn tasks are taken out of it.
  //
  // manualWorkable is the WHOLE due-and-unblocked manual queue, and the banner and follow-up tasks
  // below are already carved out of it. Showing both un-netted would count the same people twice in
  // one list. Clamped at zero because the two are measured slightly differently — manualWorkable
  // applies the eligibility filter, the stage counts don't — and a negative remainder must read as
  // "nothing else", not as a number.
  const otherManual = Math.max(0, funnel.today.manualWorkable - liToMessage - liFollowup);

  // ── the warm follow-ups, as ONE number ──
  // WhatsApp check-ins and post-Loom follow-ups used to be two separate to-dos in two different
  // lanes, which asked Adam to hold two queues in his head before opening the one page that shows
  // both. They are the same action — open /outreach/followups and send what is due — so the brief
  // says it once. Due means due: `wa_next_at` and the pending touch's `due_at` have both passed.
  const nowIso = new Date().toISOString();
  const loomDue = loomPeople.filter((p) => p.next_at !== null && p.next_at <= nowIso).length;
  // Sequence spent and still silent. Not due — nothing will ever make them due again — but they
  // are the exact group that disappears if the page doesn't say so out loud.
  const loomExhausted = loomPeople.filter((p) => p.exhausted).length;
  const followupsDue = waDue + loomDue;

  // ── blockers: the things that make every queue below a lie ──
  const blockers: BriefBlocker[] = [];
  for (const m of await pendingMigrations()) {
    blockers.push({
      id: `migration-${m.file}`,
      title: `Migration ${m.file} hasn't been run`,
      detail: m.consequence,
      // No fixHref. This used to point at /outreach/migration, which no longer exists — a blocker
      // that sends you to a 404 is worse than one that just tells you to run `npm run migrate`.
    });
  }
  // The kill switch only ever locked the old LinkedIn and email machine (lib/outreach-send, lib/email-pipeline); the
  // Dream 100 sender never read it. With that machine stopped, "nothing sends" was false, so it is no blocker (7 Nov 2026).
  // No "the autopilot hasn't run" blocker any more (7 Nov 2026): the email cron was stopped on purpose on 4 Nov, so
  // that alarm could only ever tell Adam to reinstall something he switched off.

  // ── the people, resolved once ──
  // `has_call_prep` arrives as the jsonb value (or null) via the select alias; collapse to a boolean.
  const prospects = ((prospectRes.data ?? []) as unknown as (Omit<ProspectLite, "has_call_prep"> & { has_call_prep: unknown })[])
    .map((p) => ({ ...p, has_call_prep: p.has_call_prep != null }));

  /**
   * People whose account carries no email address.
   *
   * ⚠ AN ACCOUNT WITHOUT AN EMAIL IS INVISIBLE TO EVERY AUTOMATIC CLOSE IN THE SYSTEM.
   *
   * The address is the join key, and three separate mechanisms use it and nothing else: the Cal.com
   * booking sync matches an attendee to an account by email (lib/account-calls.ts), the Google
   * Calendar sync does the same (lib/google-calendar.ts), and the to-do evidence loop closes a
   * commitment by finding the meeting or the sent message that proves it happened
   * (lib/todo-evidence.ts). Miss the address and all three fail silently on that person: their
   * calls never attach, their to-dos never tick themselves off, and the row simply looks quiet.
   *
   * Not hypothetical, and not small. The hourly log has been reporting `gcal unmatched: 8` out of
   * nine events every tick — eight of nine calendar events could not be attributed to anybody —
   * alongside `emails missing: 5`. backfillAccountEmails() runs first in that same tick and fills
   * what Cal.com and the sent folder can prove; whatever is left needs a human to type it, and
   * nothing was asking. A blocker, not a task, because it makes the counts below wrong rather than
   * adding work to the day: it is thirty seconds of typing that repairs the machine.
   *
   * Only prospects with a live relationship. A not_a_fit with no address is not a problem.
   */
  const DEAD = ["not_a_fit", "lost", "won", "partner"];
  const noEmail = prospects.filter((p) => !p.email && !DEAD.includes(p.status));
  if (noEmail.length > 0) {
    blockers.push({
      id: "prospects-no-email",
      title: `${noEmail.length} ${noEmail.length === 1 ? "person has" : "people have"} no email on file`,
      detail: `${noEmail.map(label).join(", ")} — their calls can't attach and their to-dos can't close `
        + "themselves, because the email address is what every automatic match keys on. Add it on their profile.",
      fixHref: "/prospects",
    });
  }

  const inTwoWeeks = Date.now() + 14 * DAY;
  const upcoming = prospects
    .filter((p) => p.next_call_at && new Date(p.next_call_at).getTime() > Date.now() - 2 * 3600_000
      && new Date(p.next_call_at).getTime() < inTwoWeeks)
    .sort((a, b) => (a.next_call_at ?? "").localeCompare(b.next_call_at ?? ""));

  /**
   * The call whose time has passed and whose outcome nobody recorded.
   *
   * `upcoming` deliberately drops anything more than two hours old, and nothing picked it up
   * afterwards — so a booked call fell off Today two hours after it started and the prospect went
   * back to looking like an ordinary row. With one call booked in the entire business, that is the
   * single most expensive thing this page can lose. Erik's 21 Aug slot was invisible by the 21st.
   *
   * Two weeks is the window: older than that and the status is stale for other reasons, and a task
   * you have already ignored ten times is noise.
   */
  const awaitingOutcome = prospects.filter((p) => {
    if (!p.next_call_at) return false;
    if (!["call_booked", "sales_call_booked"].includes(p.status)) return false;
    const t = new Date(p.next_call_at).getTime();
    return t < Date.now() - 2 * 3600_000 && t > Date.now() - 14 * DAY;
  });

  // Booked but not accepted by them. This is the state that precedes every no-show — Erik's invite
  // sat on "needsAction" before each of his two reschedules — so it gets its own task, not a footnote.
  const unconfirmed = upcoming.filter((p) => !p.next_call_confirmed);

  const rebookList = prospects.filter((p) => p.status === "no_show");

  // Silence on Adam's side of the ledger: he wrote last, they never answered, and it has been long
  // enough to chase. `last_outbound_at`/`last_inbound_at` exist precisely so this is answerable —
  // one `last_touch_at` could not tell "they just replied" from "I have chased three times".
  const awaitingReply = prospects
    .filter((p) => {
      if (!p.last_outbound_at) return false;
      if (p.last_inbound_at && p.last_inbound_at > p.last_outbound_at) return false;   // ball is with Adam, not them
      // no_show is covered by the re-book task below; listing them twice is noise.
      if (["won", "lost", "not_a_fit", "partner", "no_show"].includes(p.status)) return false;
      return daysAgo(p.last_outbound_at) >= CHASE_AFTER_DAYS;
    })
    .sort((a, b) => (a.last_outbound_at ?? "").localeCompare(b.last_outbound_at ?? ""));

  // ── the list ──
  //
  // Order = DISTANCE TO MONEY, and nothing else:
  //   1. calls today and the prep owed on them   — already worth something
  //   2. replies waiting on an answer            — the most expensive thing to leave sitting
  //   3. LinkedIn: accepted-and-owed-a-banner, then follow-ups due
  //   4. the rest of the manual queue
  //   5. email — REPORTED, never a task; it sends itself
  //   6. lead work (score / write copy)          — top of funnel, furthest from a signed client
  // One LinkedIn day, spent warmest-first across the three tasks below. See LINKEDIN_DAY.
  const liDay = linkedInBudget();
  const stageClock = await dream100StageClock();

  const raw: (BriefTask | null)[] = [
    // ── 0. the stage clock: a yes with no card, a page never sent, a page gone quiet ──
    ...stageClock,

    // ── 1. the diary, named ──
    // One task per upcoming call. Not "prep 1 booked call" — WHO, WHICH call, WHEN, and whether the
    // plan exists. This is the whole reason the page exists.
    ...upcoming.map((p): BriefTask => {
      const sales = p.next_call_kind === "sales";
      const days = Math.round((new Date(p.next_call_at!).getTime() - Date.now()) / DAY);
      const soon = days <= 1;
      return {
        id: `call-${p.id}`, lane: "calls" as const, urgent: soon || !p.has_call_prep,
        title: `${sales ? "Sales call" : "Discovery call"} — ${label(p)}`,
        when: p.next_call_at!,
        detail: [
          p.has_call_prep ? "Plan written." : (sales
            ? "No plan yet — the concept walk and the price both have to be decided before you dial."
            : "No plan yet — generate it from their Prep tab."),
          p.next_call_confirmed ? null : "⚠ they haven't accepted the invite.",
        ].filter(Boolean).join(" "),
        count: Math.max(0, days), href: `/prospects/${p.id}`,
        who: [label(p)],
      };
    }),

    // A call that has already happened, still sitting on "booked". Either it went ahead and the
    // next step is a proposal, or it did not and the next step is a re-book — and neither happens
    // while the row says nothing. This is the only task in the list that is worth money today.
    ...awaitingOutcome.map((p): BriefTask => ({
      id: `call-outcome-${p.id}`, lane: "calls" as const, urgent: true,
      title: `Log what happened — ${label(p)}`,
      detail: `The ${p.next_call_kind === "sales" ? "sales" : "discovery"} call was ${
        daysAgo(p.next_call_at!) === 0 ? "earlier today" : `${daysAgo(p.next_call_at!)}d ago`
      } and the stage hasn't moved. Set the outcome, then book the next step or mark the no-show.`,
      when: p.next_call_at!,
      count: 1, href: `/prospects/${p.id}`,
      who: [label(p)],
    })),

    unconfirmed.length > 0 ? {
      id: "chase-invites", lane: "calls", urgent: true,
      title: `Get ${unconfirmed.length} invite${unconfirmed.length === 1 ? "" : "s"} accepted`,
      detail: "Sent but not accepted. An unaccepted invite is not a booked call — nudge them today.",
      count: unconfirmed.length, href: "/prospects",
      who: unconfirmed.map(label),
    } : null,

    // Someone Adam wrote to who never answered. The reminder he was keeping in his head.
    awaitingReply.length > 0 ? {
      id: "chase-silent", lane: "calls", urgent: true,
      title: `Follow up with ${awaitingReply.map((p) => p.name.split(" ")[0]).join(", ")}`,
      detail: awaitingReply
        .map((p) => `${p.name.split(" ")[0]}: ${daysAgo(p.last_outbound_at!)}d since your last message, no reply`)
        .join(" · "),
      count: awaitingReply.length, href: "/prospects",
      who: awaitingReply.map(label),
    } : null,

    rebookList.length > 0 ? {
      id: "rebook", lane: "calls", urgent: true,
      title: `Re-book ${rebookList.map(label).join(", ")}`,
      detail: rebookList
        .map((p) => p.last_outbound_at
          ? `${p.name.split(" ")[0]}: no-showed, and it's ${daysAgo(p.last_outbound_at)}d since your last message`
          : `${p.name.split(" ")[0]}: no-showed`)
        .join(" · "),
      count: rebookList.length, href: "/prospects",
      who: rebookList.map(label),
    } : null,

    // ── 2. someone already answered ──
    // The single most expensive thing to leave sitting. A reply that goes cold costs more than any
    // number of unsent cold messages.
    toAnswer > 0 ? ((today = Math.min(toAnswer, REPLIES_DAY)) => ({
      id: "replies-to-answer", lane: "replies" as const, urgent: true,
      // The TITLE counts today, not the queue. It used to say "Answer 63 replies" beside a badge
      // reading 20, which is one row disagreeing with itself about what it is asking for.
      title: `Answer ${today} repl${today === 1 ? "y" : "ies"}`,
      detail: "They wrote back and are still waiting. Reply, or record the Loom.",
      count: toAnswer, todayCount: today, href: "/outreach/replies",
    }))() : null,

    // ── 3. the warm nurtures, ahead of every cold follow-up ──
    // Alessandro's mechanic: "if you have 20 or 30 people on WhatsApp, just by following up on a
    // weekly basis it's gonna land you a client." It is first in the lane because these are the
    // only follow-ups in the system with nothing automatic behind them — no cron sends them. They
    // happen because the brief says they do, or they do not happen.
    //
    // ONE row, not two. WhatsApp and the post-Loom sequence are different cadences but the same
    // action: open the page and send what is due. The channel breakdown belongs in the detail
    // line, not in a second thing to remember.
    followupsDue > 0 || loomExhausted > 0 ? {
      id: "followups-due", lane: "followups" as const, urgent: followupsDue > 0,
      title: followupsDue > 0
        ? `${followupsDue} follow-up${followupsDue === 1 ? "" : "s"} due`
        : `${loomExhausted} Loom${loomExhausted === 1 ? " has" : "s have"} run out of sequence`,
      // Due out of roster, per channel — "3 of 30 on WhatsApp" says both what to do now and how
      // big the list behind it is, in one clause. A channel with nothing due is left out entirely
      // rather than reported as a zero, which read like something was broken.
      detail: [
        waDue > 0 ? `${waDue} of ${waRoster} on WhatsApp` : null,
        loomDue > 0 ? `${loomDue} of ${loomPeople.length} on the Loom sequence` : null,
        loomExhausted > 0
          ? `${loomExhausted} ${loomExhausted === 1 ? "Loom is" : "Looms are"} out of sequence and `
            + "will never come due again"
          : null,
      ].filter(Boolean).join(", ") + ".",
      count: followupsDue, href: "/outreach/followups",
    } : null,

    // ── 3b. LinkedIn: accepted first, then the cadence ──
    // Someone who just accepted is warm for about a day. This sits above every other follow-up.
    liToMessage > 0 ? ((today = liDay(liToMessage)) => ({
      id: "li-banner", lane: "followups" as const, urgent: true,
      title: today > 0
        ? `Send ${today} banner message${today === 1 ? "" : "s"}`
        : "Banner openers — the LinkedIn day is spent",
      detail: today > 0
        ? "They accepted the connection and are owed the opener. It goes stale within a day."
        : "Owed the opener, but today's LinkedIn budget has gone to warmer rows. First thing tomorrow.",
      count: liToMessage, todayCount: today, href: "/outreach",
    }))() : null,

    liFollowup > 0 ? ((today = liDay(liFollowup)) => ({
      id: "li-followups", lane: "followups" as const,
      title: today > 0
        ? `Send ${today} LinkedIn follow-up${today === 1 ? "" : "s"}`
        : "LinkedIn follow-ups — nothing left in today's budget",
      detail: today > 0
        ? "Due now in the DM cadence."
        : "Due in the cadence, but the openers above have the day. They keep.",
      count: liFollowup, todayCount: today, href: "/outreach",
    }))() : null,

    // ── 4. the rest of the manual queue ──
    // Net of the two tasks above, so the list never counts the same person twice.
    otherManual > 0 ? ((today = liDay(otherManual)) => ({
      id: "manual-queue", lane: "followups" as const,
      title: today > 0
        ? `Work ${today} more manual touch${today === 1 ? "" : "es"}`
        : "Manual queue — nothing left in today's budget",
      detail: today > 0
        ? "Due now and unblocked — everything in the do-now list that isn't named above."
        : "Due and unblocked, but the warmer LinkedIn rows above have the day.",
      count: otherManual, todayCount: today, href: "/outreach",
    }))() : null,

    // ── 5. email is AUTOMATIC ──
    // Deliberately NOT a task. The cron sends it; putting "send 6 emails" in a to-do list creates
    // work Adam cannot do and would tick itself off behind his back. It's reported in the
    // scoreboard as "6 sent by themselves this morning" and nowhere else.

    // ── 6. leads: the top of the funnel, furthest from a signed client ──
    unscored > 0 ? {
      id: "leads-unscored", lane: "outreach",
      title: `Score ${unscored} lead${unscored === 1 ? "" : "s"}`,
      detail: "Sourced but never scored — nothing can be written until they are.",
      count: unscored, batch: true, href: "/outreach/leads",
    } : null,

    needsCopy > 0 ? {
      id: "leads-needs-copy", lane: "outreach",
      title: `Write copy for ${needsCopy} lead${needsCopy === 1 ? "" : "s"}`,
      detail: "Scored and kept — they just need the message written.",
      count: needsCopy, batch: true, href: "/outreach/leads",
    } : null,

    lowFit > 0 ? {
      id: "leads-low-fit", lane: "admin",
      title: `Review ${lowFit} weak-fit lead${lowFit === 1 ? "" : "s"}`,
      detail: "Scored C. Disqualify them or nothing else in the funnel gets cleaner.",
      count: lowFit, batch: true, href: "/outreach/leads",
    } : null,

    noChannel > 0 ? {
      id: "leads-no-channel", lane: "admin",
      title: `Find a channel for ${noChannel} lead${noChannel === 1 ? "" : "s"}`,
      detail: "No email and no LinkedIn URL — unreachable until one is found, or dropped.",
      count: noChannel, href: "/outreach/sourcing",
    } : null,

    meetingsToProcess > 0 ? {
      id: "process-meetings", lane: "admin",
      title: `Process ${meetingsToProcess} recorded call${meetingsToProcess === 1 ? "" : "s"}`,
      detail: "Pulls out the to-dos and the knowledge base entries.",
      count: meetingsToProcess, batch: true, href: "/meetings",
    } : null,

    meetingsUnmatched > 0 ? {
      id: "attach-meetings", lane: "admin",
      title: `Attach ${meetingsUnmatched} unmatched call${meetingsUnmatched === 1 ? "" : "s"}`,
      detail: "Fathom synced them but they don't belong to anyone yet.",
      count: meetingsUnmatched, href: "/meetings",
    } : null,
  ];

  const tasks = raw.filter((t): t is BriefTask => t !== null);

  const nameOf = new Map(((accountRows.data ?? []) as { id: string; name: string }[]).map((a) => [a.id, a.name]));
  const todos = ((todoRows.data ?? []) as { id: string; text: string; due_on: string | null; account_id: string | null }[])
    .filter((t) => !t.due_on || t.due_on <= today)
    .sort((a, b) => (a.due_on ?? "9999").localeCompare(b.due_on ?? "9999"))
    .slice(0, 15)
    .map((t) => ({ ...t, account_name: t.account_id ? nameOf.get(t.account_id) ?? "—" : "General" }));

  return {
    date: today,
    blockers,
    tasks,
    scoreboard: {
      manualDone: funnel.today.manualDone,
      manualDue: funnel.today.manualDue,
      manualWorkable: funnel.today.manualWorkable,
      // Sent BY THE CRON, not by Adam. funnel counts both books — the legacy cron still logs to
      // email_messages while the new pipeline logs to messages, and counting only one showed
      // "0 sent today" on a day the mailboxes had visibly sent eight.
      emailsSent: funnel.today.emailsSent,
      emailCapacity: funnel.today.emailCapacity,
      // The number Adam steers by, on both pages so they cannot disagree. "Emails sent" mixes
      // first touches with follow-ups; on a day when four went out and one opened a
      // relationship, the combined figure said 4 and meant nothing.
      newToday: funnel.newToday.count,
      newTarget: funnel.newToday.target,
      // The second number, from the same source, so /today and the Send tab cannot disagree.
      conversationsMoved: funnel.conversationsMoved.count,
    },
    pipeline: {
      liWaiting,
      emailRunning: funnel.email.running,
      loomsOut,
      callsBooked: liCallsBooked,
    },
    todos,
  };
}
