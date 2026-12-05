// The 07:00 briefing — the five blocks Alessandro reads before he does anything else.
//
// WHY THIS IS NOT JUST /today
//
// /today (lib/agency-today.ts) is a SCREEN: it is browsed, it has bands and cards, and it assumes
// someone is looking at it. The briefing is a MESSAGE: it is generated once a morning, has to
// survive being pasted into a notification or a `claude -p` prompt, and answers five questions in
// a fixed order — to-dos today · what needs my OK · what is in the works · where am I waiting on a
// client · the sales radar. Same database, different shape, and deliberately a different file so
// changing the screen's layout can never change what the morning message says.
//
// COST DISCIPLINE. lib/brief.ts carries the scar: the Supabase egress cap was blown once by
// shipping rows to a dashboard. Every query here is bounded by a state filter that a finished row
// leaves forever (`state <> 'done'`, `status in ('running','blocked')`), so the working set stays
// small no matter how long the database runs. Nothing here polls, and nothing here is cached
// either — it is called at most once an hour by the cron, and by hand.
//
// THE SALES RADAR IS NOT REWRITTEN. buildBrief() already ranks outreach work by distance to money
// and has years of hard-won ordering rules in it. A second ranking would drift from it within a
// week, and then two screens would disagree about which call matters most. It is reused whole.

import { supabaseAdmin as db } from "./supabase";
import { buildBrief, type BriefTask, type BriefBlocker } from "./brief";
import { startRun, finishRun } from "./runs";
import { recentAutoClosures } from "./todo-evidence";
import type { Todo, WorkOrder } from "./tracking-types";

/** A to-do, flattened to exactly what a written line needs. */
export interface BriefingTodo {
  id: string;
  text: string;
  accountName: string | null;
  dueOn: string | null;
  priority: Todo["priority"];
  owner: Todo["owner"];
  state: Todo["state"];
  question: string | null;
  /** Whole days since it was created. The number that shames a waiting block into being worked. */
  ageDays: number;
  overdue: boolean;
  /** Which of /execute's three questions this landed in, when the loop has judged it (0033). */
  bucket: string | null;
}

export interface BriefingWorkOrder {
  id: string;
  title: string;
  accountName: string | null;
  status: WorkOrder["status"];
  stepDone: number;
  stepTotal: number;
  /** Mandatory in practice for a blocked order — see the note in renderBriefing(). */
  blockedReason: string | null;
  needs: string | null;
  updatedAt: string;
}

export interface Briefing {
  /** Bali-local day this briefing is FOR. Not a UTC date — Adam's morning, not the server's. */
  day: string;
  generatedAt: string;
  /** Mine, open, and either due today-or-earlier or flagged urgent. */
  todaysTodos: BriefingTodo[];
  /** Work orders stopped on a question for Adam. This block is the whole point of the loop. */
  needsMyOk: BriefingWorkOrder[];
  /** Work orders an agent is currently carrying. */
  inTheWorks: BriefingWorkOrder[];
  /** Handed to the client or parked, oldest first — the block that stops silent rot. */
  waitingOnClient: BriefingTodo[];
  /** buildBrief() verbatim: outreach work ordered by distance to money, plus its blockers. */
  salesRadar: { tasks: BriefTask[]; blockers: BriefBlocker[] };
  /**
   * Alessandro's third question — "can I NOT do it myself?" [00:57:14]. The /execute loop has
   * always computed this and used to throw it away; migration 0033 keeps it, so the morning
   * message can finally separate "an agent is on this" from "nobody but you can move this".
   */
  yoursAlone: BriefingTodo[];
  /**
   * What closed itself since yesterday, and what proved it.
   *
   * Reported, never silent. An automation that quietly empties your list is one you stop trusting
   * the first time it is wrong — and the whole point of the evidence loop is that Adam can argue
   * with any single closure the morning after it happens.
   */
  autoClosed: { text: string; evidence: string }[];
}

// Asia/Makassar (WITA) is a fixed UTC+8 with no DST, which is what makes the arithmetic below
// safe: the day boundary is always the same offset. lib/limits.ts's localDayKey() reads the
// MACHINE's timezone instead — correct while the machine is in Bali, wrong the moment Adam flies
// to Singapore, and the briefing must fire on his day either way. Same rule as the Makassar helper
// in lib/agency-today.ts; it is private there, so it is restated rather than exported across.
const BALI_OFFSET = "+08:00";

/** Bali-local hour the morning briefing is allowed to fire from. Alessandro's is 07:00. */
export const BRIEFING_HOUR = 7;

export function baliDayKey(d: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Makassar", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(d);
}

/** Hour 0-23 in Bali. The 07:00 gate reads this, never the server's clock. */
export function baliHour(d: Date = new Date()): number {
  return Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Makassar", hour: "2-digit", hour12: false }).format(d),
  );
}

/** The instant Bali midnight happened, as an ISO string — the "already ran today" boundary. */
export function baliStartOfDayIso(d: Date = new Date()): string {
  return new Date(`${baliDayKey(d)}T00:00:00${BALI_OFFSET}`).toISOString();
}

const DAY_MS = 86_400_000;
function daysSince(iso: string | null, now: number): number {
  if (!iso) return 0;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / DAY_MS)) : 0;
}

export async function buildBriefing(): Promise<Briefing> {
  const now = Date.now();
  const day = baliDayKey();

  // Four reads, all bounded, all in parallel. buildBrief() is the expensive one (it fans out to
  // getFunnel(), which is head-count-only behind a 60s cache) and it runs alongside the rest.
  const [{ data: todoRows }, { data: woRows }, { data: acctRows }, radar] = await Promise.all([
    db
      .from("todos")
      .select("id, account_id, text, due_on, owner, state, priority, question, created_at, bucket")
      .neq("state", "done")
      .order("created_at", { ascending: true }),
    db
      .from("work_orders")
      .select("id, account_id, title, steps, step_done, status, blocked_reason, needs, updated_at")
      .in("status", ["running", "blocked"])
      .order("updated_at", { ascending: false }),
    db.from("accounts").select("id, name"),
    buildBrief(),
  ]);

  const nameById = new Map(((acctRows ?? []) as { id: string; name: string }[]).map((a) => [a.id, a.name]));

  const todos: BriefingTodo[] = ((todoRows ?? []) as (Todo & { created_at: string; bucket: string | null })[]).map((r) => ({
    id: r.id,
    text: r.text,
    accountName: r.account_id ? nameById.get(r.account_id) ?? null : null,
    dueOn: r.due_on,
    priority: r.priority ?? "normal",
    owner: r.owner ?? "me",
    state: r.state ?? "open",
    question: r.question,
    ageDays: daysSince(r.created_at, now),
    bucket: r.bucket ?? null,
    // Due date comparison is a plain string compare against the BALI day key, because due_on is a
    // date column with no time in it. Comparing to a UTC date would move the overdue line by a
    // whole day for eight hours out of every twenty-four.
    overdue: !!r.due_on && r.due_on < day,
  }));

  // Block 1 — what I owe today. Not the whole backlog: only what is actually due (or earlier) or
  // explicitly urgent. A morning list that includes everything open is a list nobody finishes.
  const todaysTodos = todos
    .filter((t) => t.owner === "me" && t.state === "open")
    .filter((t) => t.priority === "urgent" || (t.dueOn !== null && t.dueOn <= day))
    .sort((a, b) => {
      if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
      if (a.priority !== b.priority) return a.priority === "urgent" ? -1 : 1;
      return (a.dueOn ?? "9999").localeCompare(b.dueOn ?? "9999");
    });

  const workOrders: BriefingWorkOrder[] = ((woRows ?? []) as WorkOrder[]).map((w) => ({
    id: w.id,
    title: w.title,
    accountName: w.account_id ? nameById.get(w.account_id) ?? null : null,
    status: w.status,
    stepDone: w.step_done ?? 0,
    stepTotal: Array.isArray(w.steps) ? w.steps.length : 0,
    blockedReason: w.blocked_reason,
    needs: w.needs,
    updatedAt: w.updated_at,
  }));

  // Blocks 2 and 3 come from the same read, split on status: 'blocked' means an agent stopped and
  // wants an answer (needs my OK), 'running' means it is still going (in the works).
  const needsMyOk = workOrders.filter((w) => w.status === "blocked");
  const inTheWorks = workOrders.filter((w) => w.status === "running");

  // Block 4 — the ball is with someone else. Oldest first: the value of this block is entirely in
  // the age number, because nothing else in the system ever says "this has sat with them 19 days".
  const waitingOnClient = todos
    .filter((t) => t.owner === "client" || t.state === "waiting")
    .sort((a, b) => b.ageDays - a.ageDays);

  // Block 6 — the work no agent can take off him. Alessandro's third question, persisted by 0033.
  const yoursAlone = todos
    .filter((t) => t.owner === "me" && t.state === "open" && t.bucket === "cannot_do")
    .sort((a, b) => b.ageDays - a.ageDays);

  // Block 7 — what closed itself overnight, so automation is never silent.
  const autoClosed = await recentAutoClosures(
    new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString(),
  ).catch(() => []);

  return {
    day,
    generatedAt: new Date().toISOString(),
    todaysTodos,
    needsMyOk,
    inTheWorks,
    waitingOnClient,
    salesRadar: { tasks: radar.tasks, blockers: radar.blockers },
    yoursAlone,
    autoClosed,
  };
}

/** "Clientco · " — the client prefix, omitted entirely when a row has no account. */
const who = (name: string | null): string => (name ? `${name} · ` : "");

/**
 * The briefing as plain text.
 *
 * Written for two readers that are both hostile to markup: a macOS notification, and a `claude -p`
 * prompt where fenced/bulleted structure competes with the instructions around it. So: no
 * markdown, no tables, fixed block order, and every block prints its own header even when empty —
 * an ABSENT block is ambiguous (did nothing need my OK, or did the query fail?), a block that says
 * "nothing" is not.
 */
/**
 * The five blocks, in Alessandro's order and his words [01:14:56]: "I get my to-dos from today, I
 * get what needs my okay, I get what's currently in the works, I get where am I waiting for a
 * client, and then I get the sales radar."
 *
 * Adam's framing of the same thing, 2026-09-07: "what is being built, what needs my confirmations,
 * and what I need to do manually myself." Those are /execute's three questions [00:57:14] — can I
 * do it, do I need to ask, can I not do it — so the middle of this message is now exactly those
 * three, in that order, and nothing else sits between them.
 */
export function renderBriefing(b: Briefing): string {
  const L: string[] = [];
  const pad = (n: number) => String(n);

  L.push(`BRIEFING — ${b.day}`);
  L.push("");

  L.push(`TO-DOS TODAY (${pad(b.todaysTodos.length)})`);
  if (!b.todaysTodos.length) L.push("  nothing due today.");
  for (const t of b.todaysTodos) {
    const flag = t.overdue ? `overdue ${t.ageDays}d` : t.priority === "urgent" ? "urgent" : (t.dueOn ?? "no date");
    L.push(`  [${flag}] ${who(t.accountName)}${t.text}`);
  }
  L.push("");

  L.push(`BEING BUILT (${pad(b.inTheWorks.length)})`);
  if (!b.inTheWorks.length) L.push("  nothing running.");
  for (const w of b.inTheWorks) {
    L.push(`  ${who(w.accountName)}${w.title} — ${w.stepDone}/${w.stepTotal}`);
  }
  L.push("");

  L.push(`NEEDS YOUR OK (${pad(b.needsMyOk.length)})`);
  if (!b.needsMyOk.length) L.push("  nothing waiting on you.");
  for (const w of b.needsMyOk) {
    L.push(`  ${who(w.accountName)}${w.title} — ${w.stepDone}/${w.stepTotal}`);
    // A blocked work order with no reason is indistinguishable from a crashed one, so say so out
    // loud rather than printing a silent blank. That sentence is the bug report.
    L.push(`      blocked: ${w.blockedReason ?? "NO REASON RECORDED — treat this as crashed."}`);
  }
  L.push("");

  L.push(`ONLY YOU CAN DO (${pad(b.yoursAlone.length)})`);
  if (!b.yoursAlone.length) L.push("  nothing judged yours alone — run /execute to sort the list.");
  for (const t of b.yoursAlone) {
    L.push(`  [${t.ageDays}d] ${who(t.accountName)}${t.text}`);
  }
  L.push("");

  L.push(`WAITING ON A CLIENT (${pad(b.waitingOnClient.length)})`);
  if (!b.waitingOnClient.length) L.push("  nothing sitting with anyone else.");
  for (const t of b.waitingOnClient) {
    L.push(`  [${t.ageDays}d] ${who(t.accountName)}${t.question ?? t.text}`);
  }
  L.push("");

  L.push(`SALES RADAR (${pad(b.salesRadar.tasks.length)})`);
  if (!b.salesRadar.tasks.length) L.push("  the pipeline is clear.");
  for (const t of b.salesRadar.tasks) {
    L.push(`  ${t.urgent ? "! " : "  "}${t.title}`);
    L.push(`      ${t.detail}`);
  }
  // Blockers last but inside the radar block: they are the reason a queue count above might be a
  // lie (an unrun migration, the kill switch, a dead autopilot), so they belong next to it.
  for (const bl of b.salesRadar.blockers) {
    L.push(`  BLOCKER: ${bl.title} — ${bl.detail}`);
  }

  if (b.autoClosed.length) {
    L.push("");
    L.push(`CLOSED ITSELF SINCE YESTERDAY (${pad(b.autoClosed.length)})`);
    // Named, with the proof, every single morning. If one of these is wrong Adam needs to see it
    // the day it happens, not discover a fortnight later that the board has been lying.
    for (const c of b.autoClosed) {
      L.push(`  ${c.text}`);
      L.push(`      ${c.evidence}`);
    }
  }

  return L.join("\n");
}

// ── the daily run ────────────────────────────────────────────────────────────

export interface BriefingRunResult {
  ran: boolean;
  /** Why it did not run, when it did not. Always populated on a skip. */
  skipped?: string;
  runId?: string;
  briefing?: Briefing;
  text?: string;
}

/**
 * Build the briefing and record it as an `agent_runs` row (kind 'briefing').
 *
 * The row is what makes "once per local day" enforceable — and it is also the only durable copy
 * of what the morning actually said, which matters when Adam asks two days later why something
 * was not on his list. The rendered text goes in `output` for exactly that reason.
 */
export async function runBriefing(): Promise<BriefingRunResult> {
  const { id } = await startRun("briefing", 1, "Morning briefing");
  try {
    const briefing = await buildBriefing();
    const text = renderBriefing(briefing);
    await finishRun(id, "done", { done: 1, total: 1, label: "Briefing" }, { output: text });
    return { ran: true, runId: id, briefing, text };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await finishRun(id, "error", { done: 0, total: 1, label: "Failed" }, { error });
    throw e;
  }
}

/**
 * The 07:00 Bali fire, hung off the EXISTING hourly cron.
 *
 * ⚠ THIS IS DELIBERATELY NOT A launchd AGENT.
 *
 * launchd agents cannot touch ~/Documents under macOS TCC. They exec-fail silently — no error
 * anywhere — and that is precisely how the email autopilot was dead for ten days in August with
 * nobody noticing. /api/cron/hourly is a crontab curl that has been running reliably for months,
 * so the briefing rides on it rather than inventing a second schedule that can fail invisibly.
 *
 * Two gates, and both are needed:
 *   • hour >= 07:00 Bali — the briefing is a morning message; firing it at 02:00 is noise.
 *   • no 'briefing' run since Bali midnight — the hourly tick fires ~17 more times after 07:00,
 *     and without this every one of them would rebuild and re-record it.
 *
 * The result: the FIRST tick at or after 07:00 local runs it, the rest are no-ops. A tick missed
 * (laptop asleep at 7) is self-healing — the next tick that lands still sees no run for today.
 */
/**
 * Has today's briefing already been recorded?
 *
 * Exported because the hourly tick uses the same fact to decide whether to run the EXPENSIVE
 * once-a-day work (the Gmail email backfill) — "the first tick at or after 07:00" is one condition
 * and it should be asked once, in one place, rather than reimplemented next to every daily job.
 */
export async function briefedToday(now: Date = new Date()): Promise<boolean> {
  const { data, error } = await db
    .from("agent_runs").select("id").eq("kind", "briefing")
    .gte("started_at", baliStartOfDayIso(now)).limit(1);
  // A read failure means "unknown", and unknown must not be treated as "not yet" — that would run
  // the expensive path on every tick for the rest of the day.
  if (error) return true;
  return !!data?.length;
}

export async function maybeRunDailyBriefing(now: Date = new Date()): Promise<BriefingRunResult> {
  const hour = baliHour(now);
  if (hour < BRIEFING_HOUR) {
    return { ran: false, skipped: `it is ${hour}:00 in Bali — the briefing fires from ${BRIEFING_HOUR}:00` };
  }

  const { data, error } = await db
    .from("agent_runs")
    .select("id")
    .eq("kind", "briefing")
    .gte("started_at", baliStartOfDayIso(now))
    .limit(1);

  // A read failure must NOT be treated as "no run today" — that turns a transient Supabase blip
  // into a second briefing, and the whole point of the ledger is that it is the one guard.
  if (error) return { ran: false, skipped: `could not check today's runs: ${error.message}` };
  if (data?.length) return { ran: false, skipped: "already briefed today", runId: (data[0] as { id: string }).id };

  return runBriefing();
}
