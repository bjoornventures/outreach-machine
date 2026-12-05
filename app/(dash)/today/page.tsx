"use client";

// Today — the one screen. Log in, know everything there is to do.
//
// This page has been rewritten twice, and it is worth writing down why, because both previous
// versions were locally reasonable:
//
//   v1 was a CRM roll-up over `accounts` (MRR / needs attention / top prospects). With no clients
//   and no deals every tile read 0 while the real workload sat three tabs away.
//   v2 replaced it with the outreach brief — a flat list ordered by distance to money. Correct for
//   an operation that is only outreach, and wrong the moment there are commitments from calls,
//   because it can only ever show queues.
//
// v3 is the agency view. Its shape comes from Alessandro's /agency/heute: the pressing things that
// are MINE, the work in flight with its blockers spelled out, and a card per client showing open
// work split into mine vs theirs. The outreach brief is still here in full, collapsed at the
// bottom, because it is a lane of the day and not the day.
//
// The one rule that makes it calming rather than alarming: work owned by the client never appears
// in "you today". Half of what is open on any given day is not Adam's to move, and a list that
// blends the two stops meaning "what I do now".

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle, CalendarClock, CheckCircle2, ChevronDown, Circle, Clock, ExternalLink, Loader2,
  Pencil, Plus, Quote, RefreshCw, Trash2, X,
} from "lucide-react";
import { useDash } from "@/components/DashContext";
import { ExecuteButton } from "@/components/today/ExecuteButton";
import { DoNow } from "@/components/today/DoNow";
import { ContentDueStrip } from "@/components/planner/ContentPlanner";
import { formatMoney } from "@/lib/money";
import { t, CHROME, TONE, type Tone } from "@/lib/ui-tokens";
import type { AgencyToday, TodayAccountCard, TodayTodo, TodayWorkOrder } from "@/lib/agency-today";

export default function TodayPage() {
  const [data, setData] = useState<AgencyToday | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sweeping, setSweeping] = useState(false);
  // Said under the button, not in the page-level error (which only shows while the page has no data).
  const [sweepMsg, setSweepMsg] = useState<string | null>(null);
  // A tick, edit, park or delete that the server refused: one short line, so a row never silently comes back.
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  // Ticked rows vanish from the next payload; holding their ids keeps the row from flashing back
  // in during the reload, which reads as "the click didn't take".
  const [settling, setSettling] = useState<Set<string>>(new Set());
  const { openQuickTodo, reload: reloadDash } = useDash();

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/agency-today");
      const d = await res.json().catch(() => ({}));
      if (res.ok) { setData(d as AgencyToday); setLoadError(null); }
      else setLoadError(d.error ?? `HTTP ${res.status}`);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "connection error");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function sweep() {
    setSweeping(true);
    setSweepMsg(null);
    try {
      const res = await fetch("/api/sweep", { method: "POST" });
      if (res.status === 202) { setSweepMsg("This runs on your Mac. The hourly worker does it anyway."); return; }
      if (!res.ok) { setSweepMsg("That didn't work. Try again in a minute."); return; }
      // Drain the whole stream — the work runs for minutes and a half-read would un-spin the
      // button while it's still going, inviting an overlapping run.
      const reader = res.body?.getReader();
      if (reader) { for (;;) { const { done } = await reader.read(); if (done) break; } }
      await load();
      await reloadDash();
    } catch {
      setSweepMsg("That didn't work. Check your connection and try again.");
    } finally { setSweeping(false); }
  }

  /**
   * One change to one to-do: send it, say so if it failed, then re-read the page either way.
   * Every row action goes through here so none of them can fail silently again.
   */
  async function todoCall(id: string, init: RequestInit, failed: string) {
    setSettling((s) => new Set(s).add(id));
    setActionMsg(null);
    try {
      const res = await fetch(`/api/todos/${id}`, init);
      if (!res.ok) setActionMsg(failed);
    } catch {
      setActionMsg(failed);
    }
    await load();
    await reloadDash();
    setSettling((s) => { const n = new Set(s); n.delete(id); return n; });
  }
  const patchInit = (body: Record<string, unknown>): RequestInit => ({
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  async function setState(id: string, state: "done" | "open" | "waiting") {
    await todoCall(id, patchInit({ state }), state === "done" ? "Couldn't tick that one off. Try again." : "Couldn't move that one. Try again.");
  }

  /**
   * Edit a to-do in place — its wording, its date, or both.
   *
   * Adam, 2026-09-09: "I want to be able to change the actual text in the to-dos." Every row on
   * this page was written by something else — a Fathom transcript, an /execute run, a quick capture
   * — and a generated sentence that is 90% right is worse than one that is wrong, because there is
   * no way to fix the 10% except tick it as done (a lie) or leave it (noise). The text is the whole
   * to-do; if it can't be corrected, the list slowly stops describing the work.
   *
   * The date is here for the same reason and one more: setting one is how a row LEAVES today. It is
   * the only way for Adam to move something into Upcoming by hand.
   */
  async function editTodo(id: string, patch: { text?: string; due_on?: string | null }) {
    await todoCall(id, patchInit(patch), "Couldn't save that change. Try again.");
  }

  /**
   * Delete a to-do outright.
   *
   * Distinct from done and from parked, and all three needed to exist. Done means it happened;
   * parked means later. This one means the row should never have been here — a duplicate of another
   * commitment, or something a transcript invented. Ticking those as done corrupts the only record
   * of what actually got finished, which is why the list had four Dean rows nobody would touch.
   */
  async function removeTodo(id: string) {
    await todoCall(id, { method: "DELETE" }, "Couldn't delete that one. Try again.");
  }

  /**
   * Park a to-do until a date.
   *
   * The move this screen could not make. Cole said she was waiting; Adam agreed and decided to
   * come back in a few weeks; the only buttons on her row were "done" (a lie — the price call has
   * not happened) and nothing (it goes red tomorrow and every morning after). Parking is the third
   * answer, and it is the honest one: the work is real, it is not today, and here is the day it
   * becomes today again.
   */
  async function park(id: string, days: number, reason: string) {
    const until = new Date();
    until.setDate(until.getDate() + days);
    await todoCall(id, patchInit({ snoozed_until: until.toISOString().slice(0, 10), snooze_reason: reason || null }), "Couldn't park that one. Try again.");
  }

  async function unpark(id: string) {
    await todoCall(id, patchInit({ snoozed_until: null }), "Couldn't bring that one back. Try again.");
  }

  async function dismissOrder(id: string) {
    setActionMsg(null);
    try {
      const res = await fetch(`/api/work-orders/${id}`, patchInit({ status: "dismissed" }));
      if (!res.ok) setActionMsg("Couldn't clear that one. Try again.");
    } catch {
      setActionMsg("Couldn't clear that one. Try again.");
    }
    await load();
  }

  // Your moves never waits for the rest of the page: it has its own call, and it sits in the same place in both
  // layouts (second child of the same column) so it is not loaded twice when the rest arrives.
  if (!data) {
    return (
      <div className="fade-in space-y-6">
        <DoNow />
        <div>
          {loadError ? (
            <>
              <p className="text-sm text-[#EF4444]">Couldn&apos;t load today: {loadError}</p>
              <button onClick={() => void load()} className="mt-3 rounded-md border border-[var(--line)] px-3 py-1.5 text-xs text-[var(--muted)] hover:text-[var(--text)] cursor-pointer">Retry</button>
            </>
          ) : (
            <p className="text-sm text-[var(--faint)] pulse-soft">Working out what needs doing…</p>
          )}
        </div>
      </div>
    );
  }

  // ── THE TWO HALVES OF THE BUSINESS ──────────────────────────────────────────
  //
  // Client work is what somebody is paying for; outreach is what might one day become that. They
  // were one list, which was harmless while every account was a prospect and actively misleading
  // the moment one was not: a delivery commitment and a cold follow-up sat in the same band,
  // sorted only by age, as if they cost the same to drop.
  //
  // Client work comes FIRST and always renders, even empty — an empty client band is a fact worth
  // seeing ("nothing owed to anyone paying you"), and a band that disappears when empty cannot be
  // trusted to be there when it is not.
  const byLane = (lane: "client" | "outreach") => ({
    pressing: data.youToday.filter((t) => t.lane === lane),
    upcoming: data.upcoming.filter((t) => t.lane === lane),
    backlog: data.yourBacklog.filter((t) => t.lane === lane),
    orders: data.inProgress.filter((w) => w.lane === lane),
    cards: data.accounts.filter((a) => a.lane === lane),
  });
  const client = byLane("client");
  // Adam, 24 Oct 2026: "keep it to client to-dos when I actually have a client." Prospect follow-ups
  // are the outreach machine's business and stay on its own screens; his own priorities live in
  // his own list. So every number and band on this page is the client lane only.
  const clientOnly = (ts: TodayTodo[]) => ts.filter((t) => t.lane === "client");
  const waiting = clientOnly(data.waiting);
  const parked = clientOnly(data.parked);
  const inProgress = data.inProgress.filter((w) => w.lane === "client");
  const allClient = [...client.pressing, ...client.upcoming, ...client.backlog];
  const totals = {
    open: allClient.length,
    pressing: client.pressing.length,
    overdue: allClient.filter((t) => t.overdue).length,
    upcoming: client.upcoming.length,
    questions: allClient.filter((t) => t.question).length,
  };

  return (
    <div className="fade-in space-y-6">
      {/* What is his to do, done right here, and what the machine is doing (14 Nov 2026): first, and the only thing that is open. The client lane
          (to-dos from calls, content due, work orders) is one fold below it, so the page reads in ten seconds. */}
      <DoNow />

      <details className="now-fold" open={totals.pressing + totals.overdue > 0}>
      <summary>Client work · {totals.open} open{totals.pressing ? ` · ${totals.pressing} pressing` : ""}{totals.overdue ? ` · ${totals.overdue} overdue` : ""}</summary>
      <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div />
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-3 text-[11px] tabular-nums">
            {/* Formatted client-side so "as of" reads in whatever timezone Adam is actually in. */}
            <span className="text-[var(--faint)]">
              as of {new Date(data.asOf).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
            </span>
            <Count n={totals.open} label="open" tone="var(--dim)" />
            {totals.pressing > 0 && <Count n={totals.pressing} label="pressing" tone="#F59E0B" />}
            {totals.overdue > 0 && <Count n={totals.overdue} label="overdue" tone="#EF4444" />}
            {totals.upcoming > 0 && <Count n={totals.upcoming} label="upcoming" tone="#6E8296" />}
            {totals.questions > 0 && <Count n={totals.questions} label="questions" tone="var(--faint)" />}
          </div>
          <div className="flex flex-col items-end">
            <button
              onClick={() => void sweep()}
              disabled={sweeping}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#33333F] bg-[#22222C] px-3 py-2 text-xs text-[var(--text)] hover:border-[#34D399] disabled:opacity-50 cursor-pointer"
              title="Looks for new calls, turns them into to-dos and brings everything up to date. Takes a few minutes."
            >
              <RefreshCw size={13} className={sweeping ? "animate-spin" : ""} />
              {sweeping ? "Checking…" : "Check everything now"}
            </button>
            {sweepMsg && <p className="mt-1 max-w-[280px] text-right text-[11px] text-[var(--dim)]">{sweepMsg}</p>}
          </div>
        </div>
      </div>

      {actionMsg && (
        <div className="flex items-center justify-between gap-3 rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#EF4444]">
          <span>{actionMsg}</span>
          <button onClick={() => setActionMsg(null)} className="text-[#EF4444]/70 hover:text-[#EF4444] cursor-pointer" title="Hide">
            <X size={12} />
          </button>
        </div>
      )}

      {/* Content due this week across every brand: the planner's to-dos, one click into the piece. */}
      <ContentDueStrip />

      {/* ── CLIENT WORK ─────────────────────────────────────────────────────────
          First, and always rendered. What someone is paying for outranks what might one day pay,
          and an empty client band is information ("nothing is owed to a paying client today"),
          not an absence to be hidden. */}
      <LaneBlock
        title="Client work"
        tone="done"
        emptyLine="No client work open. Everything owed to a paying client is done."
        lane={client}
        settling={settling}
        onDone={(id) => void setState(id, "done")}
        onPark={park}
        onEdit={editTodo}
        onRemove={(id) => void removeTodo(id)}
        onAdd={() => openQuickTodo(null)}
      />

      {/* ── IN PROGRESS ─────────────────────────────────────────────────────────
          Work orders across BOTH lanes, plus the Execute button that creates them. Deliberately
          not split: there is one agent doing one queue, and cutting it in half would imply two.
          Each row names its account, which is where the lane is legible anyway. */}
      <section>
        <SectionHead
          title="In progress"
          tone="auto"
          hint={inProgress.length ? `${inProgress.length} going` : "nothing running"}
        />
        <ExecuteButton className="mb-2.5" />
        {inProgress.length > 0 && (
          <div className="space-y-1.5">
            {inProgress.map((w) => (
              <WorkOrderRow key={w.id} w={w} onDismiss={() => void dismissOrder(w.id)} />
            ))}
          </div>
        )}
      </section>

      {/* WAITING — handed off or blocked. Shown so nothing rots silently with the other side. */}
      {waiting.length > 0 && (
        <Collapsible title="Waiting on someone else" count={waiting.length}>
          <div className="space-y-1.5">
            {waiting.map((t) => (
              <TodoRow
                key={t.id}
                t={t}
                settling={settling.has(t.id)}
                onDone={() => void setState(t.id, "done")}
                onPull={() => void setState(t.id, "open")}
                onPark={park}
                onEdit={editTodo}
                onRemove={() => void removeTodo(t.id)}
              />
            ))}
          </div>
        </Collapsible>
      )}

      {/* PARKED — decisions, not slippage.
          Its own band rather than a corner of "waiting on someone else", because the two say
          opposite things about who is in control. Waiting is "they have it and I don't know when";
          parked is "I chose this, and it comes back on the 29th". The dates are the point: this is
          the only list on the page you should be able to read and feel nothing. */}
      {parked.length > 0 && (
        <Collapsible title="Parked" count={parked.length}>
          <div className="space-y-1.5">
            {parked.map((t) => (
              <TodoRow
                key={t.id}
                t={t}
                settling={settling.has(t.id)}
                onDone={() => void setState(t.id, "done")}
                onPull={() => void unpark(t.id)}
                onEdit={editTodo}
                onRemove={() => void removeTodo(t.id)}
              />
            ))}
          </div>
        </Collapsible>
      )}
      </div>
      </details>

    </div>
  );
}

/**
 * One half of the business: its pressing work, its clients, and its backlog folded away.
 *
 * Both lanes render through this so they stay directly comparable — same order, same shapes, same
 * spacing. Only the heading and the tone rule change, which is exactly the amount of difference
 * "these are two different kinds of work" needs. Two bespoke layouts would have drifted apart
 * within a week and then the comparison would cost real attention.
 */
function LaneBlock({
  title, tone, emptyLine, lane, settling, onDone, onPark, onEdit, onRemove, onAdd, children,
}: {
  title: string;
  tone: Tone;
  emptyLine: string;
  lane: {
    pressing: TodayTodo[]; upcoming: TodayTodo[]; backlog: TodayTodo[];
    orders: TodayWorkOrder[]; cards: TodayAccountCard[];
  };
  settling: Set<string>;
  onDone: (id: string) => void;
  onPark: (id: string, days: number, reason: string) => Promise<void>;
  onEdit: (id: string, patch: { text?: string; due_on?: string | null }) => Promise<void>;
  onRemove: (id: string) => void;
  onAdd: () => void;
  /** Lane-specific extras, rendered under the cards — the LinkedIn queue in the outreach lane. */
  children?: React.ReactNode;
}) {
  const total = lane.pressing.length + lane.backlog.length;
  return (
    <section>
      <SectionHead
        title={title}
        tone={tone}
        hint={lane.pressing.length ? `${lane.pressing.length} pressing` : total ? `${total} open` : ""}
        action={
          <button onClick={onAdd} className="inline-flex items-center gap-1 text-[11px] text-[var(--ember)] hover:underline cursor-pointer">
            <Plus size={11} /> Add
          </button>
        }
      />

      {lane.pressing.length > 0 ? (
        <div className="space-y-1.5">
          {lane.pressing.map((t) => (
            <TodoRow
              key={t.id}
              t={t}
              settling={settling.has(t.id)}
              onDone={() => onDone(t.id)}
              onPark={onPark}
              onEdit={onEdit}
              onRemove={() => onRemove(t.id)}
            />
          ))}
        </div>
      ) : (
        <div className="rounded-[14px] border border-dashed border-[#33333F] px-5 py-5 text-center">
          <p className="text-xs text-[#8A8A96]">{emptyLine}</p>
          {lane.upcoming.length > 0 && (
            <p className="mt-1 text-[11px] text-[#6A6A78]">
              {lane.upcoming.length} dated later. See Upcoming below.
            </p>
          )}
          {lane.backlog.length > 0 && (
            <p className="mt-1 text-[11px] text-[#6A6A78]">{lane.backlog.length} open below, none of it urgent.</p>
          )}
        </div>
      )}

      {lane.upcoming.length > 0 && (
        <UpcomingBand
          rows={lane.upcoming}
          settling={settling}
          onDone={onDone}
          onEdit={onEdit}
          onRemove={onRemove}
          onPark={onPark}
        />
      )}

      {lane.cards.length > 0 && (
        <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          {lane.cards.map((a) => <AccountCard key={a.id} a={a} />)}
        </div>
      )}

      {children}

      {lane.backlog.length > 0 && (
        <div className="mt-3">
          <Collapsible title={`Rest of ${title.toLowerCase()}`} count={lane.backlog.length}>
            <div className="space-y-1.5">
              {lane.backlog.map((t) => (
                <TodoRow
                  key={t.id}
                  t={t}
                  settling={settling.has(t.id)}
                  onDone={() => onDone(t.id)}
                  onPark={onPark}
                  onEdit={onEdit}
                  onRemove={() => onRemove(t.id)}
                />
              ))}
            </div>
          </Collapsible>
        </div>
      )}
    </section>
  );
}

/**
 * UPCOMING — dated work that is not today's problem.
 *
 * The band exists because of what the 9th of September looked like without it: twelve Clientco items
 * dated the 10th and the 11th, sitting in the same list as the two things actually due, sorted by
 * age. Nothing was wrong with any single row; the list as a whole just stopped answering "what do I
 * do now", and a list that can't answer that is one you scroll past.
 *
 * Two rules make it calm rather than a second backlog:
 *   • It is INSIDE the lane, under the pressing rows. Same block, quieter treatment — this is still
 *     Clientco's work, and pulling it into a page-level band would break the client-vs-outreach split
 *     that the whole screen is built on.
 *   • The chip counts FORWARD ("in 2 d"), where every other row on the page counts backward. The
 *     direction is the signal: forward means nothing is slipping.
 *
 * Beyond a week it folds away. A row dated the 29th is real and is not information today; the
 * horizon that matters is the one you could still act inside.
 */
const UPCOMING_HORIZON_DAYS = 7;

function UpcomingBand({
  rows, settling, onDone, onEdit, onRemove, onPark,
}: {
  rows: TodayTodo[];
  settling: Set<string>;
  onDone: (id: string) => void;
  onEdit: (id: string, patch: { text?: string; due_on?: string | null }) => Promise<void>;
  onRemove: (id: string) => void;
  onPark: (id: string, days: number, reason: string) => Promise<void>;
}) {
  const soon = rows.filter((r) => (r.dueInDays ?? 0) <= UPCOMING_HORIZON_DAYS);
  const later = rows.filter((r) => (r.dueInDays ?? 0) > UPCOMING_HORIZON_DAYS);

  const row = (t: TodayTodo) => (
    <TodoRow
      key={t.id}
      t={t}
      settling={settling.has(t.id)}
      onDone={() => onDone(t.id)}
      onPark={onPark}
      onEdit={onEdit}
      onRemove={() => onRemove(t.id)}
    />
  );

  return (
    <div className="mt-3">
      <div className="mb-2 flex items-center gap-2">
        <CalendarClock size={11} className="text-[#5E7186]" />
        <span className="text-[11px] font-semibold text-[#5E7186]">Upcoming</span>
        <span className="text-[10px] tabular-nums text-[var(--faint)]">
          {soon.length ? `next ${UPCOMING_HORIZON_DAYS} days: ${soon.length}` : `${later.length} further out`}
        </span>
      </div>
      {soon.length > 0 && <div className="space-y-1.5 opacity-90">{soon.map(row)}</div>}
      {later.length > 0 && (
        <div className={soon.length ? "mt-2" : ""}>
          <Collapsible title="Further out" count={later.length}>
            <div className="space-y-1.5">{later.map(row)}</div>
          </Collapsible>
        </div>
      )}
    </div>
  );
}

function Count({ n, label, tone }: { n: number; label: string; tone: string }) {
  return (
    <span className="flex items-center gap-1">
      <span className="font-semibold" style={{ color: tone }}>{n}</span>
      <span className="text-[var(--faint)]">{label}</span>
    </span>
  );
}

/**
 * A band heading, with a coloured rule saying what KIND of band it is.
 *
 * All five headings were the same grey before, so the page was one undifferentiated column of
 * uppercase text and you had to read every word to find the band you wanted. The rule reuses the
 * status vocabulary rather than inventing heading colours: amber already means "waiting on you",
 * so the amber-ruled band is the one that is waiting on Adam and needs no legend.
 */
function SectionHead({
  title, hint, action, tone = "neutral",
}: { title: string; hint?: string; action?: React.ReactNode; tone?: Tone }) {
  return (
    <div className="mb-2.5 flex items-center justify-between">
      <h2 className="flex items-center gap-2.5">
        <span aria-hidden className={`h-3.5 ${CHROME.sectionRule}`} style={{ background: TONE[tone].hex }} />
        <span className="text-[12px] font-semibold text-[#B0B0B0]">{title}</span>
        {hint && <span className="text-[10px] font-normal normal-case tracking-normal text-[#6A6A6A]">{hint}</span>}
      </h2>
      {action}
    </div>
  );
}

function Collapsible({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)]">
      <button onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-2.5 px-4 py-3 text-left cursor-pointer">
        <ChevronDown size={14} className={`shrink-0 text-[var(--faint)] transition-transform ${open ? "" : "-rotate-90"}`} />
        <span className="text-xs font-semibold text-[var(--dim)]">{title}</span>
        <span className="text-[11px] tabular-nums text-[var(--faint)]">{count}</span>
      </button>
      {open && <div className="border-t border-[#26262F] px-4 py-4">{children}</div>}
    </section>
  );
}

/** The age chip — "10 d" is Alessandro's *seit 10 Tagen*. Today reads as "today", not "0 d". */
function ageLabel(days: number): string {
  if (days <= 0) return "today";
  if (days === 1) return "1 d";
  return `${days} d`;
}

function TodoRow({
  t, settling, onDone, onPull, onPark, onEdit, onRemove,
}: {
  t: TodayTodo;
  settling: boolean;
  onDone: () => void;
  /** Offered on waiting and parked rows — take it back / bring it forward to today. */
  onPull?: () => void;
  /** Absent on rows that are already parked; a park has one date, not a stack of them. */
  onPark?: (id: string, days: number, reason: string) => Promise<void>;
  /** Rewrite the row: its wording, its due date, or both. */
  onEdit?: (id: string, patch: { text?: string; due_on?: string | null }) => Promise<void>;
  /** Bin it. Not the same as done — see removeTodo() above. */
  onRemove?: () => void;
}) {
  const [showQuote, setShowQuote] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(t.text);
  const [draftDue, setDraftDue] = useState(t.dueOn ?? "");
  // Delete asks once, in place. A confirm() dialog would be a modal for a one-word decision, and a
  // bare one-click delete on a row you might be aiming a tick at is how a commitment disappears
  // with no way to get it back — there is no undo behind this button.
  const [confirmDelete, setConfirmDelete] = useState(false);
  const waiting = t.state === "waiting" || t.state === "blocked";
  const parked = !!t.snoozedUntil;
  // A parked row is never "upcoming" however its due date reads: parking renegotiated the date, so
  // the row already shows the day it comes back and a second forward count would contradict it.
  const upcoming = !parked && t.dueInDays !== null && t.dueInDays > 0;

  function startEdit() {
    setDraft(t.text);
    setDraftDue(t.dueOn ?? "");
    setEditing(true);
  }

  async function commit() {
    const text = draft.trim();
    const due = draftDue.trim() || null;
    setEditing(false);
    // Nothing changed, or the text was emptied — an empty to-do is not a to-do, and the PATCH would
    // drop the field silently anyway, so say no here rather than pretend it saved.
    if (!text) return;
    if (text === t.text && due === (t.dueOn ?? null)) return;
    await onEdit?.(t.id, { text, due_on: due });
  }

  // Colour follows lib/ui-tokens.ts: red = overdue, amber = waiting on YOU, grey = waiting on THEM.
  // A parked row is never red and never amber. It is not late and it is not avoided — it is a
  // decision that is running to plan, and painting it as an alarm is the bug this whole change is
  // about.
  // An upcoming row is slate: not late, not avoided, not waiting on anyone — scheduled. It is the
  // one chip on the page that counts forward, and it must not borrow amber or red to do it.
  const chipTone = parked
    ? "#4A9E7F"
    : t.overdue ? "#EF4444"
    : upcoming ? "#6E8296"
    : waiting ? "var(--faint)"
    : t.ageDays >= 7 ? "#F59E0B"
    : "var(--faint)";

  return (
    <div
      className={`rounded-lg border bg-[var(--panel)] px-3 py-2.5 transition-opacity ${settling ? "opacity-40" : ""}`}
      style={{ borderColor: parked ? "var(--panel-2)" : t.overdue ? "rgba(239,68,68,0.35)" : "var(--panel-2)" }}
    >
      <div className="flex items-center gap-3">
        <button
          onClick={onDone}
          disabled={settling}
          className="shrink-0 text-[var(--faint)] hover:text-[#34D399] disabled:opacity-50 cursor-pointer"
          title="Mark done"
        >
          {settling ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />}
        </button>

        {/* Age first, exactly as on his rows — it is the thing that makes an old item embarrassing. */}
        <span
          className="w-14 shrink-0 rounded px-1.5 py-px text-center text-[10px] tabular-nums"
          style={{ color: chipTone, background: `${chipTone}1F` }}
        >
          {upcoming ? `in ${t.dueInDays} d` : ageLabel(t.ageDays)}
        </span>

        {t.accountId ? (
          <Link href={`/accounts/${t.accountId}`} className="w-32 shrink-0 truncate text-[11px] text-[var(--dim)] underline decoration-[var(--faint)] underline-offset-2 hover:text-[var(--ember)]">
            {t.accountName}
          </Link>
        ) : (
          <span className="w-32 shrink-0 text-[11px] text-[var(--faint)]">General</span>
        )}

        {editing ? (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <input
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void commit();
                if (e.key === "Escape") setEditing(false);
              }}
              className="min-w-0 flex-1 rounded border border-[#2E3A47] bg-[#10131A] px-2 py-1 text-[13px] text-[#eee] outline-none focus:border-[var(--ember)]"
            />
            {/* The date lives in the edit row because setting one is how a row leaves today. */}
            <input
              type="date"
              value={draftDue}
              onChange={(e) => setDraftDue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void commit();
                if (e.key === "Escape") setEditing(false);
              }}
              className="shrink-0 rounded border border-[#2E3A47] bg-[#10131A] px-1.5 py-1 text-[11px] tabular-nums text-[var(--muted)] outline-none focus:border-[var(--ember)]"
            />
            <button onClick={() => void commit()} className="shrink-0 text-[10px] text-[#34D399] hover:underline cursor-pointer">save</button>
            <button onClick={() => setEditing(false)} className="shrink-0 text-[#4A4A52] hover:text-[var(--dim)] cursor-pointer" title="Cancel">
              <X size={11} />
            </button>
          </div>
        ) : (
          <span
            onDoubleClick={onEdit ? startEdit : undefined}
            className={`min-w-0 flex-1 text-[13px] text-[var(--muted)] ${onEdit ? "cursor-text" : ""}`}
            title={onEdit ? "Double-click to edit" : undefined}
          >
            {t.text}
            {t.question && <span className="ml-2 text-[11px] text-[var(--faint)]">({t.question})</span>}
          </span>
        )}

        {/* Colour is never the only signal: the owner is spelled out. */}
        {t.owner === "client" && <span className="shrink-0 text-[10px] text-[var(--faint)]">at client</span>}
        {t.owner === "team" && <span className="shrink-0 text-[10px] text-[var(--faint)]">team</span>}
        {parked ? (
          // The return date replaces the due date, because on a parked row the due date is stale by
          // definition — the thing it promised has been renegotiated.
          <span className="shrink-0 text-[11px] tabular-nums text-[#4A9E7F]" title={t.snoozeReason ?? undefined}>
            back {t.snoozedUntil}
          </span>
        ) : t.dueOn ? (
          <span className="shrink-0 text-[11px] tabular-nums" style={{ color: t.overdue ? "#EF4444" : "var(--faint)" }}>
            {t.dueOn}
          </span>
        ) : null}

        {/* Provenance. A generated to-do you can't check is one you ignore. */}
        {t.sourceQuote && (
          <button onClick={() => setShowQuote((v) => !v)} className="shrink-0 text-[#3a3a3a] hover:text-[var(--dim)] cursor-pointer" title="Where this came from">
            <Quote size={12} />
          </button>
        )}
        {t.sourceUrl && (
          <a href={t.sourceUrl} target="_blank" rel="noreferrer" className="shrink-0 text-[#3a3a3a] hover:text-[var(--ember)]" title="Open the call at this moment">
            <ExternalLink size={12} />
          </a>
        )}
        {onEdit && !editing && (
          <button
            onClick={startEdit}
            disabled={settling}
            className="shrink-0 text-[#3a3a3a] hover:text-[var(--ember)] disabled:opacity-50 cursor-pointer"
            title="Edit the wording or the date"
          >
            <Pencil size={12} />
          </button>
        )}
        {onPark && !parked && <ParkMenu onPark={(days, reason) => onPark(t.id, days, reason)} disabled={settling} />}
        {onRemove && (
          confirmDelete ? (
            <span className="flex shrink-0 items-center gap-1.5">
              <button
                onClick={() => { setConfirmDelete(false); onRemove(); }}
                className="rounded bg-[#EF4444]/15 px-1.5 py-0.5 text-[10px] text-[#EF4444] hover:bg-[#EF4444]/25 cursor-pointer"
              >
                delete
              </button>
              <button onClick={() => setConfirmDelete(false)} className="text-[#4A4A52] hover:text-[var(--dim)] cursor-pointer" title="Keep it">
                <X size={11} />
              </button>
            </span>
          ) : (
            <button
              onClick={() => setConfirmDelete(true)}
              disabled={settling}
              className="shrink-0 text-[#3a3a3a] hover:text-[#EF4444] disabled:opacity-50 cursor-pointer"
              title="Delete it. It shouldn't be on the list at all"
            >
              <Trash2 size={12} />
            </button>
          )
        )}
        {onPull && (
          <button
            onClick={onPull}
            disabled={settling}
            className="shrink-0 text-[10px] text-[var(--faint)] hover:text-[#F59E0B] disabled:opacity-50 cursor-pointer"
            title={parked ? "Bring it back to today" : "Take it back. This one is mine now"}
          >
            {parked ? "bring back" : "take back"}
          </button>
        )}
      </div>

      {t.blockedReason && (
        <div className="mt-1.5 pl-[4.6rem] text-[11px] text-[#EF4444]/80">blocked: {t.blockedReason}</div>
      )}
      {/* The reason is shown, not tucked into a tooltip. In three weeks this sentence is the entire
          context for why the row went quiet, and it has to be there without a hover. */}
      {parked && t.snoozeReason && (
        <div className="mt-1.5 pl-[4.6rem] text-[11px] text-[#7A7A86]">parked: {t.snoozeReason}</div>
      )}
      {showQuote && t.sourceQuote && (
        <div className="mt-1.5 border-l-2 border-[var(--line)] pl-3 text-[11px] italic text-[var(--dim)]">{t.sourceQuote}</div>
      )}
    </div>
  );
}

/**
 * The park control: a date, and one line saying why.
 *
 * The reason field is not optional decoration and it is not required either — requiring it would
 * mean he stops parking things, and the alternative to parking is the red row he has been ignoring.
 * It is offered, pre-focused, and skippable with Enter.
 *
 * The presets are the horizons a deferred deal actually comes back on. "Tomorrow" is missing on
 * purpose: that is not a park, that is a due date, and the row already has one.
 */
function ParkMenu({ onPark, disabled }: { onPark: (days: number, reason: string) => Promise<void>; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");

  const presets: { label: string; days: number }[] = [
    { label: "3 days", days: 3 },
    { label: "1 week", days: 7 },
    { label: "2 weeks", days: 14 },
    { label: "1 month", days: 30 },
    { label: "3 months", days: 90 },
  ];

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        disabled={disabled}
        className="shrink-0 text-[#3a3a3a] hover:text-[#4A9E7F] disabled:opacity-50 cursor-pointer"
        title="Park it. It's real, just not today"
      >
        <Clock size={12} />
      </button>
    );
  }

  return (
    <div className="flex shrink-0 items-center gap-1.5 rounded-md border border-[#2E4A3E] bg-[#131A17] px-2 py-1">
      <input
        autoFocus
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="why? (optional)"
        className="w-40 bg-transparent text-[11px] text-[var(--muted)] placeholder:text-[#4A4A52] outline-none"
      />
      {presets.map((p) => (
        <button
          key={p.days}
          onClick={() => { setOpen(false); void onPark(p.days, reason); }}
          className="rounded px-1.5 py-0.5 text-[10px] text-[#7FB89F] hover:bg-[#1D2C24] hover:text-[#A9DCC4] cursor-pointer"
        >
          {p.label}
        </button>
      ))}
      <button onClick={() => { setOpen(false); setReason(""); }} className="text-[#4A4A52] hover:text-[var(--dim)] cursor-pointer" title="Cancel">
        <X size={11} />
      </button>
    </div>
  );
}

function WorkOrderRow({ w, onDismiss }: { w: TodayWorkOrder; onDismiss: () => void }) {
  const pct = w.stepTotal ? Math.round((w.stepDone / w.stepTotal) * 100) : 0;
  const blocked = w.status === "blocked";
  // A failed run is its own state, and it reads red rather than amber: blocked means the loop is
  // waiting on something, failed means it stopped and nobody is coming. See the note on the status
  // filter in lib/agency-today.ts for why these used to be invisible.
  const failed = w.status === "failed";
  const accent = failed ? "#EF4444" : blocked ? "#F59E0B" : "var(--ember)";

  return (
    <div
      className="rounded-lg border bg-[var(--panel)] px-3 py-2.5"
      style={{ borderColor: failed ? "rgba(239,68,68,0.4)" : blocked ? "rgba(245,158,11,0.35)" : "rgba(42,179,230,0.25)" }}
    >
      <div className="flex items-center gap-3">
        {failed ? (
          <AlertTriangle size={13} className="shrink-0 text-[#EF4444]" />
        ) : blocked ? (
          <Circle size={13} className="shrink-0 text-[#F59E0B]" />
        ) : (
          <Loader2 size={13} className="shrink-0 animate-spin text-[var(--ember)]" />
        )}
        {w.accountId ? (
          <Link href={`/accounts/${w.accountId}`} className="w-32 shrink-0 truncate text-[11px] text-[var(--dim)] hover:text-[var(--ember)]">
            {w.accountName}
          </Link>
        ) : (
          <span className="w-32 shrink-0 text-[11px] text-[var(--faint)]">General</span>
        )}
        <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--text)]">{w.title}</span>
        {/* The word next to the colour — blue alone can't say "running". */}
        <span className="shrink-0 text-[10px]" style={{ color: accent }}>
          {failed ? "failed" : blocked ? "blocked" : "running"}
        </span>
        {w.stepTotal > 0 && (
          <span className="shrink-0 text-[11px] tabular-nums text-[var(--faint)]">{w.stepDone}/{w.stepTotal}</span>
        )}
        {/* The exit. Only offered on rows that have stopped moving — dismissing a RUNNING order
            would orphan a live `claude -p` loop, which would then finish and write to a row the
            screen has already forgotten. */}
        {(failed || blocked) && (
          <button
            onClick={onDismiss}
            className="shrink-0 text-[#3a3a3a] hover:text-[#EF4444] cursor-pointer"
            title="Clear it. This one is done with"
          >
            <X size={12} />
          </button>
        )}
      </div>

      {w.stepTotal > 0 && (
        <div className="mt-2 h-1 overflow-hidden rounded-full bg-[#2A2A34]">
          <div className="h-full rounded-full" style={{ width: `${pct}%`, background: accent }} />
        </div>
      )}
      {w.blockedReason && (
        <div className="mt-1.5 text-[11px] text-[var(--dim)]">
          <span style={{ color: accent }}>{failed ? "failed:" : "blocked:"}</span> {w.blockedReason}
          {w.needs && <span className="text-[var(--faint)]"> (needs {w.needs})</span>}
        </div>
      )}
      {/* A failure with no recorded reason still has to say what to do about it, or the row is a
          red box that explains nothing. The draft was not produced; the to-do behind it is still
          open and still Adam's. */}
      {failed && !w.blockedReason && (
        <div className="mt-1.5 text-[11px] text-[var(--dim)]">
          The draft never got made. Press Draft my to-dos again, or do this one by hand.
        </div>
      )}
    </div>
  );
}

function AccountCard({ a }: { a: TodayAccountCard }) {
  // Segmented bar, in the order the eye should read them: mine, theirs, team. The three segments
  // sum to `open` by construction — a card whose parts don't add up is one you stop believing.
  //
  // The shape is Alessandro's: one big number, one bar, and the bar's segments repeated as filled
  // chips underneath. The chips are what make the bar readable — a coloured stripe with no number
  // next to it is decoration, and the same rule the tone file states applies here: colour is never
  // the only signal.
  const seg = [
    { n: a.mine, tone: "you" as const, color: "#F59E0B", label: "you" },
    { n: a.atClient, tone: "waiting" as const, color: "#6A6A6A", label: "at client" },
    { n: a.team, tone: "auto" as const, color: "var(--ember)", label: "team" },
  ].filter((s) => s.n > 0);

  return (
    <Link
      href={`/accounts/${a.id}`}
      className="card-lift block rounded-[14px] border border-[var(--line)] bg-[var(--panel)] px-4 py-3.5 transition-colors hover:border-[#3A3A48]"
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-[13px] font-medium text-[var(--text)]">{a.name}</span>
        {a.mrr !== null ? (
          <span className="shrink-0 text-[11px] tabular-nums text-[#7A7A7A]">{formatMoney(a.mrr, a.currency)}</span>
        ) : (
          a.kind === "prospect" && <span className="shrink-0 text-[10px] text-[#5A5A5A]">prospect</span>
        )}
      </div>

      {/* The big number, and — the one thing that has to survive being glanced at from across the
          room — the urgent count, in red, on the same line. Overdue work was in a footer before,
          which is the one place a number that means "this is late" must never be. */}
      <div className="mt-2 flex items-baseline gap-2">
        <span className="text-2xl font-semibold tabular-nums text-[var(--text)]">{a.open}</span>
        <span className="text-[11px] text-[var(--dim)]">
          open{a.atClient > 0 && ` · ${a.atClient} at client`}
        </span>
        {a.overdue > 0 && (
          <span className="ml-auto shrink-0 rounded-full bg-[#EF4444]/15 px-2 py-0.5 text-[10px] font-medium tabular-nums text-[#EF4444]">
            {a.overdue} overdue
          </span>
        )}
      </div>

      <div className="mt-2.5 flex h-1.5 gap-px overflow-hidden rounded-full bg-[var(--panel-2)]">
        {seg.map((s) => (
          <span key={s.label} className="block h-full" style={{ width: `${(s.n / a.open) * 100}%`, background: s.color }} />
        ))}
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {seg.map((s) => (
          <span key={s.label} className={`rounded px-1.5 py-0.5 text-[10px] tabular-nums ${t(s.tone).chip}`}>
            {s.n} {s.label}
          </span>
        ))}
      </div>

      {(a.questions > 0 || a.blocked > 0) && (
        <div className="mt-2 flex flex-wrap gap-x-3 text-[10px] text-[#6A6A6A]">
          {a.blocked > 0 && <span className="text-[#F59E0B]">{a.blocked} blocked</span>}
          {a.questions > 0 && <span>{a.questions} question{a.questions === 1 ? "" : "s"}</span>}
        </div>
      )}
    </Link>
  );
}
