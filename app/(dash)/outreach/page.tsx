"use client";

// Send — the whole outbound operation on one screen.
//
// The page answers, top to bottom, the three questions actually being asked:
//
//   1. Is it running?      → Today. Emails out against capacity, touches done by hand.
//   2. Is email working?   → The email lane. The automatic half, reporting on itself.
//   3. What do I do now?   → One flat list, highest value first. Not grouped, not paced.
//
// WHAT WAS HERE AND WHY IT IS GONE (2026-08-23, on Adam's read of the page):
//
//   THE SEND FUNNEL. A horizontal stage pipeline with 606 "connects to send" at the head of it.
//   Connect requests are worked from a list handed over in chat, outside this dashboard, and once
//   one is sent Adam is done thinking about it — an unaccepted request is a lottery ticket, not a
//   task. Drawing it as stage 1 of a pipeline modelled a job nobody does here. "The send funnel
//   seems unnecessary."
//
//   THROUGHPUT. A per-day slider that re-dated the whole backlog, plus the arithmetic "606
//   connects = 24 days at 25/day". It paced a connect queue that no longer exists, and the
//   arithmetic was the tell: "why would 606 connects = 25 per day?" POST /api/outreach/pace and
//   lib/pace.ts are still there for `npx tsx scripts/pace-queue.mts`; nothing in the UI calls them.
//
//   PER-CHANNEL QUEUE SECTIONS. Four collapsible blocks, one per channel. Adam asked for one
//   combined "do now" list — the channel is a property of the card, not a reason to split the
//   work in four. The channel still shows on every card, as an icon and a word.
//
// Two things the layout is still deliberate about:
//
//   WAITING LOOKS PASSIVE. People sitting on an unaccepted connect are not a to-do — nothing Adam
//   does moves them, only their clicking Accept does. That number is one flat grey tile and
//   nothing more.
//
//   NOTHING SENDS LINKEDIN OR INSTAGRAM. Every LinkedIn/Instagram row on this page is a
//   copy-and-open aid for a send Adam makes by hand. Four of five account restrictions came from
//   automating the account; there is no button here that posts to LinkedIn and there must never be.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Loader2, AlertTriangle, Plus, RefreshCw, ArrowRight, Play, Info,
  Mail, Clock, Check, Star, UserCheck, MessagesSquare,
} from "lucide-react";
import {
  DueTouchCard, PrepQueueSection, AddContactModal, type TouchCopy,
} from "@/components/outreach-ui";
// One colour language, defined in lib/ui-tokens.ts: green = done, blue = running by itself,
// amber = waiting on you, grey = waiting on them, red = broken, violet = the high-value lane,
// gold = spends money. Nothing on this page picks a hex of its own.
import RepliesPanel from "@/components/RepliesPanel";
import { TONE, SURFACE } from "@/lib/ui-tokens";
import type { DueTouch } from "@/lib/types";

interface Stage {
  key: string; label: string; count: number;
  action: string | null; href: string | null; waiting?: boolean;
}
interface Funnel {
  totals: { all: number; live: number; closed: number; held: number };
  leads: Stage[];
  send: Stage[];
  replies: Stage[];
  newToday: { count: number; target: number; followUps: number; remaining: number };
  conversationsMoved: { count: number; repliesAnswered: number; loomsSent: number; callsBooked: number };
  today: {
    emailsSent: number; manualDone: number;
    emailCapacity: number; emailRemaining: number;
    manualDue: number; manualWorkable: number;
  };
  email: {
    withAddress: number; notStarted: number; readyToSend: number; awaitingCopy: number;
    dueNow: number; deferredNoCopy: number; running: number;
    sentToday: number; capacityLeft: number;
  };
}
interface StatusResponse {
  contacts: number;
  migratedAwaitingResume: number;
  touches: number;
  next: { due_at: string; label: string; auto: boolean; channel: string } | null;
}
interface QueueResponse {
  touches: DueTouch[];
  grouped: Record<string, DueTouch[]>;
  copy: Record<string, TouchCopy>;
}
export default function SendPage() {
  const [funnel, setFunnel] = useState<Funnel | null>(null);
  const [queue, setQueue] = useState<QueueResponse | null>(null);
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);

  const reload = useCallback(async () => {
    try {
      // Three small endpoints in parallel, every one of them aggregate-only. The first version of
      // this screen paged every contact and every touch to produce twenty numbers; it moved tens
      // of megabytes on a project that has already blown its egress allowance once.
      const [fr, qr, sr] = await Promise.all([
        fetch("/api/outreach/funnel"),
        // ?group=email — THIS PAGE IS THE EMAIL LANE NOW. It used to render every manual touch on
        // every channel, which is how a LinkedIn count Adam could not identify ("what are those
        // 184 people?") ended up on the email screen. LinkedIn work lives on /track, Instagram
        // has no screen, and prep rides along below because it is per-PERSON, not per-channel.
        fetch("/api/outreach/queue?group=email"),
        fetch("/api/outreach/status"),
      ]);
      const fd = await fr.json().catch(() => ({}));
      if (fr.ok) setFunnel(fd.funnel as Funnel);
      const qd = await qr.json().catch(() => ({}));
      if (!qr.ok) { setError(qd.error ?? `HTTP ${qr.status}`); return; }
      setQueue(qd as QueueResponse);
      if (sr.ok) setStatus((await sr.json().catch(() => null)) as StatusResponse | null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not reach the server");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void reload(); }, [reload]);

  // The Connections.csv importer moved to the LinkedIn tab with the rest of the acceptance
  // work. /api/outreach/acceptance is untouched — the capability still exists, it is just not
  // reached from the email screen any more.

  // The unified runner. Same run row /api/outreach/cron writes, so the schedule and the button
  // can never drift apart.
  const [running, setRunning] = useState(false);
  const [dayResult, setDayResult] = useState<Record<string, unknown> | null>(null);
  const runDay = useCallback(async () => {
    setRunning(true); setError(null);
    try {
      const r = await fetch("/api/outreach/day", {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? `HTTP ${r.status}`); return; }
      setDayResult(d.result ?? null);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not reach the server");
    } finally { setRunning(false); }
  }, [reload]);

  const complete = useCallback(async (id: string, body: { status: string; outcome?: string; note?: string }) => {
    const r = await fetch(`/api/outreach/touches/${id}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
    void reload();
  }, [reload]);

  const grouped = queue?.grouped ?? {};
  const workable = Object.values(grouped).flat().filter((t) => !t.blocked_reason).length;

  // Everything except prep, in one list. Prep keeps its own block below — see the note there.
  const doNow = useMemo(
    () => sortForDoNow(Object.entries(grouped).flatMap(([g, ts]) => (g === "prep" ? [] : ts))),
    [grouped]
  );
  const prep = grouped.prep ?? [];

  return (
    <div className="space-y-5">
      {/* Stopped (LinkedIn in July, the email cron on 4 Nov). Reachable by URL only; its run buttons are off. */}
      <div className="rounded-md border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-3 py-2 text-sm text-[#F59E0B]">
        This is the old outreach machine. It was stopped on 4 Nov. Outreach now runs from Swedish and English.
      </div>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--text)]">Email</h1>
          <p className="text-sm text-[var(--dim)]">
            {loading ? "Loading…"
              : funnel
                ? `${funnel.totals.live.toLocaleString()} people live · ${workable} email touches to send by hand`
                : "—"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* Blue, not green: this KICKS the automatic lane, it does not report something finished.
              Green on a button that starts work is what made "done" ambiguous on this page. */}
          <button disabled onClick={() => void runDay()}
            title="Stopped. Outreach runs from Swedish and English now."
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm disabled:opacity-50 cursor-pointer ${TONE.auto.button}`}>
            {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            Run today
          </button>
          {/* The Connections.csv importer moved to the LinkedIn tab, where accepting a connection
              is the thing that unblocks a banner. On the email screen it was a LinkedIn button on
              an email page. */}
          <button onClick={() => setAdding(true)}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-3 py-1.5 text-sm text-[var(--muted)] hover:border-[var(--line)] hover:text-[var(--text)] cursor-pointer">
            <Plus className="h-4 w-4" /> Add contact
          </button>
          <button onClick={() => void reload()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-3 py-1.5 text-sm text-[var(--muted)] hover:border-[var(--line)] hover:text-[var(--text)] cursor-pointer">
            <RefreshCw className="h-4 w-4" /> Refresh
          </button>
          {/* Straight to the high-value lane. It is twenty people out of 1,453 and it is the
              reason the lane exists — it should be one click from the screen he lives on. */}
          <Link href="/outreach/leads?stage=all&tier=high_value"
            title="Everyone in the high-value lane"
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm ${TONE.lane.button}`}>
            <Star className="h-4 w-4 fill-current" /> High value
          </Link>
          {/* /outreach/people does not exist and never did — this used to 404. Leads IS the
              everyone-view; it just needs telling not to open on the unscored stage. */}
          <Link href="/outreach/leads?stage=all"
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-3 py-1.5 text-sm text-[var(--muted)] hover:border-[var(--line)] hover:text-[var(--text)]">
            Everyone <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </header>

      {error && (
        /* Red, not amber: an error is not a to-do, and amber already means "your move". */
        <div className={`flex items-start gap-2 rounded-md border p-3 text-sm ${TONE.failed.card} ${TONE.failed.text}`}>
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><div>{error}</div>
        </div>
      )}

      {/* 1 ── TODAY. One glance: is it running.
          Four tiles, one per colour in the language, in the order that matters: what is finished,
          what the machine is doing, what needs you, what is out of your hands. */}
      <TodayStrip funnel={funnel} workable={workable} dayResult={dayResult} />

      {/* 2 ── EMAIL. The automatic half, reporting on itself. */}
      <EmailLane email={funnel?.email ?? null} />

      {/* 3 ── DO NOW. */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-medium text-[var(--text)]">Do now</h2>
          <span className={`rounded px-1.5 py-0.5 text-[10px] tabular-nums ${TONE.you.chip}`}>{workable}</span>
          <span className="text-[10px] text-[var(--faint)]">one list, best first — the channel is on the card</span>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 text-sm text-[var(--dim)]">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading the queue…
          </div>
        ) : workable === 0 && prep.length === 0 ? (
          /* Prep still renders when it is the only thing left: a high-value person whose next
             prep step is somehow blocked is exactly the case you must not hide. */
          <EmptyQueue status={status} />
        ) : (
          <div className="space-y-3">
            {/* PREP IS NOT A CHANNEL SECTION, which is why it survives the flattening.
                It is one piece of work on one PERSON — research, then asset, then channels — and
                what you need to see is how close that person is to being sendable. Rendered as
                three loose cards in the flat list, two of them would read "Waiting on step 1" and
                the system would look stuck. One checklist per person instead. */}
            {prep.length > 0 && (
              <PrepQueueSection touches={prep} onComplete={complete} onError={setError} />
            )}

            {/* Everything else, flat. DueTouchCard already prints the channel icon and the
                channel word beside the step label, so nothing is lost by dropping the headers —
                and nothing here keys off the channel: three separate `linkedin_dm` steps (send
                the banner, follow-up 1, follow-up 2) are told apart by `touch.label`, which is
                the step's own name, never by which channel it rides on. */}
            {doNow.map((t) => (
              <DueTouchCard key={t.id} touch={t} onComplete={complete} onError={setError}
                onPromoted={reload} copy={queue?.copy?.[t.id]} />
            ))}
          </div>
        )}
      </section>

      {/* 4 ── REPLIES. The other half of this lane, and the expensive half.
          Everything above produces exactly one thing worth having, and it is this. Splitting them
          across two tabs meant the screen showing how many went out never showed what came back.
          (The acceptance marker that used to sit here is LinkedIn's; it lives on /track now.) */}
      <RepliesPanel embedded />

      {adding && (
        /* AddContactModal already POSTs and hands back the CREATED contact. This page used to
           take that contact and POST it again as if it were the form input, which created the
           person twice whenever they had no email or LinkedIn for upsertContact() to dedupe on.
           The callback is a notification, not a save hook. */
        <AddContactModal
          onClose={() => setAdding(false)}
          onSave={() => { setAdding(false); void reload(); }}
        />
      )}
    </div>
  );
}

// ── the ordering ─────────────────────────────────────────────────────────────

const GRADE_RANK: Record<string, number> = { A: 0, B: 1, C: 2 };

function daysLate(dueAt: string | null): number {
  if (!dueAt) return 0;
  const d = Math.floor((Date.now() - new Date(dueAt).getTime()) / 86_400_000);
  return d > 0 ? d : 0;
}

/**
 * One list, best first.
 *
 * ⚠ THERE IS NO NUMERIC `score` ON A DueTouch. The queue payload joins `contacts` for name,
 * channels and `score_tier`, not the raw score — so "highest value first" is expressed with the
 * fields that are actually on the row, in descending order of how much they cost to be wrong
 * about:
 *
 *   1. workable before blocked   — a card you cannot act on never outranks one you can.
 *   2. high_value before standard — the violet lane. Twenty people against a thousand; the
 *                                   entire reason the lane exists is that these are worth the hour.
 *   3. fit grade A → B → C → none — the scorer's verdict, coarse but the best value signal here.
 *   4. most overdue first         — among equals, the one that has waited longest.
 *   5. oldest due date            — a stable tiebreak, so the list does not reshuffle on reload.
 *
 * If a numeric score is ever added to the DueTouch join, it slots in at (3) and the grade drops
 * to a tiebreak beneath it.
 */
export function sortForDoNow(touches: DueTouch[]): DueTouch[] {
  return [...touches].sort((a, b) => {
    const ab = a.blocked_reason ? 1 : 0, bb = b.blocked_reason ? 1 : 0;
    if (ab !== bb) return ab - bb;
    const ah = a.contact_tier === "high_value" ? 0 : 1, bh = b.contact_tier === "high_value" ? 0 : 1;
    if (ah !== bh) return ah - bh;
    const ag = GRADE_RANK[a.score_tier ?? ""] ?? 3, bg = GRADE_RANK[b.score_tier ?? ""] ?? 3;
    if (ag !== bg) return ag - bg;
    const al = daysLate(a.due_at), bl = daysLate(b.due_at);
    if (al !== bl) return bl - al;
    return (a.due_at ?? "").localeCompare(b.due_at ?? "");
  });
}

// ── the email lane ───────────────────────────────────────────────────────────

/**
 * What is actually happening with the email lane.
 *
 * "333 email sequences not started" was true and useless: it did not say whether those people
 * were waiting on the machine or on nothing. Read beside "270 scored and written" the two looked
 * like a contradiction — they describe different populations, which is a labelling failure, not
 * a data one. Every number here is a subset of the one above it, and they add up:
 *   with an address = not started + running,  and  not started = ready + awaiting copy.
 */
function EmailLane({ email }: { email: Funnel["email"] | null }) {
  if (!email) return null;
  const rows: { label: string; value: number; hint: string; tone?: "good" | "wait" | "warn" }[] = [
    { label: "Ready to send", value: email.readyToSend, tone: "good",
      hint: "Copy written. These go out on the next tick, inside the mailbox caps." },
    { label: "Waiting on copy", value: email.awaitingCopy, tone: "wait",
      hint: "Scored, but nothing written yet. The autopilot writes 20 a tick, due ones first." },
    { label: "Queued right now", value: email.dueNow, tone: "good",
      hint: "Due this minute — what the next run will attempt." },
    { label: "Sequence running", value: email.running, tone: "wait",
      hint: "Thread open, follow-ups scheduled. Nothing for you to do." },
    { label: "Due, no copy yet", value: email.deferredNoCopy, tone: email.deferredNoCopy ? "warn" : undefined,
      hint: "Came due before copy existed. Held, never sent a generic template — and held keeps its date, so the same tick writes it and sends it. Should return to zero." },
  ];
  // "good" here means READY, not sent — it is blue (the machine will take it), never green.
  // Green is reserved for what has actually gone out; a ready-to-send count painted green made a
  // backlog look like a day's work already done.
  const toneClass = (t?: string) =>
    t === "warn" ? TONE.failed.text : t === "good" || t === "wait" ? TONE.auto.text : "text-[var(--text)]";

  return (
    <section className={`rounded-[14px] ${SURFACE.card} p-4`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-sm font-medium text-[var(--text)]">
          <Mail size={13} className={TONE.auto.text} /> Email
          <span className={`rounded px-1.5 py-0.5 text-[10px] ${TONE.auto.chip}`}>automatic</span>
        </h2>
        <p className="text-[11px] text-[var(--faint)]">
          {email.withAddress} people have an address · {email.sentToday} sent today · {email.capacityLeft} left in the mailboxes
        </p>
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        {rows.map((r) => (
          <div key={r.label} className={`rounded-lg ${SURFACE.inset} p-3`} title={r.hint}>
            <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">{r.label}</div>
            <div className={`mt-0.5 text-xl font-semibold tabular-nums ${toneClass(r.tone)}`}>{r.value}</div>
            <p className="mt-1 text-[10px] leading-snug text-[var(--faint)]">{r.hint}</p>
          </div>
        ))}
      </div>
      <p className="mt-3 text-[11px] text-[var(--faint)]">
        Email sends itself on a schedule. Nothing on this card needs you — it is here so you can
        see the machine working, and notice when it stops.
      </p>
    </section>
  );
}

// ── today ────────────────────────────────────────────────────────────────────

/**
 * The four tiles ARE the colour language.
 *
 * Each one is the whole of one tone, and they are mutually exclusive: a person or a touch belongs
 * to exactly one of them. Read left to right the row answers "did anything happen today, is the
 * machine alive, do I owe anyone anything, and how much of this is simply out of my hands" —
 * which is the entire question the old page could not answer without scrolling.
 */
function TodayStrip({ funnel, workable, dayResult }: {
  funnel: Funnel | null;
  workable: number;
  dayResult: Record<string, unknown> | null;
}) {
  const today = funnel?.today ?? null;
  const email = funnel?.email ?? null;
  const sent = today?.emailsSent ?? 0;
  const cap = today?.emailCapacity ?? 0;
  const byHand = today?.manualDone ?? 0;
  const pct = cap ? Math.min(100, Math.round((sent / cap) * 100)) : 0;

  // Waiting on THEM, summed from the stages that declare themselves waiting rooms. Not derived
  // by subtraction: the send stages overlap (one person can be in a connect stage and an email
  // stage at once), so only the flags can be trusted. The funnel VIEW is gone; the funnel
  // endpoint is not — this one number is all the page still takes from it.
  const waitingOnThem = (funnel?.send ?? []).filter((s) => s.waiting).reduce((n, s) => n + s.count, 0);
  const blocked = today && today.manualDue > workable ? today.manualDue - workable : 0;

  const nt = funnel?.newToday ?? null;
  const newPct = nt && nt.target ? Math.min(100, Math.round((nt.count / nt.target) * 100)) : 0;
  const hit = !!nt && nt.count >= nt.target;
  const cm = funnel?.conversationsMoved ?? null;

  return (
    <>
      {/* ── THE TWO NUMBERS ADAM STEERS BY ─────────────────────────────────────
          EFFORT and OUTCOME, side by side, because either one alone lies.

          Left: new PEOPLE reached today, not emails sent — on a day when four emails went out
          and exactly one of them opened a relationship, the combined figure said "4" and meant
          nothing.

          Right: conversations MOVED — replies answered, Looms sent, calls booked. Adam hit 34
          new people against a target of 25 with one call in the diary. Effort at 136%, outcome
          at one. A dashboard showing only the left-hand number rewards sending more. */}
      <section className="grid gap-3 lg:grid-cols-[1.4fr_1fr]">
      <div className={`rounded-[14px] border p-4 ${hit ? TONE.done.card : SURFACE.card}`}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-[var(--dim)]">
              <UserCheck size={11} className={hit ? TONE.done.text : TONE.you.text} /> New people reached today
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className={`text-4xl font-semibold tabular-nums ${hit ? TONE.done.text : "text-[var(--text)]"}`}>
                {nt?.count ?? 0}
              </span>
              <span className="text-lg text-[var(--faint)]">/ {nt?.target ?? 25}</span>
              {nt && !hit && (
                <span className="text-[11px] text-[var(--dim)]">{nt.remaining} to go — the noon batch sends them</span>
              )}
              {hit && <span className={`text-[11px] ${TONE.done.text}`}>target hit</span>}
            </div>
          </div>
          <div className="text-right text-[11px] text-[var(--faint)]">
            <div><span className="tabular-nums text-[var(--dim)]">{nt?.followUps ?? 0}</span> follow-ups on top</div>
            <div className="mt-0.5">first emails only — follow-ups are not counted here</div>
          </div>
        </div>
        <div className="mt-3 h-1.5 w-full overflow-hidden rounded bg-[var(--panel-2)]">
          <div className={`h-full ${hit ? "bg-[#34D399]" : "bg-[#F59E0B]"}`} style={{ width: `${newPct}%` }} />
        </div>
      </div>

      {/* No target on this one, deliberately. How many conversations move is not something you
          can decide to do more of — it is what the pipeline gives back. A target here would turn
          "answer the people who wrote to you" into a quota. */}
      <div className={`rounded-[14px] border p-4 ${(cm?.count ?? 0) > 0 ? TONE.done.card : SURFACE.card}`}>
        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-[var(--dim)]">
          <MessagesSquare size={11} className={(cm?.count ?? 0) > 0 ? TONE.done.text : TONE.waiting.text} />
          Conversations moved today
        </div>
        <div className="mt-1 flex items-baseline gap-2">
          <span className={`text-4xl font-semibold tabular-nums ${(cm?.count ?? 0) > 0 ? TONE.done.text : "text-[var(--text)]"}`}>
            {cm?.count ?? 0}
          </span>
          <span className="text-[11px] text-[var(--dim)]">people, not messages</span>
        </div>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[var(--dim)]">
          <span><span className="tabular-nums text-[var(--muted)]">{cm?.repliesAnswered ?? 0}</span> replies answered</span>
          <span><span className="tabular-nums text-[var(--muted)]">{cm?.loomsSent ?? 0}</span> Looms sent</span>
          <span><span className="tabular-nums text-[var(--muted)]">{cm?.callsBooked ?? 0}</span> calls booked</span>
        </div>
      </div>
      </section>

    <section className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {/* GREEN — finished. Everything that actually went out today, both lanes in one number,
          because "did anything leave the building" is one question. */}
      <div className={`rounded-[14px] border p-4 ${sent + byHand > 0 ? TONE.done.card : SURFACE.card}`}>
        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-[var(--dim)]">
          <Check size={11} className={TONE.done.text} /> Done today
        </div>
        <div className="mt-1 flex items-baseline gap-1.5">
          <span className={`text-2xl font-semibold tabular-nums ${sent + byHand > 0 ? TONE.done.text : "text-[var(--text)]"}`}>
            {sent + byHand}
          </span>
          <span className="text-sm text-[var(--faint)]">touches out</span>
        </div>
        <div className="mt-2 h-1 w-full overflow-hidden rounded bg-[var(--panel-2)]" title={`${sent} of ${cap} mailbox capacity used`}>
          <div className={`h-full ${TONE.done.dot}`} style={{ width: `${pct}%` }} />
        </div>
        <p className="mt-1.5 text-[10px] text-[var(--faint)]">
          <span className="text-[#aaa] tabular-nums">{sent}</span> email of {cap} ·{" "}
          <span className="text-[#aaa] tabular-nums">{byHand}</span> by hand
        </p>
      </div>

      {/* BLUE — running by itself. Nothing here is a to-do; it is here so a stopped machine is
          visible. Zero queued at four in the afternoon means something broke. */}
      <div className={`rounded-[14px] border p-4 ${SURFACE.card}`}>
        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-[var(--dim)]">
          <Mail size={11} className={TONE.auto.text} /> Running by itself
        </div>
        <div className="mt-1 flex items-baseline gap-1.5">
          <span className={`text-2xl font-semibold tabular-nums ${TONE.auto.text}`}>
            {(email?.running ?? 0).toLocaleString()}
          </span>
          <span className="text-sm text-[var(--faint)]">sequences</span>
        </div>
        <p className="mt-1.5 text-[10px] leading-snug text-[var(--faint)]">
          <span className="text-[#aaa] tabular-nums">{email?.dueNow ?? 0}</span> queued for the next tick ·{" "}
          <span className="text-[#aaa] tabular-nums">{email?.capacityLeft ?? 0}</span> mailbox sends left.
          Nothing on this tile needs you.
        </p>
      </div>

      {/* AMBER — waiting on YOU. The only tile that is a to-do list. */}
      <div className={`rounded-[14px] border p-4 ${workable > 0 ? TONE.you.card : SURFACE.card}`}>
        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-[var(--dim)]">
          <Clock size={11} className={TONE.you.text} /> Needs you
        </div>
        <div className={`mt-1 flex items-baseline gap-1.5`}>
          <span className={`text-2xl font-semibold tabular-nums ${workable > 0 ? TONE.you.text : "text-[var(--text)]"}`}>
            {workable}
          </span>
          <span className="text-sm text-[var(--faint)]">by hand</span>
        </div>
        <p className="mt-1.5 text-[10px] leading-snug text-[var(--faint)]">
          {workable > 0 ? "due now and actually workable — the list below" : "nothing outstanding right now"}
          {blocked > 0 && <> · <span className="text-[var(--dim)] tabular-nums">{blocked}</span> more due but blocked on an earlier step</>}
        </p>
      </div>

      {/* GREY — waiting on THEM. Flat and unlit on purpose: nothing Adam does today moves it. */}
      <div className={`rounded-[14px] border p-4 ${SURFACE.card}`}>
        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-[var(--dim)]">
          <Clock size={11} className="text-[var(--faint)]" /> Waiting on them
        </div>
        <div className="mt-1 flex items-baseline gap-1.5">
          <span className="text-2xl font-semibold tabular-nums text-[var(--dim)]">{waitingOnThem.toLocaleString()}</span>
          <span className="text-sm text-[var(--faint)]">people</span>
        </div>
        <p className="mt-1.5 text-[10px] leading-snug text-[var(--faint)]">
          Connects sent and unaccepted, sequences mid-flight. Nothing here moves until they accept
          or reply — importing who said yes is the only lever you have.
        </p>
      </div>

      {/* The last run's report, only once there IS one — email already sent while he slept, and
          the only thing to do with it is read what happened. */}
      {dayResult && (
        <div className="rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-3 text-sm text-[var(--muted)] sm:col-span-2 lg:col-span-4">
          <div className="mb-1 text-[10px] uppercase tracking-wide text-[var(--faint)]">Last run</div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {Object.entries({
              sent: (dayResult.send as Record<string, number> | undefined)?.sent ?? 0,
              replies: (dayResult.replies as Record<string, number> | undefined)?.human ?? 0,
              booked: (dayResult.bookings as Record<string, number> | undefined)?.booked ?? 0,
              scored: (dayResult.score as Record<string, number> | undefined)?.scored ?? 0,
              written: (dayResult.generate as Record<string, number> | undefined)?.written ?? 0,
            }).map(([k, v]) => (
              <span key={k}><span className="text-[var(--faint)]">{k}</span> <span className="text-[var(--text)]">{v}</span></span>
            ))}
          </div>
          {Array.isArray(dayResult.skipped) && (dayResult.skipped as string[]).length > 0 && (
            <ul className="mt-2 space-y-0.5 text-[10px] text-[var(--faint)]">
              {(dayResult.skipped as string[]).map((s, i) => <li key={i}>· {s}</li>)}
            </ul>
          )}
        </div>
      )}
    </section>
    </>
  );
}

// ── the acceptance marker ────────────────────────────────────────────────────


// ── the empty state ──────────────────────────────────────────────────────────

/**
 * An empty queue is ambiguous: work done, everything parked, or nothing imported yet. Right after
 * a migration it reads as "broken" when in fact 3,000+ people are sitting there deliberately held.
 * Say which.
 */
function EmptyQueue({ status }: { status: StatusResponse | null }) {
  if (!status) return null;
  if (status.migratedAwaitingResume > 0) {
    return (
      // The migration is finished — 0 contacts await unpause — so the page that reviewed and
      // resumed it has been removed. This branch survives only as a tripwire: if a paused batch
      // ever appears again it must SAY so rather than showing an empty queue, which is
      // indistinguishable from a broken one. It no longer offers a link to a page that is gone.
      <div className="rounded-[14px] border border-[var(--ember)]/40 bg-[var(--blue)]/[0.06] p-4">
        <div className="flex items-start gap-3">
          <Info className="mt-0.5 h-5 w-5 shrink-0 text-[var(--ember)]" />
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-medium text-[var(--text)]">
              {status.migratedAwaitingResume.toLocaleString()} contacts are imported and paused
            </h3>
            <p className="mt-1 max-w-2xl text-sm text-[#aaa]">
              Nothing sends and nothing appears in this queue while they are held. This should not
              happen any more — the migration finished — so tell Claude and it will resume them.
            </p>
          </div>
        </div>
      </div>
    );
  }
  if (status.contacts === 0) {
    return (
      <div className="rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-4 text-sm text-[var(--dim)]">
        No contacts yet. Add one by hand, or press <strong className="text-[var(--text)]">Run today</strong> to
        source and score a batch.
      </div>
    );
  }
  return (
    <div className="rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-4 text-sm text-[var(--dim)]">
      Nothing to send by hand right now.
      {status.next && (
        <> Next up: <span className="text-[var(--text)]">{status.next.label}</span>{" "}
          on {new Date(status.next.due_at).toLocaleDateString("en-GB",
            { weekday: "short", day: "numeric", month: "short" })}
          {status.next.auto ? " (sends automatically)" : ""}.</>
      )}
      {" "}Email sends on its own — an empty queue here is the normal state, not a stalled one.
      Watch the Email lane above for what actually went out.
    </div>
  );
}
