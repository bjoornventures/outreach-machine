"use client";

// Building blocks for the unified Outreach section (migration 0019).
//
// This is the presentation layer for ONE model: a contact, a plan, and the touches that plan
// materialises onto them. It replaces the split where the same human rendered three different
// ways depending on which table found them (leads / email_prospects / accounts), each with its
// own status vocabulary and its own "mark as sent" button.
//
// Two rules run through every component here, and both exist because of past damage:
//
//   1. A touch that is not workable is NEVER hidden. brand_touches scheduled a LinkedIn DM on
//      day 9 whether or not the day-7 connect had been accepted, so the queue routinely showed
//      work that could not be done — which trains you to ignore the queue. Now anything blocked
//      renders visibly WAITING, with the reason on it, and anything missing its channel (a
//      connect touch with no linkedin_url) renders as WORK ("find the profile"), never as a dead
//      link and never as a silent gap.
//
//   2. Every action patches local state first and reconciles afterwards. See useOptimistic below.
//
// NOTE: nothing in this file imports the database. Components take props and talk to
// /api/outreach/* over fetch.
//
// components/brand-ui.tsx used to hold a second, drifting copy of TouchTimeline, DueTouchCard and
// CHANNEL_ICON for the old Brands tab — the same concepts rendered two different ways. That tab is
// gone and nothing imported the file any more, so it was deleted (2026-09-07). These are the
// originals and the only ones.

import {
  useCallback, useEffect, useMemo, useRef, useState,
  type Dispatch, type SetStateAction,
} from "react";
import Link from "next/link";
import {
  Mail, Phone, Briefcase, Camera, Heart, ListChecks, UserPlus,
  Check, SkipForward, Loader2, ChevronDown, ChevronRight, ExternalLink, Search, ArrowUpDown,
  Star, AlertTriangle, Copy, Clock, Square, CheckSquare, Plus, X,
  Image as ImageIcon, Download, Sparkles, RefreshCw,
} from "lucide-react";
import type {
  Contact, ContactTier, DueTouch, Touch, TouchChannel, TouchStatus,
} from "@/lib/types";
import { CLOSED_CONTACT_STATUSES } from "@/lib/types";
import {
  planFor, isEligible, blockedReason, stepLabel, isBannerStep,
  CHANNEL_LABEL, type PlannedStep, type EligibilityTouch,
} from "@/lib/sequence-plan";
// The colour language lives in one place — see the header of lib/ui-tokens.ts for what each tone
// means. Nothing in this file picks a hex of its own any more; that is how green came to mean four
// unrelated things on the same screen.
import {
  TONE, SURFACE, LEGEND, LANE_LABEL, laneStyle, gradeStyle, statusStyle, touchTone,
  type Tone,
} from "@/lib/ui-tokens";
export { CHANNEL_LABEL };
export { LANE_LABEL };

/**
 * Copied, deliberately, from lib/brand-touches.ts rather than imported.
 *
 * That module imports supabaseAdmin, and lib/supabase.ts says in as many words: never import this
 * from a client component. The now-deleted brand-ui.tsx did import PHONE_OUTCOMES from there and
 * got away with it only because the bundler happens to tree-shake it — one added side effect in
 * that module and the service-role client ends up in the browser bundle. Five strings are not
 * worth that bet.
 */
export const PHONE_OUTCOMES: { key: string; label: string }[] = [
  { key: "spoke", label: "Spoke to them" },
  { key: "gatekeeper", label: "Gatekeeper" },
  { key: "callback", label: "Callback booked" },
  { key: "no_answer", label: "No answer" },
  { key: "wrong_number", label: "Wrong number" },
];

// ── shared shapes ────────────────────────────────────────────────────────────

/** Body of POST /api/outreach/touches/[id]. */
export interface CompleteBody {
  status: TouchStatus;
  outcome?: string;
  note?: string;
}

/** Resolved copy for a touch. Resolved server-side from template_key — never stored in the DB. */
export interface TouchCopy {
  subject?: string | null;
  body: string | null;
}

export const CHANNEL_ICON: Record<TouchChannel, typeof Mail> = {
  email: Mail,
  linkedin_connect: UserPlus,
  linkedin_dm: Briefcase,
  instagram_dm: Camera,
  instagram_engage: Heart,
  phone: Phone,
  task: ListChecks,
};

// `score_tier` is the A/B/C FIT grade. It is not `contact.tier`, which is the lane
// (standard | high_value). These were one field once and conflating them is how a high-value
// contact ended up styled as a C.
//
// The two now render on different axes entirely: the grade is a neutral contrast ramp
// (gradeStyle) and the lane is violet (laneStyle), so a coloured chip on a row can only ever
// mean one of them. See lib/ui-tokens.ts.

/**
 * The lane badge. Violet, and violet means nothing else anywhere in the app.
 *
 * Standard renders as NOTHING by default: 1,400 of 1,453 live people are standard, so drawing a
 * chip for them buries the twenty that matter. `always` is for the contact page, where the field
 * has to be legible even when it is the boring value.
 */
export function LaneBadge({ tier, always, className = "" }: {
  tier: ContactTier; always?: boolean; className?: string;
}) {
  if (tier !== "high_value" && !always) return null;
  const st = laneStyle(tier);
  return (
    <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${st.chip} ${className}`}
      title={tier === "high_value"
        ? "High-value lane — research, an asset, then a personalised first touch"
        : "Standard lane — the volume cadence, email first"}>
      {tier === "high_value" && <Star size={9} className="fill-current" />}
      {LANE_LABEL[tier]}
    </span>
  );
}

/** The fit grade chip. Neutral by design — a grade is not a state of progress. */
export function GradeBadge({ grade, score }: { grade: string | null; score?: number | null }) {
  if (!grade) return <span className="text-[var(--faint)]">—</span>;
  return (
    <span className={`rounded px-1.5 py-0.5 text-[10px] ${gradeStyle(grade)}`}
      title={`Fit grade ${grade}${score != null ? ` · score ${score}` : ""} — how good a match they are. Not their lane.`}>
      Fit {grade}{score != null ? ` ${score}` : ""}
    </span>
  );
}

/**
 * Promote to the high-value lane, from wherever you happen to be looking at the person.
 *
 * One click, no confirm dialog: promoting is reversible in effect (the prep tasks are just
 * touches, and nothing sends until they are ticked) and the whole point is that spotting someone
 * worth real effort should cost one gesture, not a navigation.
 *
 * The server side is promoteToHighValue() → materializePlan(id, "high_value"), which lands the
 * three prep tasks AND the dependency that stops the personalised email until they are done.
 */
export function PromoteButton({ contactId, onDone, onError, label = "Promote", size = "sm" }: {
  contactId: string;
  onDone?: () => void;
  onError?: (m: string) => void;
  label?: string;
  size?: "sm" | "md";
}) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function go(e: React.MouseEvent) {
    e.stopPropagation();
    setBusy(true);
    try {
      const r = await fetch(`/api/outreach/contacts/${contactId}`, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "promote" }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { onError?.((d as { error?: string }).error ?? `HTTP ${r.status}`); return; }
      setDone(true);
      onDone?.();
    } catch {
      onError?.("Couldn't reach the server.");
    } finally { setBusy(false); }
  }

  const pad = size === "md" ? "px-2.5 py-1 text-xs" : "px-2 py-1 text-[10px]";
  return (
    <button onClick={(e) => void go(e)} disabled={busy || done}
      title="Move them to the high-value lane: three prep tasks land first, and nothing sends until they are ticked"
      className={`inline-flex items-center gap-1 rounded ${pad} disabled:opacity-50 cursor-pointer ${TONE.lane.button}`}>
      {busy ? <Loader2 size={10} className="animate-spin" /> : <Star size={10} className={done ? "fill-current" : ""} />}
      {done ? "High value" : label}
    </button>
  );
}

// ── the high-value prep checklist ────────────────────────────────────────────
//
// The gate is already a safety property: HIGH_VALUE_PLAN chains three `task` steps and hangs the
// personalised first email off the last of them, so isEligible() will not release the email until
// the research is done. What was missing was any way to SEE it. A rule enforced in code and
// invisible in the UI reads, from the outside, as "the system isn't sending to this person" —
// which is how a high-value prospect sits untouched for a week.

export interface PrepRow {
  id: string;
  label: string;
  hint: string | null;
  status: TouchStatus;
  /** Non-null = an earlier prep step is not ticked yet. Prep is strictly ordered. */
  blocked: string | null;
}

/** How many `task` steps the high-value plan has. The denominator, from the plan, never hard-coded. */
export const PREP_TOTAL = planFor("high_value").filter((p) => p.channel === "task").length;

/** Pull the prep steps out of a contact's real touch rows. */
export function prepRowsFrom(touches: Touch[]): PrepRow[] {
  const tasks = touches.filter((t) => t.channel === "task").sort((a, b) => a.seq - b.seq);
  const siblings: EligibilityTouch[] = touches.map((t) => ({
    seq: t.seq, status: t.status, due_at: t.due_at, outcome: t.outcome,
    depends_on_seq: t.depends_on_seq, depends_on_outcome: t.depends_on_outcome,
  }));
  return tasks.map((t) => ({
    id: t.id, label: t.label, hint: t.hint,
    status: t.status,
    blocked: blockedReason(
      { seq: t.seq, status: t.status, due_at: t.due_at, outcome: t.outcome,
        depends_on_seq: t.depends_on_seq, depends_on_outcome: t.depends_on_outcome },
      siblings
    ),
  }));
}

/**
 * The checklist itself. Violet, because it belongs to the LANE, not to a status — the individual
 * ticks go green as they complete, which is the one place the two vocabularies sit side by side
 * and they mean exactly what they say.
 */
export function PrepChecklist({ rows, done, total = PREP_TOTAL, onTick, busyId, className = "" }: {
  rows: PrepRow[];
  done: number;
  total?: number;
  onTick?: (id: string) => void;
  busyId?: string | null;
  className?: string;
}) {
  const complete = done >= total;
  const pct = total ? Math.round((done / total) * 100) : 0;

  return (
    <div className={`rounded-lg border ${complete ? TONE.done.card : TONE.lane.card} p-3 ${className}`}>
      <div className="flex flex-wrap items-center gap-2">
        <ListChecks size={12} className={complete ? TONE.done.text : TONE.lane.text} />
        <span className="text-[11px] font-medium text-[var(--text)]">Prep</span>
        <span className={`rounded px-1.5 py-0.5 text-[10px] tabular-nums ${complete ? TONE.done.chip : TONE.lane.chip}`}>
          {done} of {total}
        </span>
        <span className="text-[10px] text-[var(--dim)]">
          {complete
            ? "done — the personalised first email is unlocked"
            : "the first email unlocks when this is done"}
        </span>
      </div>

      <div className="mt-2 h-1 w-full overflow-hidden rounded bg-[var(--panel-2)]">
        <div className={`h-full ${complete ? TONE.done.dot : TONE.lane.dot}`} style={{ width: `${pct}%` }} />
      </div>

      <ol className="mt-2 space-y-1">
        {rows.map((r, i) => {
          const isDone = r.status === "done";
          const isSkipped = r.status === "skipped";
          const waiting = !!r.blocked && !isDone && !isSkipped;
          // Only the next unticked step is workable — prep is strictly ordered, because you
          // cannot build the asset before you have done the research.
          const workable = !isDone && !isSkipped && !waiting && !!onTick;
          return (
            <li key={r.id} className="flex items-start gap-2">
              <button disabled={!workable || busyId === r.id} onClick={() => onTick?.(r.id)}
                title={workable ? "Tick this off" : waiting ? (r.blocked ?? "") : isDone ? "Done" : "Skipped"}
                className={`mt-0.5 shrink-0 ${workable ? "cursor-pointer hover:brightness-125" : "cursor-default"}`}>
                {busyId === r.id ? <Loader2 size={13} className="animate-spin text-[var(--dim)]" />
                  : isDone ? <CheckSquare size={13} className={TONE.done.text} />
                  : isSkipped ? <SkipForward size={13} className="text-[var(--faint)]" />
                  : waiting ? <Clock size={13} className="text-[var(--faint)]" />
                  : <Square size={13} className={TONE.you.text} />}
              </button>
              <div className="min-w-0">
                <div className={`text-[11px] ${isDone ? "text-[#7bbf9a] line-through" : waiting ? "text-[var(--faint)]" : "text-[var(--text)]"}`}>
                  <span className="tabular-nums text-[var(--faint)]">{i + 1}.</span> {r.label}
                </div>
                {/* State is stated in words as well as colour, always. */}
                {waiting
                  ? <div className="text-[10px] italic text-[var(--faint)]">{r.blocked}</div>
                  : r.hint && !isDone && <div className="text-[10px] leading-snug text-[var(--dim)]">{r.hint}</div>}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** Three tiny pips in the table's Lane cell — prep progress without opening anything. */
function PrepPips({ touches }: { touches: Touch[] }) {
  const rows = prepRowsFrom(touches);
  // No touch rows loaded (the Leads page deliberately does not fetch them) — say nothing rather
  // than draw three empty pips that would read as "no prep done".
  if (!rows.length) return null;
  const done = rows.filter((r) => r.status === "done").length;
  return (
    <span className="ml-1.5 inline-flex items-center gap-0.5 align-middle"
      title={`Prep ${done} of ${rows.length} — the personalised first email unlocks at ${rows.length}`}>
      {rows.map((r) => (
        <span key={r.id} className={`h-1.5 w-1.5 rounded-full ${
          r.status === "done" ? TONE.done.dot : "border border-[#A78BFA]/50"}`} />
      ))}
    </span>
  );
}

/**
 * The legend. A colour language nobody was taught is decoration.
 */
export function ColourLegend({ className = "" }: { className?: string }) {
  return (
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-1 ${className}`}>
      {LEGEND.map((l) => (
        <span key={l.tone} className="inline-flex items-center gap-1.5 text-[10px] text-[var(--dim)]" title={l.means}>
          <span className={`h-2 w-2 rounded-full ${TONE[l.tone].dot}`} />
          <span className="text-[#aaa]">{l.label}</span>
          <span className="hidden text-[var(--faint)] lg:inline">{l.means}</span>
        </span>
      ))}
    </div>
  );
}

function nameOf(c: { full_name: string | null; company: string | null; email?: string | null }): string {
  return c.full_name || c.company || c.email || "Unknown";
}

function href(url: string): string {
  return url.startsWith("http") ? url : `https://${url}`;
}

function daysLateOf(dueAt: string | null): number {
  if (!dueAt) return 0;
  return Math.floor((Date.now() - new Date(dueAt).getTime()) / 86_400_000);
}

// ── useOptimistic — the reason the board feels instant ────────────────────────

/**
 * Lifted from the /track board, where it fixed a real problem: the whole-board read is SLOW
 * (Supabase free tier), and every action used to await the write AND that read before the card
 * stopped spinning, so a single click cost tens of seconds.
 *
 * The fix: change the list locally the moment you click, fire the write in the background,
 * reconcile afterwards. `patchLocal(id, null)` removes the item; a partial patches it in place.
 *
 * Refreshes are COALESCED. Clicking through ten queue cards fired ten full reads on top of each
 * other; now the last click wins and one read lands ~1.2s later.
 */
export function useOptimistic<T extends { id: string }>(
  fetcher: () => Promise<T[]>,
  opts: { delayMs?: number; auto?: boolean } = {}
): {
  items: T[];
  setItems: Dispatch<SetStateAction<T[]>>;
  patchLocal: (id: string, patch: Partial<T> | null) => void;
  scheduleRefresh: () => void;
  refresh: () => Promise<void>;
  loading: boolean;
  error: string | null;
  setError: Dispatch<SetStateAction<string | null>>;
} {
  const { delayMs = 1200, auto = true } = opts;
  const [items, setItems] = useState<T[]>([]);
  const [loading, setLoading] = useState(auto);
  const [error, setError] = useState<string | null>(null);

  // Keep the fetcher in a ref so a caller passing an inline arrow doesn't re-trigger the
  // effect on every render (that was an infinite refetch loop the first time around).
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const refresh = useCallback(async () => {
    try {
      const next = await fetcherRef.current();
      setItems(next);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Load failed");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (auto) void refresh();
  }, [auto, refresh]);

  const patchLocal = useCallback((id: string, patch: Partial<T> | null) => {
    setItems((prev) =>
      patch === null ? prev.filter((x) => x.id !== id) : prev.map((x) => (x.id === id ? { ...x, ...patch } : x))
    );
  }, []);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleRefresh = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void refresh(); }, delayMs);
  }, [refresh, delayMs]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  return { items, setItems, patchLocal, scheduleRefresh, refresh, loading, error, setError };
}

// ── the timeline rail ────────────────────────────────────────────────────────

interface RailRow {
  key: string;
  seq: number;
  channel: TouchChannel;
  label: string;
  hint: string | null;
  day_offset: number;
  auto: boolean;
  status: TouchStatus;
  outcome: string | null;
  note: string | null;
  due_at: string | null;
  /** null = this node comes from the plan, not from a materialised touch. */
  touch: Touch | null;
  eligible: boolean;
  blocked: string | null;
}

/**
 * Merge the plan for a tier with whatever touches actually exist. The plan is the skeleton so a
 * contact who hasn't been touched yet still shows the whole road ahead — an empty timeline reads
 * as "nothing to do here", which is the opposite of the truth.
 *
 * Any touch whose seq isn't in the plan (a post-Loom enrolment, a plan that changed under a live
 * contact) is appended rather than dropped. Losing a real, completed touch off the rail because
 * the plan moved on is worse than an odd-looking node.
 */
function buildRail(touches: Touch[], tier: ContactTier): RailRow[] {
  const plan: PlannedStep[] = planFor(tier);
  const siblings: EligibilityTouch[] = touches.map((t) => ({
    seq: t.seq, status: t.status, due_at: t.due_at, outcome: t.outcome,
    depends_on_seq: t.depends_on_seq, depends_on_outcome: t.depends_on_outcome,
  }));

  const fromTouch = (t: Touch, step?: PlannedStep): RailRow => {
    const e: EligibilityTouch = {
      seq: t.seq, status: t.status, due_at: t.due_at, outcome: t.outcome,
      depends_on_seq: t.depends_on_seq, depends_on_outcome: t.depends_on_outcome,
    };
    return {
      key: t.id, seq: t.seq, channel: t.channel, label: t.label || step?.label || `Step ${t.seq}`,
      hint: t.hint ?? step?.hint ?? null, day_offset: t.day_offset, auto: t.auto,
      status: t.status, outcome: t.outcome, note: t.note, due_at: t.due_at,
      touch: t,
      eligible: isEligible(e, siblings),
      // due_at === null is "not anchored yet" — blockedReason already words that as "Not started yet".
      blocked: blockedReason(e, siblings),
    };
  };

  const rows: RailRow[] = plan.map((p) => {
    const t = touches.find((x) => x.seq === p.seq && x.channel === p.channel);
    if (t) return fromTouch(t, p);
    return {
      key: `plan-${p.seq}`, seq: p.seq, channel: p.channel, label: p.label, hint: p.hint ?? null,
      day_offset: p.day_offset, auto: p.auto, status: "pending" as TouchStatus,
      outcome: null, note: null, due_at: null, touch: null,
      eligible: false, blocked: "Not started yet",
    };
  });

  const covered = new Set(rows.map((r) => r.touch?.id).filter(Boolean));
  const extras = touches.filter((t) => !covered.has(t.id)).map((t) => fromTouch(t));
  return [...rows, ...extras.sort((a, b) => a.seq - b.seq)];
}

/**
 * The per-contact rail. Driven by `planFor(tier)`, not by a single hard-coded plan — the whole
 * point of the unified model is that standard and high-value are the same engine with different
 * steps, so the UI must not know which one it's drawing.
 *
 * Colour carries the state: green = done, amber = workable NOW, slate + dashed = waiting on
 * something (hover for the reason), hollow = not started.
 */
export function TouchTimeline({ touches, tier, onAct }: {
  touches: Touch[];
  tier: ContactTier;
  onAct?: (t: Touch) => void;
}) {
  const rows = useMemo(() => buildRail(touches, tier), [touches, tier]);

  return (
    <div className="flex items-start gap-0 overflow-x-auto pb-1">
      {rows.map((r, i) => {
        const Icon = CHANNEL_ICON[r.channel];
        const waiting = !!r.blocked && r.status !== "done" && r.status !== "skipped";
        const notStarted = r.due_at === null && r.status === "pending";
        // Only manual, eligible, materialised touches are clickable. Clicking an email node would
        // record a send that never happened; clicking a plan placeholder has no row to write to.
        const actionable = r.eligible && !r.auto && !!r.touch && !!onAct;

        // One mapping, shared with the table dots and the queue cards. An eligible AUTO step is
        // blue, not amber: the machine sends it, and putting it in the amber pile is how the
        // queue came to show work that was never Adam's to do.
        const tone = touchTone({ status: r.status, eligible: r.eligible, blocked: waiting, auto: r.auto });
        const ring = TONE[tone].ring;

        const title = [r.label, r.hint, r.blocked ? `— ${r.blocked}` : null].filter(Boolean).join(" · ");

        return (
          <div key={r.key} className="flex min-w-[104px] flex-1 flex-col items-center">
            <div className="flex w-full items-center">
              <div className={`h-px flex-1 ${i === 0 ? "bg-transparent" : rows[i - 1].status === "done" ? "bg-[#34D399]/40" : "bg-[var(--line)]"}`} />
              <button
                disabled={!actionable}
                onClick={() => actionable && r.touch && onAct?.(r.touch)}
                title={title}
                className={[
                  "flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition-colors",
                  ring,
                  actionable ? "cursor-pointer hover:brightness-125 pulse-soft" : "cursor-default",
                ].join(" ")}
              >
                {r.status === "done" ? <Check size={13} />
                  : r.status === "skipped" ? <SkipForward size={12} />
                  : waiting && !notStarted ? <Clock size={12} />
                  : <Icon size={13} />}
              </button>
              <div className={`h-px flex-1 ${i === rows.length - 1 ? "bg-transparent" : r.status === "done" ? "bg-[#34D399]/40" : "bg-[var(--line)]"}`} />
            </div>
            <div className="mt-1.5 px-1 text-center">
              <div className={`text-[10px] font-medium ${
                tone === "done" ? "text-[#7bbf9a]" : tone === "neutral" ? "text-[var(--dim)]" : TONE[tone].text}`}>
                {r.label}
              </div>
              <div className="text-[9px] text-[var(--faint)]">
                {CHANNEL_LABEL[r.channel]} · d{r.day_offset}
                {!r.auto && <span className="ml-1 text-[var(--faint)]">·&nbsp;manual</span>}
              </div>
              {/* Blocked is stated, never implied by absence. */}
              {waiting && (
                <div className="mt-0.5 text-[9px] italic text-[var(--faint)]" title={r.blocked ?? undefined}>
                  {notStarted ? "not started" : r.blocked}
                </div>
              )}
              {/* A recorded outcome is a fact about the past, not a running job — blue here read
                  as "in flight". Neutral, with the word doing the work. */}
              {r.outcome && <div className="mt-0.5 text-[9px] text-[var(--dim)]">{r.outcome.replace(/_/g, " ")}</div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── the due-touch action card — the actual to-do list ────────────────────────

/** Per-channel outcome buttons. `status` is what the API writes; `outcome` is the detail. */
const OUTCOMES: Partial<Record<TouchChannel, { key: string; label: string; status: TouchStatus; accent?: boolean }[]>> = {
  // "accepted" is the outcome the day-8 voice DM depends on (depends_on_outcome), so recording
  // it accurately here is what unblocks the next step. "pending" = invite sent, not yet accepted.
  linkedin_connect: [
    { key: "accepted", label: "Accepted", status: "done", accent: true },
    { key: "pending", label: "Sent, pending", status: "done" },
    { key: "skipped", label: "Skipped", status: "skipped" },
  ],
  linkedin_dm: [
    { key: "sent", label: "Sent", status: "done", accent: true },
    { key: "no_reply", label: "No reply", status: "done" },
  ],
  instagram_dm: [
    { key: "sent", label: "Sent", status: "done", accent: true },
    { key: "no_reply", label: "No reply", status: "done" },
  ],
};

// ── the banner, which IS the LinkedIn DM ─────────────────────────────────────

interface BannerKitResponse {
  banner: string | null;
  message: string | null;
  leadId: string | null;
  canGenerate: boolean;
  reason: string | null;
  generating?: boolean;
  run?: { status: string; error?: string | null } | null;
}

/**
 * The banner half of the LinkedIn DM step.
 *
 * The play is banner-first: connect → they accept → build a branded banner for THEIR company →
 * send the banner as an image with the message attached. The copy behind li_dm_first opens "jag
 * har gjort en banner åt dig" — so a DM card offering only a Copy-message button was offering
 * half the touch and quietly turned the whole campaign into "just messages".
 *
 * One combined action, because the actual gesture in LinkedIn is one gesture: copy the message,
 * download the image, open the profile. Then in their chat: attach → pick the banner → ⌘V.
 *
 * The fetch is per-card and lazy, and the card only mounts this for a WORKABLE DM — the 743
 * people whose connect hasn't come back accepted render blocked, mount nothing, and cost nothing.
 */
function BannerPanel({ touch }: { touch: DueTouch }) {
  const [kit, setKit] = useState<BannerKitResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [prepped, setPrepped] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/outreach/banner/${touch.contact_id}`);
      const d = (await r.json().catch(() => ({}))) as BannerKitResponse & { error?: string };
      if (!r.ok) { setErr(d.error ?? `HTTP ${r.status}`); return; }
      setKit(d);
      setErr(d.run?.status === "error" ? (d.run.error ?? "The last build failed.") : null);
    } catch { setErr("Couldn't reach the server."); }
    finally { setLoading(false); }
  }, [touch.contact_id]);
  useEffect(() => { void load(); }, [load]);

  // Poll only while a build is actually in flight. A banner takes a minute or so (enrichment,
  // palette, design pass, puppeteer render) and the run survives navigation, so the card
  // re-attaches to it on the next mount rather than starting a second one.
  useEffect(() => {
    if (!kit?.generating) return;
    const t = setInterval(() => { void load(); }, 4000);
    return () => clearInterval(t);
  }, [kit?.generating, load]);

  async function generate() {
    setBusy(true); setErr(null);
    try {
      const r = await fetch(`/api/outreach/banner/${touch.contact_id}`, { method: "POST" });
      const d = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) { setErr(d.error ?? `HTTP ${r.status}`); return; }
      setKit((k) => (k ? { ...k, generating: true } : k));
      await load();
    } catch { setErr("Couldn't reach the server."); }
    finally { setBusy(false); }
  }

  async function downloadBanner() {
    if (!kit?.banner) return;
    try {
      const res = await fetch(kit.banner);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `banner-${(touch.full_name ?? "contact").replace(/\s+/g, "-")}.png`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      // A blocked blob download still beats no banner — open it and let him save it by hand.
      window.open(kit.banner, "_blank");
    }
  }

  // The stored message wins over the freshly rendered template: it is the one written in the
  // language the kit actually came out in. A Swede who posts in English gets an English banner
  // and a Swedish DM, and that split is deliberate — a browser-side guess would break it.
  const message = kit?.message ?? null;

  async function prepSend() {
    if (message) { try { await navigator.clipboard.writeText(message); } catch { /* clipboard blocked */ } }
    if (touch.linkedin_url) window.open(touch.linkedin_url, "_blank");
    void downloadBanner();
    setPrepped(true);
  }

  if (loading) {
    return (
      <div className="mt-3 flex items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-[10px] text-[var(--faint)]">
        <Loader2 size={11} className="animate-spin" /> Looking for their banner…
      </div>
    );
  }

  return (
    <div className="mt-3 rounded-lg border border-[var(--line)] bg-[var(--panel-2)] p-2.5">
      <div className="mb-2 flex items-center gap-2">
        <ImageIcon size={11} className="text-[var(--dim)]" />
        <span className="text-[10px] font-medium uppercase tracking-wide text-[var(--dim)]">Banner</span>
        {/* A build in flight is the machine working — blue, not amber. Amber would claim it is
            waiting on Adam, and it is not. */}
        {kit?.generating && (
          <span className={`inline-flex items-center gap-1 text-[10px] ${TONE.auto.text}`}>
            <Loader2 size={9} className="animate-spin" /> building…
          </span>
        )}
        <button onClick={() => void load()} title="Refresh"
          className="ml-auto text-[var(--faint)] hover:text-[var(--text)] cursor-pointer"><RefreshCw size={10} /></button>
      </div>

      {kit?.banner ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={kit.banner} alt="Banner" className="w-full rounded border border-[var(--line)]" />
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <button onClick={() => void prepSend()}
              title="Copies the message, opens their profile and downloads the banner — then in the chat: attach → pick the banner, ⌘V the message"
              className="inline-flex items-center gap-1 rounded-full bg-[var(--blue)]/15 px-2.5 py-1 text-[10px] text-[var(--ember)] hover:bg-[var(--blue)]/25 cursor-pointer">
              <Download size={11} /> {prepped ? "Ready → attach banner · ⌘V message" : "Copy message + open profile + download banner"}
            </button>
            <button onClick={() => void downloadBanner()} title="Download the PNG only"
              className="inline-flex items-center gap-1 rounded-md border border-[var(--line)] px-2 py-1 text-[10px] text-[var(--dim)] hover:border-[var(--ember)] hover:text-[var(--text)] cursor-pointer">
              <Download size={10} /> PNG
            </button>
            <button onClick={() => void generate()} disabled={busy || kit.generating}
              title="Rebuild the banner + message"
              className="inline-flex items-center gap-1 rounded-md border border-[var(--line)] px-2 py-1 text-[10px] text-[var(--dim)] hover:border-[#F59E0B] hover:text-[var(--text)] disabled:opacity-40 cursor-pointer">
              {busy ? <Loader2 size={10} className="animate-spin" /> : <Sparkles size={10} />} Rebuild
            </button>
          </div>
        </>
      ) : kit?.canGenerate ? (
        <div className="flex flex-wrap items-center gap-2">
          <button onClick={() => void generate()} disabled={busy || kit.generating}
            className="inline-flex items-center gap-1 rounded-md bg-[#F59E0B]/15 px-2.5 py-1 text-[10px] text-[#F59E0B] hover:bg-[#F59E0B]/25 disabled:opacity-40 cursor-pointer">
            {busy || kit.generating ? <Loader2 size={10} className="animate-spin" /> : <Sparkles size={10} />}
            {kit.generating ? "Building the banner…" : "Build the banner"}
          </button>
          <span className="text-[10px] text-[var(--faint)]">
            No banner yet — the message says you made them one, so build it before you send.
          </span>
        </div>
      ) : (
        <p className="inline-flex items-start gap-1 text-[10px] leading-relaxed text-[#F59E0B]">
          <AlertTriangle size={10} className="mt-0.5 shrink-0" /> {kit?.reason ?? "No banner and nothing to build one from."}
        </p>
      )}

      {err && <p className={`mt-2 text-[10px] ${TONE.failed.text}`}>{err}</p>}
    </div>
  );
}

/**
 * One card per touch that's due. Everything needed to DO the touch is on the card — the number as
 * a tel: link, the profile URL, the copy behind one button — so working the queue never means
 * opening the contact.
 *
 * `onComplete` fires BEFORE the write lands so the page can remove the card immediately (see
 * useOptimistic). The card still owns the POST; failures come back through `onError` because a
 * card that silently reappears reads as a broken queue.
 */
export function DueTouchCard({ touch, onComplete, copy, onError, onPromoted }: {
  touch: DueTouch;
  onComplete?: (id: string, body: CompleteBody) => void;
  copy?: TouchCopy | null;
  onError?: (message: string) => void;
  /** Fired after a successful promote so the page can re-read the queue (the plan just changed). */
  onPromoted?: () => void;
}) {
  const t = touch;
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [openNote, setOpenNote] = useState(false);
  const [copied, setCopied] = useState(false);
  const Icon = CHANNEL_ICON[t.channel];

  async function record(status: TouchStatus, outcome?: string) {
    setBusy(outcome ?? status);
    const body: CompleteBody = { status, ...(outcome ? { outcome } : {}), ...(note ? { note } : {}) };
    onComplete?.(t.id, body); // optimistic — the card is leaving, and that IS the truth
    try {
      const r = await fetch(`/api/outreach/touches/${t.id}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        throw new Error((d as { error?: string }).error ?? `Save failed (${r.status})`);
      }
    } catch (e) {
      onError?.(e instanceof Error ? e.message : "Couldn't record that touch — try again.");
    } finally {
      setBusy(null);
    }
  }

  async function copyMessage() {
    if (!copy?.body) return;
    try {
      await navigator.clipboard.writeText(copy.body);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked — nothing useful to say */ }
  }

  const daysLate = daysLateOf(t.due_at);
  const outcomes = t.channel === "phone" ? null : OUTCOMES[t.channel];
  const blocked = !!t.blocked_reason;

  // LinkedIn people-search fallback. A connect touch with no URL is WORK, not a dead link — the
  // old card rendered "no LinkedIn URL — skip", which quietly deleted the lead from the pipeline.
  const findUrl = `https://www.linkedin.com/search/results/people/?keywords=${
    encodeURIComponent([t.full_name, t.company].filter(Boolean).join(" "))}`;

  // Blocked = waiting on them (grey, flat). Workable = waiting on YOU (amber). A high-value card
  // additionally carries a violet left edge, so the twenty that matter are findable in a column
  // of a hundred without reading a word.
  const tone: Tone = blocked ? "waiting" : "you";
  const hv = t.contact_tier === "high_value";

  return (
    <div className={`rounded-[14px] border p-4 ${TONE[tone].card} ${hv ? "border-l-2 border-l-[#A78BFA]" : ""}`}>
      <div className="flex items-start gap-3">
        <div className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border ${
          blocked ? "border-[var(--line)] bg-[var(--panel-2)] text-[var(--faint)]" : `${TONE.you.border} bg-[#F59E0B]/10 ${TONE.you.text}`}`}>
          <Icon size={14} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-medium text-[var(--text)]">{nameOf(t)}</span>
            {t.company && t.full_name && <span className="truncate text-[11px] text-[var(--dim)]">{t.company}</span>}
            <GradeBadge grade={t.score_tier} />
            <LaneBadge tier={t.contact_tier} />
            {/* Promote from the queue itself. Recognising "actually, I really want this one"
                happens while working the list, not while browsing a table — making him navigate
                to find the button is how the high-value lane stayed empty. */}
            {t.contact_tier === "standard" && (
              <PromoteButton contactId={t.contact_id} onDone={onPromoted} onError={onError} />
            )}
            {daysLate > 0 && <span className={`text-[10px] ${TONE.you.text}`}>{daysLate}d late</span>}
            {t.language && <span className="text-[10px] uppercase text-[var(--faint)]">{t.language}</span>}
          </div>
          <div className="mt-0.5 text-[11px] text-[#aaa]">
            <span className={blocked ? "text-[var(--dim)]" : TONE.you.text}>{t.label}</span>
            <span className="text-[var(--faint)]"> · {CHANNEL_LABEL[t.channel]} · step {t.seq}</span>
          </div>
          {t.hint && <p className="mt-1 text-[10px] leading-relaxed text-[var(--dim)]">{t.hint}</p>}
          {blocked && (
            <p className="mt-1.5 inline-flex items-center gap-1 rounded border border-[var(--line)] px-1.5 py-0.5 text-[10px] text-[var(--dim)]">
              <Clock size={10} /> {t.blocked_reason}
            </p>
          )}

          {/* Everything needed to actually do it, without opening the contact. */}
          <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px]">
            {t.channel === "phone" && (
              t.phone
                /* A phone NUMBER is a link, not a completed call. It was green, which put "done"
                   next to a call that has not happened — chrome blue, like every other channel. */
                ? <a href={`tel:${t.phone.replace(/\s/g, "")}`} className="inline-flex items-center gap-1 rounded-full border border-[var(--ember)]/40 bg-[var(--blue)]/10 px-2.5 py-1 font-medium text-[var(--ember)] hover:bg-[var(--blue)]/20"><Phone size={11} /> {t.phone}</a>
                : <span className="inline-flex items-center gap-1 text-[#EF4444]"><AlertTriangle size={11} /> no number — find one or skip</span>
            )}

            {(t.channel === "linkedin_connect" || t.channel === "linkedin_dm") && (
              t.linkedin_url
                ? <a href={t.linkedin_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[var(--ember)] hover:underline"><Briefcase size={11} /> Open profile <ExternalLink size={9} /></a>
                : <a href={findUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-md border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-2.5 py-1 font-medium text-[#F59E0B] hover:bg-[#F59E0B]/20"><Search size={11} /> Find profile <ExternalLink size={9} /></a>
            )}

            {(t.channel === "instagram_dm" || t.channel === "instagram_engage") && (
              t.instagram_handle
                ? <a href={`https://instagram.com/${t.instagram_handle.replace(/^@/, "")}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[var(--ember)] hover:underline"><Camera size={11} /> @{t.instagram_handle.replace(/^@/, "")} <ExternalLink size={9} /></a>
                : <span className="inline-flex items-center gap-1 text-[#EF4444]"><AlertTriangle size={11} /> no handle — find one or skip</span>
            )}

            {t.channel === "email" && (
              t.email
                ? <a href={`mailto:${t.email}`} className="inline-flex items-center gap-1 text-[var(--ember)] hover:underline"><Mail size={11} /> {t.email}</a>
                : <span className="inline-flex items-center gap-1 text-[#EF4444]"><AlertTriangle size={11} /> no email</span>
            )}

            {t.website && <a href={href(t.website)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[var(--dim)] hover:text-[var(--text)]">Site <ExternalLink size={9} /></a>}
            {t.channel !== "instagram_dm" && t.channel !== "instagram_engage" && t.instagram_handle && (
              <a href={`https://instagram.com/${t.instagram_handle.replace(/^@/, "")}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[var(--dim)] hover:text-[var(--text)]"><Camera size={10} /> @{t.instagram_handle.replace(/^@/, "")}</a>
            )}

            {copy?.body && (
              <button onClick={() => void copyMessage()}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--line)] px-2.5 py-1 text-[11px] text-[var(--muted)] hover:border-[var(--ember)] hover:text-[var(--text)] cursor-pointer">
                {copied ? <><Check size={11} className="text-[#34D399]" /> Copied</> : <><Copy size={11} /> Copy message</>}
              </button>
            )}
          </div>

          {copy?.subject && <div className="mt-2 text-[10px] text-[var(--faint)]">Subject: <span className="text-[#aaa]">{copy.subject}</span></div>}

          {/* The FIRST LinkedIn DM is a banner with a note attached, not a message. Two gates,
              both load-bearing:
                • workable — a blocked DM (connect not accepted yet) must not fire a lookup;
                • a banner step — the follow-ups are text only, and mounting a panel for them
                  put 154 concurrent lookups behind the browser's six-per-host limit and hung
                  the page on "Loading the queue…". See bannerKeys() in lib/sequence-plan.ts. */}
          {t.channel === "linkedin_dm" && !blocked && isBannerStep(t.template_key) && (
            <BannerPanel touch={t} />
          )}

          {/* A task IS a touch you tick — that's what lets the high-value prep checklist need no
              new table and no new UI primitive. So it renders as a checkbox, not as outcomes. */}
          {t.channel === "task" ? (
            <div className="mt-3">
              <button onClick={() => void record("done")} disabled={!!busy}
                className="group inline-flex items-center gap-2 rounded-md border border-[var(--line)] px-2.5 py-1.5 text-[11px] text-[var(--muted)] hover:border-[#34D399] hover:text-[var(--text)] disabled:opacity-40 cursor-pointer">
                {busy === "done"
                  ? <Loader2 size={13} className="animate-spin" />
                  : <>
                      <Square size={13} className="text-[var(--faint)] group-hover:hidden" />
                      <CheckSquare size={13} className="hidden text-[#34D399] group-hover:block" />
                    </>}
                <span className="text-left">
                  <span className="block font-medium text-[var(--text)]">{t.label}</span>
                  {t.hint && <span className="block text-[10px] text-[var(--dim)]">{t.hint}</span>}
                </span>
              </button>
            </div>
          ) : (
            /* Phone gets real outcomes; a call that reached a gatekeeper is not the same event as
               one that reached the marketing lead. LinkedIn/IG get their own, because "accepted"
               vs "pending" is what the dependent DM step actually keys off. */
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              {t.channel === "phone"
                ? PHONE_OUTCOMES.map((o) => (
                    <button key={o.key} onClick={() => void record("done", o.key)} disabled={!!busy}
                      className="inline-flex items-center gap-1 rounded border border-[var(--line)] px-2 py-1 text-[10px] text-[var(--dim)] hover:border-[#34D399] hover:text-[#34D399] disabled:opacity-40 cursor-pointer">
                      {busy === o.key ? <Loader2 size={9} className="animate-spin" /> : null} {o.label}
                    </button>
                  ))
                : outcomes
                  ? outcomes.map((o) => (
                      <button key={o.key} onClick={() => void record(o.status, o.key)} disabled={!!busy}
                        className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[10px] disabled:opacity-40 cursor-pointer ${o.accent
                          ? TONE.done.chip + " hover:brightness-125"
                          : "border border-[var(--line)] text-[var(--dim)] hover:border-[var(--line)] hover:text-[var(--text)]"}`}>
                        {busy === o.key ? <Loader2 size={9} className="animate-spin" /> : null} {o.label}
                      </button>
                    ))
                  : (
                      <button onClick={() => void record("done")} disabled={!!busy}
                        className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[10px] disabled:opacity-40 cursor-pointer ${TONE.done.chip} hover:brightness-125`}>
                        {busy === "done" ? <Loader2 size={9} className="animate-spin" /> : <Check size={10} />} Done
                      </button>
                    )}
              <button onClick={() => void record("skipped")} disabled={!!busy}
                className="inline-flex items-center gap-1 rounded border border-[var(--line)] px-2 py-1 text-[10px] text-[var(--faint)] hover:text-[var(--text)] disabled:opacity-40 cursor-pointer">
                {busy === "skipped" ? <Loader2 size={9} className="animate-spin" /> : <SkipForward size={10} />} Skip
              </button>
              <button onClick={() => setOpenNote(!openNote)} className="ml-1 text-[10px] text-[var(--faint)] hover:text-[var(--text)] cursor-pointer">
                {openNote ? "hide note" : "+ note"}
              </button>
            </div>
          )}

          {openNote && (
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What happened? (saved with the outcome)"
              className="mt-2 block w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-[11px] text-[var(--text)] placeholder-[var(--faint)] focus:border-[#F59E0B] focus:outline-none" />
          )}
        </div>
      </div>
    </div>
  );
}

// ── the queue ────────────────────────────────────────────────────────────────

// There used to be a GROUP_META record and a QueueSection component here — one collapsible block
// per channel, rendered five-up on /outreach. Both are gone (2026-08-23). Adam works from ONE
// combined "do now" list; the channel is a property of the card, not a reason to split the work
// in four, and four headers with counts on them made a thin day look like four stalled queues.
// The flat list and its ordering now live in app/(dash)/outreach/page.tsx (sortForDoNow).
//
// Prep is the one thing that survived the flattening, because it was never a channel section:
// it is one piece of work on one PERSON, strictly ordered.
const PREP_META = {
  title: "Prep",
  icon: ListChecks,
  blurb: "tick these and the personalised first email unlocks",
};

/**
 * The Prep group, rendered as one CHECKLIST PER PERSON rather than three loose cards.
 *
 * The generic queue card is right for a send: one touch, one gesture, gone. Prep is not that —
 * the three tasks are one piece of work on one person, strictly ordered, and the thing you need
 * to see is how close that person is to being SENDABLE. Three unrelated-looking cards, two of
 * them greyed out with "Waiting on step 1", conveyed the opposite: that the system was stuck.
 *
 * The denominator comes from the plan (PREP_TOTAL). The numerator is inferred: a prep touch that
 * is done or skipped leaves the due queue, so what remains here IS what is left. That inference
 * only holds while all three prep steps are day-0 (they are — see HIGH_VALUE_PLAN), so if a prep
 * step ever gains a day_offset this needs the contact's real touch rows instead.
 */
export function PrepQueueSection({ touches, onComplete, onError, defaultOpen = true }: {
  touches: DueTouch[];
  onComplete?: (id: string, body: CompleteBody) => void | Promise<void>;
  onError?: (message: string) => void;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [busyId, setBusyId] = useState<string | null>(null);

  const people = useMemo(() => {
    const by = new Map<string, DueTouch[]>();
    for (const t of touches) {
      const list = by.get(t.contact_id) ?? [];
      list.push(t);
      by.set(t.contact_id, list);
    }
    return [...by.entries()].map(([contactId, list]) => {
      const sorted = [...list].sort((a, b) => a.seq - b.seq);
      const remaining = sorted.length;
      const done = Math.max(0, PREP_TOTAL - remaining);
      return { contactId, head: sorted[0], rows: sorted, done };
    // Furthest along first: finishing someone is worth more than starting someone.
    }).sort((a, b) => b.done - a.done);
  }, [touches]);

  // The POST is the parent's, not this component's. DueTouchCard owns its own write because it
  // is the only thing on screen that knows the outcome buttons; a prep tick has exactly one
  // meaning, so it goes through the page's single completion path and cannot double-write.
  const tick = useCallback(async (id: string) => {
    setBusyId(id);
    try {
      await onComplete?.(id, { status: "done" });
    } catch (e) {
      onError?.(e instanceof Error ? e.message : "Couldn't tick that off — try again.");
    } finally {
      setBusyId(null);
    }
  }, [onComplete, onError]);

  const meta = PREP_META;
  const Icon = meta.icon;

  return (
    <div className={`rounded-[14px] ${SURFACE.card}`}>
      <button onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 px-4 py-3 text-left cursor-pointer">
        {open ? <ChevronDown size={14} className="text-[var(--faint)]" /> : <ChevronRight size={14} className="text-[var(--faint)]" />}
        <Icon size={13} className={TONE.lane.text} />
        <span className="text-sm font-medium text-[var(--text)]">{meta.title}</span>
        <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] tabular-nums ${TONE.lane.chip}`}>
          <Star size={9} className="fill-current" /> {people.length} {people.length === 1 ? "person" : "people"}
        </span>
        <span className="ml-auto hidden text-[10px] text-[var(--faint)] sm:block">{meta.blurb}</span>
      </button>
      {open && (
        <div className="space-y-2 border-t border-[var(--panel-2)] p-3">
          {people.length === 0
            ? <p className="px-1 py-4 text-center text-[11px] text-[var(--faint)]">No prep outstanding — every high-value contact is ready to send.</p>
            : people.map((p) => (
                <div key={p.contactId} className={`rounded-[14px] border-l-2 border-l-[#A78BFA] ${SURFACE.inset} p-3`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/outreach/${p.contactId}`} className="text-sm font-medium text-[var(--text)] hover:underline">
                      {nameOf(p.head)}
                    </Link>
                    {p.head.company && p.head.full_name && (
                      <span className="truncate text-[11px] text-[var(--dim)]">{p.head.company}</span>
                    )}
                    <LaneBadge tier="high_value" />
                    <GradeBadge grade={p.head.score_tier} />
                    {/* Everything needed to actually DO the research, on the card. */}
                    <span className="ml-auto flex flex-wrap items-center gap-3 text-[10px]">
                      {p.head.website && <a href={href(p.head.website)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[var(--dim)] hover:text-[var(--text)]">Site <ExternalLink size={9} /></a>}
                      {p.head.linkedin_url && <a href={p.head.linkedin_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[var(--ember)] hover:underline"><Briefcase size={9} /> LinkedIn</a>}
                      {p.head.instagram_handle && <a href={`https://instagram.com/${p.head.instagram_handle.replace(/^@/, "")}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[var(--ember)] hover:underline"><Camera size={9} /> @{p.head.instagram_handle.replace(/^@/, "")}</a>}
                      {p.head.email && <a href={`mailto:${p.head.email}`} className="inline-flex items-center gap-1 text-[var(--dim)] hover:text-[var(--text)]"><Mail size={9} /> {p.head.email}</a>}
                    </span>
                  </div>
                  <PrepChecklist
                    className="mt-2"
                    done={p.done}
                    rows={p.rows.map((r) => ({
                      id: r.id, label: r.label, hint: r.hint,
                      status: r.status, blocked: r.blocked_reason,
                    }))}
                    onTick={(id) => void tick(id)}
                    busyId={busyId}
                  />
                </div>
              ))}
        </div>
      )}
    </div>
  );
}

// ── contact table ────────────────────────────────────────────────────────────

type SortKey = "score" | "name" | "status" | "progress";
type LaneFilter = "all" | ContactTier;

export function FilterChip({ label, active, onClick, count }: {
  label: string; active: boolean; onClick: () => void; count?: number;
}) {
  return (
    <button onClick={onClick}
      className={`rounded-md border px-2.5 py-1 text-[11px] transition-colors cursor-pointer ${active ? "border-[var(--ember)] bg-[var(--blue)]/10 text-[var(--ember)]" : "border-[var(--line)] text-[var(--dim)] hover:border-[var(--line)] hover:text-[var(--text)]"}`}>
      {label}{count !== undefined ? <span className="ml-1 tabular-nums opacity-60">{count}</span> : null}
    </button>
  );
}

export function RowAct({ label, icon: Icon, busy, onClick, accent }: {
  label: string; icon?: typeof Mail; busy?: boolean; onClick: () => void; accent?: boolean;
}) {
  return (
    <button onClick={onClick} disabled={busy}
      className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[10px] disabled:opacity-40 cursor-pointer ${accent ? TONE.done.chip + " hover:brightness-125" : "border border-[var(--line)] text-[var(--dim)] hover:border-[var(--line)] hover:text-[var(--text)]"}`}>
      {busy ? <Loader2 size={10} className="animate-spin" /> : Icon ? <Icon size={10} /> : null} {label}
    </button>
  );
}

/**
 * Everyone in the pipeline, one row each, expandable to the full rail.
 *
 * Two independent filters, and they are NOT the same axis: the lane chips (Standard / High value)
 * filter `contact.tier`, which picks the plan; the A/B/C chips filter `score_tier`, which is the
 * fit grade. Mixing them up is the single easiest mistake to make in this table.
 */
export function ContactTable({
  contacts, touches, loading, onCompleteTouch, onToggleStar, emptyHint,
  controls = true, selected, onToggleSelect, onToggleAll, rowActions, footer,
}: {
  contacts: Contact[];
  touches: Record<string, Touch[]>;
  loading?: boolean;
  onCompleteTouch?: (id: string, body: CompleteBody) => void;
  onToggleStar?: (id: string, next: boolean) => void;
  emptyHint?: React.ReactNode;
  /**
   * false = the caller owns the filters.
   *
   * The built-in chips filter the array they are handed, which is right when that array IS the
   * pipeline (/outreach/people fetches everyone). On a SERVER-PAGED list it lies: "Fit A · 12"
   * next to a 50-row window means twelve on this page, not twelve in the database, and the search
   * box would only ever find what already happens to be loaded. Pages that filter server-side pass
   * controls={false} and render their own bar.
   */
  controls?: boolean;
  /** Bulk selection. Ids only — the parent owns the set so it survives a re-page. */
  selected?: Set<string>;
  onToggleSelect?: (id: string) => void;
  /** Select/clear every row currently rendered. */
  onToggleAll?: () => void;
  /** Per-row buttons (disqualify, promote, find LinkedIn…). Rendered in a trailing column. */
  rowActions?: (c: Contact) => React.ReactNode;
  /** Paging controls, rendered under the table. */
  footer?: React.ReactNode;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [sort, setSort] = useState<SortKey>("score");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [lane, setLane] = useState<LaneFilter>("all");
  const [grade, setGrade] = useState<string | null>(null);
  const [showDead, setShowDead] = useState(false);
  const [q, setQ] = useState("");

  const isDead = useCallback(
    (c: Contact) => (CLOSED_CONTACT_STATUSES as string[]).includes(c.status),
    []
  );

  const needle = q.trim().toLowerCase();
  const gradeCounts = contacts.reduce<Record<string, number>>((a, c) => {
    if (!isDead(c) && c.score_tier) a[c.score_tier] = (a[c.score_tier] ?? 0) + 1;
    return a;
  }, {});
  const laneCounts = contacts.reduce<Record<string, number>>((a, c) => {
    if (!isDead(c)) a[c.tier] = (a[c.tier] ?? 0) + 1;
    return a;
  }, {});

  const progress = useCallback((c: Contact) => {
    const list = touches[c.id] ?? [];
    const total = list.length || planFor(c.tier).length;
    return { done: list.filter((t) => t.status === "done").length, total };
  }, [touches]);

  // controls=false — the rows arrived already filtered and already ordered by the server, so
  // re-filtering them here would silently drop rows the caller deliberately asked for, and
  // re-sorting a 50-row window would reorder the page rather than the list.
  const visible = !controls ? contacts : contacts
    .filter((c) => (showDead ? true : !isDead(c)))
    .filter((c) => (lane === "all" ? true : c.tier === lane))
    .filter((c) => (grade ? c.score_tier === grade : true))
    .filter((c) => !needle || [c.full_name, c.company, c.email, c.website, c.instagram_handle, c.linkedin_username]
      .some((f) => f?.toLowerCase().includes(needle)))
    .sort((a, b) => {
      let cmp = 0;
      if (sort === "score") cmp = (b.score ?? -1) - (a.score ?? -1);
      else if (sort === "name") cmp = nameOf(a).localeCompare(nameOf(b), "sv");
      else if (sort === "status") cmp = a.status.localeCompare(b.status);
      else cmp = progress(b).done - progress(a).done;
      return dir === "desc" ? cmp : -cmp;
    });

  function onSort(k: SortKey) {
    if (k === sort) { setDir(dir === "desc" ? "asc" : "desc"); return; }
    setSort(k); setDir(k === "name" ? "asc" : "desc");
  }

  if (loading) return <div className="mt-8 text-center text-sm text-[var(--faint)] pulse-soft">Loading contacts…</div>;
  if (!contacts.length) {
    return (
      <div className="mt-6 rounded-[14px] border border-dashed border-[var(--line)] p-10 text-center">
        <p className="text-sm text-[var(--dim)]">No contacts yet.</p>
        {emptyHint ?? <p className="mt-1 text-xs text-[var(--faint)]">Add one by hand, or run a source job.</p>}
      </div>
    );
  }

  const head = (label: string, k: SortKey, cls = "") => (
    <th className={`px-3 py-2 font-medium ${cls}`}>
      <button onClick={() => onSort(k)} className={`inline-flex items-center gap-1 cursor-pointer hover:text-[var(--text)] ${sort === k ? "text-[var(--text)]" : ""}`}>
        {label}<ArrowUpDown size={10} className={sort === k ? (dir === "asc" ? "rotate-180" : "") : "opacity-25"} />
      </button>
    </th>
  );

  const allSelected = !!selected && visible.length > 0 && visible.every((c) => selected.has(c.id));

  return (
    <>
      {controls && <div className="mt-4 flex flex-wrap items-center gap-2">
        {/* LANE — which plan they're on. */}
        <FilterChip label="All" active={lane === "all"} onClick={() => setLane("all")} />
        <FilterChip label={LANE_LABEL.standard} count={laneCounts.standard} active={lane === "standard"} onClick={() => setLane("standard")} />
        <FilterChip label={LANE_LABEL.high_value} count={laneCounts.high_value} active={lane === "high_value"} onClick={() => setLane("high_value")} />
        <span className="mx-1 h-4 w-px bg-[var(--line)]" />
        {/* FIT GRADE — a different axis entirely. */}
        {(["A", "B", "C"] as const).filter((t) => gradeCounts[t]).map((t) => (
          <FilterChip key={t} label={`Fit ${t}`} count={gradeCounts[t]} active={grade === t} onClick={() => setGrade(grade === t ? null : t)} />
        ))}
        <span className="mx-1 h-4 w-px bg-[var(--line)]" />
        <FilterChip label="Show closed" active={showDead} onClick={() => setShowDead(!showDead)} />
        <div className="ml-auto flex items-center gap-1.5 rounded-md border border-[var(--line)] px-2 py-1">
          <Search size={11} className="text-[var(--faint)]" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, company, handle…"
            className="w-56 bg-transparent text-[11px] text-[var(--text)] placeholder-[var(--faint)] outline-none" />
        </div>
      </div>}
      {controls && <div className="mt-1 text-[11px] text-[var(--faint)]">
        Showing <span className="tabular-nums text-[var(--dim)]">{visible.length}</span> of <span className="tabular-nums text-[var(--dim)]">{contacts.length}</span>
      </div>}

      <div className="mt-2 overflow-hidden rounded-[14px] border border-[var(--line)]">
        <table className="w-full text-left text-xs">
          <thead className="bg-[var(--panel-2)] text-[var(--faint)]">
            <tr>
              {selected && (
                <th className="px-3 py-2">
                  <button onClick={onToggleAll} className="text-[var(--faint)] hover:text-[var(--text)] cursor-pointer" title="Select everything on this page">
                    {allSelected ? <CheckSquare size={13} className="text-[var(--ember)]" /> : <Square size={13} />}
                  </button>
                </th>
              )}
              <th className="px-3 py-2"> </th>
              {head("Contact", "name")}
              {head("Fit", "score")}
              <th className="px-3 py-2 font-medium">Lane</th>
              {head("Status", "status")}
              {head("Sequence", "progress")}
              {rowActions && <th className="px-3 py-2 font-medium text-right">Actions</th>}
            </tr>
          </thead>
          <tbody>
            {visible.map((c) => (
              <ContactRow
                key={c.id}
                c={c}
                touches={touches[c.id] ?? []}
                open={expanded === c.id}
                onToggle={() => setExpanded(expanded === c.id ? null : c.id)}
                onCompleteTouch={onCompleteTouch}
                onToggleStar={onToggleStar}
                checked={selected ? selected.has(c.id) : undefined}
                onCheck={selected && onToggleSelect ? () => onToggleSelect(c.id) : undefined}
                actions={rowActions?.(c)}
              />
            ))}
          </tbody>
        </table>
        {!visible.length && <div className="border-t border-[var(--panel-2)] p-6 text-center text-[11px] text-[var(--faint)]">No contacts match these filters.</div>}
      </div>
      {footer}
    </>
  );
}

function ContactRow({ c, touches, open, onToggle, onCompleteTouch, onToggleStar, checked, onCheck, actions }: {
  c: Contact;
  touches: Touch[];
  open: boolean;
  onToggle: () => void;
  onCompleteTouch?: (id: string, body: CompleteBody) => void;
  onToggleStar?: (id: string, next: boolean) => void;
  /** undefined = this table has no selection column at all. */
  checked?: boolean;
  onCheck?: () => void;
  actions?: React.ReactNode;
}) {
  const rail = useMemo(() => buildRail(touches, c.tier), [touches, c.tier]);
  const done = rail.filter((r) => r.status === "done").length;
  // The expanded panel spans everything to the right of the chevron, and the column count moves
  // with the optional columns. Hard-coding it left a ragged gap the moment either one appeared.
  const bodyCols = 5 + (actions ? 1 : 0);

  return (
    <>
      <tr className={`border-t border-[var(--panel-2)] hover:bg-[#101010] ${checked ? "bg-[var(--blue)]/5" : ""}`}>
        {checked !== undefined && (
          <td className="px-3 py-2 align-top">
            <button onClick={onCheck} className="cursor-pointer text-[var(--faint)] hover:text-[var(--text)]">
              {checked ? <CheckSquare size={13} className="text-[var(--ember)]" /> : <Square size={13} />}
            </button>
          </td>
        )}
        <td className="px-3 py-2 align-top">
          <button onClick={onToggle} className="text-[var(--faint)] hover:text-[var(--text)] cursor-pointer">
            {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
        </td>
        <td className="px-3 py-2 align-top">
          <div className="flex items-center gap-1.5">
            <button onClick={() => onToggleStar?.(c.id, !c.is_important)} className="cursor-pointer">
              <Star size={11} className={c.is_important ? "fill-[#F59E0B] text-[#F59E0B]" : "text-[var(--faint)] hover:text-[var(--dim)]"} />
            </button>
            <span className="text-[var(--text)]">{nameOf(c)}</span>
          </div>
          <div className="text-[10px] text-[var(--faint)]">
            {c.company ?? c.title ?? "—"}{c.location ? ` · ${c.location.split(",")[0]}` : ""}
          </div>
        </td>
        <td className="px-3 py-2 align-top">
          <GradeBadge grade={c.score_tier} score={c.score} />
        </td>
        <td className="px-3 py-2 align-top">
          {/* Lane, always shown here — this is the column whose whole job is the lane, so the
              boring value has to be legible too. Violet only ever appears on high value. */}
          <LaneBadge tier={c.tier} always />
          {c.tier === "high_value" && <PrepPips touches={touches} />}
        </td>
        <td className="px-3 py-2 align-top">
          <span className={`rounded px-1.5 py-0.5 text-[10px] ${statusStyle(c.status)}`}>{c.status}</span>
          {/* Parked is grey, not amber: a hold is a waiting room, and nothing you do today
              empties it. Amber here made every snoozed contact look like an overdue task. */}
          {c.hold && (
            <span className="ml-1 inline-flex items-center gap-1 rounded bg-[var(--panel-2)] px-1.5 py-0.5 text-[10px] text-[var(--dim)]"
              title={c.hold_note ?? undefined}><Clock size={9} /> {c.hold}</span>
          )}
        </td>
        <td className="px-3 py-2 align-top">
          {/* Compact rail — one dot per step, so scanning the table shows how far everyone got.
              A blocked step is a hollow ring, not a missing dot: the counts must reconcile. */}
          <div className="flex items-center gap-1">
            {rail.map((r) => {
              // Shape carries the state as well as colour: a blocked step is a HOLLOW ring, a
              // skipped one is a hollow dim ring, everything else is filled. The counts must
              // reconcile — a missing dot would silently shorten the sequence.
              const tone = touchTone({ status: r.status, eligible: r.eligible, blocked: !!r.blocked, auto: r.auto });
              const hollow = (!!r.blocked && r.status !== "done") || r.status === "skipped";
              return (
                <span key={r.key}
                  title={`${CHANNEL_LABEL[r.channel]} — ${r.label} · ${r.status === "done" ? "done" : r.blocked ?? (r.eligible ? (r.auto ? "queued, sends itself" : "ready for you") : "not started")}`}
                  className={`h-1.5 w-1.5 rounded-full ${hollow ? "border border-[var(--line)]" : TONE[tone].dot}`} />
              );
            })}
            <span className="ml-1 text-[10px] tabular-nums text-[var(--faint)]">{done}/{rail.length}</span>
          </div>
        </td>
        {actions && (
          <td className="px-3 py-2 align-top">
            <div className="flex flex-wrap items-center justify-end gap-1">{actions}</div>
          </td>
        )}
      </tr>

      {open && (
        <tr className="border-t border-[var(--panel-2)] bg-[#0C0C0C]">
          {checked !== undefined && <td />}
          <td />
          <td colSpan={bodyCols} className="space-y-4 px-3 py-4">
            {/* Where they can actually be reached — the whole point of one contact row. */}
            <div className="rounded-lg border border-[var(--line)] bg-[var(--panel-2)] p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--text)]">Channels</span>
                <div className="flex flex-wrap items-center gap-3 text-[10px]">
                  {c.email && <a href={`mailto:${c.email}`} className="inline-flex items-center gap-1 text-[var(--ember)] hover:underline"><Mail size={9} /> {c.email}</a>}
                  {c.linkedin_url && <a href={c.linkedin_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[var(--ember)] hover:underline"><Briefcase size={9} /> LinkedIn <ExternalLink size={9} /></a>}
                  {c.instagram_handle && <a href={`https://instagram.com/${c.instagram_handle.replace(/^@/, "")}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[var(--ember)] hover:underline"><Camera size={9} /> @{c.instagram_handle.replace(/^@/, "")}</a>}
                  {c.phone && <a href={`tel:${c.phone.replace(/\s/g, "")}`} className="inline-flex items-center gap-1 text-[var(--ember)] hover:underline"><Phone size={9} /> {c.phone}</a>}
                  {c.website && <a href={href(c.website)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[var(--dim)] hover:text-[var(--text)]">Site <ExternalLink size={9} /></a>}
                </div>
              </div>
              {c.score_reason && <p className="border-t border-[var(--panel-2)] pt-2 text-[11px] text-[var(--dim)]"><span className="text-[var(--faint)]">Fit:</span> {c.score_reason}</p>}
              {c.notes && <p className="mt-1 text-[11px] text-[var(--dim)]"><span className="text-[var(--faint)]">Note:</span> {c.notes}</p>}
            </div>

            {/* The sequence — the reason this section exists at all. */}
            <div className="rounded-lg border border-[var(--line)] bg-[var(--panel-2)] p-3">
              <div className="mb-3 flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--text)]">
                  {LANE_LABEL[c.tier]} sequence
                </span>
                <span className="text-[10px] text-[var(--faint)]">{stepLabel(done, rail.length)}</span>
              </div>
              <TouchTimeline
                touches={touches}
                tier={c.tier}
                onAct={onCompleteTouch ? (t) => onCompleteTouch(t.id, { status: "done" }) : undefined}
              />
              {touches.some((t) => t.note) && (
                <div className="mt-3 space-y-1 border-t border-[var(--panel-2)] pt-2">
                  {touches.filter((t) => t.note).map((t) => (
                    <div key={t.id} className="text-[10px] text-[var(--dim)]">
                      <span className="text-[var(--faint)]">{CHANNEL_LABEL[t.channel]} d{t.day_offset}:</span> {t.note}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

// ── add contact ──────────────────────────────────────────────────────────────

/** How the contact enters the pipeline. Same three entry points as addManualContact(). */
type Entry = "new" | "messaged" | "inbound";

/** POST /api/outreach/contacts body. */
export interface AddContactInput {
  full_name: string;
  company: string | null;
  email: string | null;
  linkedin_url: string | null;
  instagram_handle: string | null;
  phone: string | null;
  language: "sv" | "en";
  tier: ContactTier;
  notes: string | null;
  entry: Entry;
  /** Only set when entry === "messaged" — the day the first message actually went out. */
  first_message_at: string | null;
}

/**
 * Manual add. Three entry points, carried over from addManualContact() because they're still the
 * right three: not contacted yet (anchor the plan from now), already messaged (anchor from THEN,
 * so the cadence doesn't restart and double-touch them), inbound (they came to you — no sequence,
 * this is a conversation, not a campaign).
 */
export function AddContactModal({ onSave, onClose }: {
  onSave?: (contact: Contact) => void;
  onClose?: () => void;
}) {
  const [form, setForm] = useState<{
    full_name: string; company: string; email: string; linkedin_url: string;
    instagram_handle: string; phone: string; language: "sv" | "en"; tier: ContactTier;
    notes: string; entry: Entry; first_message_at: string;
  }>({
    full_name: "", company: "", email: "", linkedin_url: "", instagram_handle: "", phone: "",
    language: "sv", tier: "standard", notes: "", entry: "new",
    first_message_at: new Date().toISOString().slice(0, 10),
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const trim = (v: string) => (v.trim() ? v.trim() : null);

  async function save() {
    if (!form.full_name.trim()) { setErr("Name is required"); return; }
    setBusy(true); setErr(null);
    const body: AddContactInput = {
      full_name: form.full_name.trim(),
      company: trim(form.company),
      email: trim(form.email),
      linkedin_url: trim(form.linkedin_url),
      instagram_handle: trim(form.instagram_handle.replace(/^@/, "")),
      phone: trim(form.phone),
      language: form.language,
      tier: form.tier,
      notes: trim(form.notes),
      entry: form.entry,
      first_message_at: form.entry === "messaged" ? form.first_message_at : null,
    };
    try {
      const r = await fetch("/api/outreach/contacts", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((d as { error?: string }).error ?? `Save failed (${r.status})`);
      onSave?.((d as { contact: Contact }).contact);
      onClose?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6" onClick={() => onClose?.()}>
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-6 fade-in" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-[var(--text)]">Add contact</h2>
          {onClose && (
            <button onClick={onClose} className="text-[var(--faint)] hover:text-[var(--text)] cursor-pointer"><X size={15} /></button>
          )}
        </div>

        <div className="mt-4 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Name *" value={form.full_name} onChange={(v) => set({ full_name: v })} />
            <Field label="Company" value={form.company} onChange={(v) => set({ company: v })} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Email" value={form.email} onChange={(v) => set({ email: v })} placeholder="name@company.com" />
            <Field label="Phone" value={form.phone} onChange={(v) => set({ phone: v })} placeholder="+46…" />
          </div>
          <Field label="LinkedIn URL" value={form.linkedin_url} onChange={(v) => set({ linkedin_url: v })} placeholder="https://linkedin.com/in/…" />
          {/* Resolution is by URL, never by name search — name search resolved the wrong company
              often enough that it's now a hard rule. Leaving this blank is fine. */}
          <p className="-mt-1.5 text-[10px] text-[var(--faint)]">Leave blank and LinkedIn will be resolved automatically on save.</p>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Instagram handle" value={form.instagram_handle} onChange={(v) => set({ instagram_handle: v })} placeholder="handle" />
            <div>
              <label className="text-[10px] uppercase tracking-wide text-[var(--dim)]">Language</label>
              <select value={form.language} onChange={(e) => set({ language: e.target.value as "sv" | "en" })}
                className="mt-1 w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-2 py-1.5 text-sm text-[var(--text)] outline-none focus:border-[var(--ember)]">
                <option value="sv">Swedish</option>
                <option value="en">English</option>
              </select>
            </div>
          </div>

          {/* LANE — a first-class choice, not a dropdown option.
              The whole shape of what happens to this person is decided here: standard means the
              machine takes over tonight, high value means Adam does three things by hand first
              and nothing sends until he has. Buried in a <select> it was invisible, and every
              hand-added prospect silently landed in the volume cadence. */}
          <div>
            <label className="text-[10px] uppercase tracking-wide text-[var(--dim)]">Which lane?</label>
            <div className="mt-1 grid gap-2 sm:grid-cols-2">
              {([
                {
                  key: "standard" as ContactTier,
                  title: "Standard",
                  line: "The volume cadence. Email goes out by itself, LinkedIn and Instagram come to your queue.",
                  tone: TONE.neutral,
                },
                {
                  key: "high_value" as ContactTier,
                  title: "High value",
                  line: `${PREP_TOTAL} prep tasks land first — research, build the asset, find every channel. Nothing sends until all ${PREP_TOTAL} are ticked.`,
                  tone: TONE.lane,
                },
              ]).map((o) => {
                const active = form.tier === o.key;
                return (
                  <button key={o.key} type="button" onClick={() => set({ tier: o.key })}
                    className={`rounded-lg border p-2.5 text-left transition-colors cursor-pointer ${active
                      ? (o.key === "high_value" ? `${TONE.lane.border} bg-[#A78BFA]/[0.08]` : "border-[var(--line)] bg-[#1A1A1A]")
                      : "border-[var(--line)] bg-[var(--panel-2)] hover:border-[var(--line)]"}`}>
                    <div className="flex items-center gap-1.5">
                      {/* A radio dot, so the choice is legible without relying on the tint. */}
                      <span className={`flex h-3 w-3 items-center justify-center rounded-full border ${active
                        ? (o.key === "high_value" ? "border-[#A78BFA]" : "border-white") : "border-[var(--faint)]"}`}>
                        {active && <span className={`h-1.5 w-1.5 rounded-full ${o.key === "high_value" ? TONE.lane.dot : "bg-white"}`} />}
                      </span>
                      <span className={`text-xs font-medium ${active && o.key === "high_value" ? TONE.lane.text : "text-[var(--text)]"}`}>
                        {o.title}
                      </span>
                      {o.key === "high_value" && <Star size={9} className={`${TONE.lane.text} fill-current`} />}
                    </div>
                    <p className="mt-1 text-[10px] leading-snug text-[var(--dim)]">{o.line}</p>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="text-[10px] uppercase tracking-wide text-[var(--dim)]">How does this start?</label>
            <select value={form.entry} onChange={(e) => set({ entry: e.target.value as Entry })}
              className="mt-1 w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-2 py-1.5 text-sm text-[var(--text)] outline-none focus:border-[var(--ember)]">
              <option value="new">Not contacted yet → start the sequence</option>
              <option value="messaged">I&apos;ve already messaged them → pick the cadence up mid-way</option>
              <option value="inbound">They messaged me first → no sequence, straight to triage</option>
            </select>
          </div>
          {form.entry === "messaged" && (
            <div>
              <label className="text-[10px] uppercase tracking-wide text-[var(--dim)]">First message sent on</label>
              <input type="date" value={form.first_message_at} onChange={(e) => set({ first_message_at: e.target.value })}
                className="mt-1 rounded-md border border-[var(--line)] bg-[var(--bg)] px-2 py-1.5 text-sm text-[var(--text)] outline-none focus:border-[var(--ember)]" />
              <p className="mt-1 text-[10px] text-[var(--faint)]">The sequence anchors here, not today — otherwise the cadence restarts and touches them twice.</p>
            </div>
          )}

          <div>
            <label className="text-[10px] uppercase tracking-wide text-[var(--dim)]">Note</label>
            <textarea value={form.notes} onChange={(e) => set({ notes: e.target.value })} rows={2}
              placeholder="Why them? What did you spot?"
              className="mt-1 w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-2 py-1.5 text-sm text-[var(--text)] placeholder-[var(--faint)] outline-none focus:border-[var(--ember)]" />
          </div>

          {err && <p className="text-xs text-[#EF4444]">{err}</p>}
          <div className="flex justify-end gap-2">
            {onClose && (
              <button onClick={onClose} className="rounded-md border border-[var(--line)] px-3 py-2 text-xs text-[var(--muted)] hover:text-[var(--text)] cursor-pointer">Cancel</button>
            )}
            <button onClick={() => void save()} disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--blue)] px-3 py-2 text-xs font-medium text-[var(--ink-on-blue)] disabled:opacity-50 cursor-pointer">
              {busy ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />} Add contact
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Field({ label, value, onChange, placeholder }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string;
}) {
  return (
    <div>
      <label className="text-[10px] uppercase tracking-wide text-[var(--dim)]">{label}</label>
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
        className="mt-1 w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-2 py-1.5 text-sm text-[var(--text)] placeholder-[var(--faint)] outline-none focus:border-[var(--ember)]" />
    </div>
  );
}

// ── small helpers pages will want ────────────────────────────────────────────

// QUEUE_GROUPS and groupTouches() were deleted with QueueSection — they existed only to render
// the per-channel blocks in a fixed order. The queue API still groups its payload (that is a
// server concern), and lib/sequence-plan.ts still exports queueGroup() for it.
