"use client";

// The LinkedIn follow-up board.
//
// MERGED ONTO contacts + touches (2026-08-24). Until now this page read the legacy `leads` table,
// which meant the board Adam works every day and the model every other page reads were two
// separate records of the same 568 people. 145 follow-ups were due here and Today could not see
// one of them. The INTERFACE stayed exactly as it was — a stage board with the next message
// already written on the card beats a flat queue for the job of clearing LinkedIn in twenty
// minutes — and only the source underneath it changed.
//
// Three things this board does that nothing else in the dashboard does, and all three survived:
//   · the reply text on the card, so triage happens without leaving the page
//   · the exact next message pre-built and one click from the clipboard
//   · one-click (and drag) column moves
//
// NO SEND BUTTONS, EVER. Every message here is copied and pasted by hand into LinkedIn. The
// account has been restricted five times; four of those were a headless browser loading profile
// pages. This page's job is to make the manual work fast, not to automate it.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Star, Video, Check, MessageSquareReply, Ban,
  ChevronDown, ChevronRight, Plus, Pencil, CalendarCheck, Clock, Archive, RotateCcw, Copy, Link2,
  Search, ExternalLink,
} from "lucide-react";
import { Button, Card, Empty, SectionTitle, Stat } from "@/components/ui";
import AddConnections from "@/components/AddConnections";
import LinkedInSendList from "@/components/LinkedInSendList";
import Link from "next/link";
import NumberCapture from "@/components/NumberCapture";
import { jget, jpost } from "@/lib/clientapi";
import { TONE, type Tone as TokenTone, gradeStyle } from "@/lib/ui-tokens";
// The link every one of these conversations is trying to reach. It lived only inside the Loom
// follow-up copy, so on the board where replies are actually triaged it appeared nowhere.
import { BOOKING_URL } from "@/lib/booking";

interface BoardCard {
  id: string;
  full_name: string | null;
  company: string | null;
  profile_url: string | null;
  email: string | null;
  language: "sv" | "en" | null;
  is_important: boolean;
  tier: "standard" | "high_value";
  score_tier: "A" | "B" | "C" | null;
  status: string;
  hold: string | null;
  touch_id: string | null;
  template_key: string | null;
  label: string | null;
  due_at: string | null;
  overdue: number;
  last_outbound_at: string | null;
  blocked_reason: string | null;
  copy: string | null;
  lastReply: string | null;
  loom: { step: number; total: number; next_at: string | null; touch_id: string | null; copy: string | null } | null;
  /** Filed Allabolag accounts. Rendered on the connect columns, where it decides the order. */
  affordability: { state: "confirmed" | "rejected" | "unknown"; label: string } | null;
  /** Whether content can reach this business's buyer — the first key the connect list sorts on. */
  fit: { tier: "A" | "B" | "none"; reason: string } | null;
}
type StageKey = "connectToday" | "toConnect" | "toContact" | "waiting" | "fu1" | "waitingFu2" | "fu2" | "responded" | "sendLoom" | "loomSent" | "comeBack";

interface Track {
  at: string;
  numbers: {
    peopleMessaged: number; messagesSent: number; replies: number; looms: number;
    callsBooked: number; important: number;
    baseline: { manual_messages_sent: number; manual_replies: number; manual_looms_sent: number };
    connects: { sentToday: number; allowance: number; remaining: number; pool: number; windowed: number; reason: string };
  };
  stages: Record<StageKey, BoardCard[]>;
  archive: { booked: BoardCard[]; saidNo: BoardCard[]; noReply: BoardCard[]; saved: BoardCard[] };
  archiveCounts: { booked: number; saidNo: number; noReply: number; saved: number };
  funnel: { live: number; messaged: number; replied: number; booked: number; replyRate: number };
  tiers: { A: number; B: number; C: number };
}

function ago(iso: string | null): string {
  if (!iso) return "never";
  const d = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (d <= 0) return "today";
  if (d === 1) return "1d ago";
  return `${d}d ago`;
}

export default function TrackPage() {
  const [t, setT] = useState<Track | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [showFunnel, setShowFunnel] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);

  // ── why the board feels instant ─────────────────────────────────────────────
  // Change the board locally the moment you click, fire the write in the background, reconcile
  // afterwards. The card leaves the column immediately — which is the truth, it IS leaving — and
  // server state catches up quietly. Waiting on a whole-board read before the card moved is what
  // made every click cost tens of seconds.
  //
  // ⚠ AND WHY IT STAYS GONE. A board read is a ~10s query. Any snapshot that was already in
  // flight when you clicked was taken BEFORE the write landed, so `setT(response)` used to paste
  // the card back on top of the click that removed it — it vanished, reappeared out of nowhere,
  // then vanished again when the next read finally came back clean. That is not a slow board, it
  // is a lost edit: the response overwrote local truth with a stale server snapshot.
  //
  // So every local change is remembered here until a snapshot proves the server agrees, and is
  // re-applied on top of every response that lands in the meantime. `stage` is what makes that
  // safe for the actions that MOVE a card rather than remove it — "Sent" empties this column and
  // fills the next one, so the card is hidden only while the server still shows it in the column
  // it left. The moment a snapshot shows it somewhere else (or nowhere), the memory is dropped
  // and the server is believed.
  const pending = useRef(new Map<string, { patch: Partial<BoardCard> | null; stage: StageKey; at: number }>());

  /** Re-apply what has been clicked but not yet confirmed, and forget what the server has caught up on. */
  const reconcile = useCallback((board: Track): Track => {
    const now = Date.now();
    for (const [id, p] of pending.current) {
      // A write that never lands must not hide somebody for ever. The catch handlers below drop
      // the entry on a failure; this is the backstop for the failure they cannot see.
      if (now - p.at > 60_000) { pending.current.delete(id); continue; }
      const card = board.stages[p.stage]?.find((c) => c.id === id);
      // Gone from the column it left — the server has caught up, whatever it did with them.
      if (!card) { pending.current.delete(id); continue; }
      // A patch (not a removal) is confirmed once the snapshot already carries those values.
      if (p.patch && Object.entries(p.patch).every(([k, v]) => card[k as keyof BoardCard] === v)) {
        pending.current.delete(id);
      }
    }
    if (!pending.current.size) return board;
    const stages = Object.fromEntries(
      Object.entries(board.stages).map(([k, v]) => [k, (v as BoardCard[]).flatMap((c) => {
        const p = pending.current.get(c.id);
        if (!p || p.stage !== k) return [c];
        return p.patch === null ? [] : [{ ...c, ...p.patch }];
      })])
    ) as Track["stages"];
    return { ...board, stages };
  }, []);

  // The archive is fetched only when it is opened. Materialising it costs a read of 266 people
  // who need nothing from anyone, and the section is collapsed by default.
  // Two reads can be in flight at once (the mount read and a scheduled one), they take ~10s, and
  // nothing guarantees they come back in order. The older answer is never the better one, so it
  // is dropped rather than allowed to land on top of the newer board.
  const reqSeq = useRef(0);
  const landedSeq = useRef(0);
  const refresh = useCallback(async (withArchive?: boolean) => {
    const seq = ++reqSeq.current;
    const board = await jget<Track>(`/api/track${withArchive ? "?archive=1" : ""}`);
    if (seq < landedSeq.current) return;
    landedSeq.current = seq;
    setT(reconcile(board));
  }, [reconcile]);
  useEffect(() => { refresh().catch((e) => setMsg(e.message)); }, [refresh]);

  const patchLocal = useCallback((id: string, patch: Partial<BoardCard> | null) => {
    setT((prev) => {
      if (!prev) return prev;
      const stage = (Object.keys(prev.stages) as StageKey[]).find((k) => prev.stages[k].some((c) => c.id === id));
      if (stage) pending.current.set(id, { patch, stage, at: Date.now() });
      const apply = (list: BoardCard[]) =>
        patch === null ? list.filter((c) => c.id !== id) : list.map((c) => (c.id === id ? { ...c, ...patch } : c));
      const stages = Object.fromEntries(
        Object.entries(prev.stages).map(([k, v]) => [k, apply(v)])
      ) as Track["stages"];
      return { ...prev, stages };
    });
  }, []);

  /** A write failed — stop pretending it happened, so the next snapshot puts the card back. */
  const forgetLocal = useCallback((id: string) => { pending.current.delete(id); }, []);

  // Coalesce refreshes. Clicking through ten cards fired ten full board reads on top of each
  // other; now the last click wins and one read lands ~1.2s later.
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleRefresh = useCallback(() => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => { refresh(archiveOpen).catch(() => {}); }, 1200);
  }, [refresh, archiveOpen]);
  useEffect(() => () => { if (refreshTimer.current) clearTimeout(refreshTimer.current); }, []);

  if (!t) return <Empty>Loading…{msg ? ` ${msg}` : ""}</Empty>;
  const n = t.numbers;

  return (
    <div className="mx-auto max-w-[1600px] space-y-5 p-6 fade-in">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-[var(--text)]">LinkedIn follow-ups</h1>
          <p className="text-xs text-[var(--faint)]">
            One row per person, from <code className="text-[var(--dim)]">contacts</code> and{" "}
            <code className="text-[var(--dim)]">touches</code> — the same records Today and Send read.
            Every message is copied and pasted by hand.
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => setShowAdd((v) => !v)}><Plus size={14} /> Add contact</Button>
      </div>
      {msg && <p className="text-right text-xs text-[var(--ember)]">{msg}</p>}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="People messaged" value={n.peopleMessaged} accent />
        <Stat label="LinkedIn messages" value={n.messagesSent} />
        <Stat label="Replies" value={n.replies} />
        <Stat label="Looms sent" value={n.looms} />
        <Stat label="Calls booked" value={n.callsBooked} accent />
        <Stat label="Marked important" value={n.important} />
      </div>

      {/* The WhatsApp lane used to render here, above the board. It moved to /outreach/followups
          together with the Loom sequence: this page is the COLD board, rationed by a daily
          LinkedIn budget, and the two warmest lists in the business were only ever seen while
          working something else. What stays behind is the pointer — numbers still arrive HERE,
          in a reply, and the row that captures one says where the person went. */}
      <FollowupsLink />

      <ConnectPace c={n.connects} />

      {showAdd && <AddContact onDone={async () => { setShowAdd(false); await refresh(archiveOpen); }} />}

      <FollowupBoard
        stages={t.stages}
        parked={t.archiveCounts}
        onChange={() => refresh(archiveOpen)}
        onPatch={patchLocal}
        onForget={forgetLocal}
        onSoon={scheduleRefresh}
      />

      {/* UNDER the follow-up pipeline, where Adam asked for it twice. The board is the state of the
          lane; this is the work. Import the people who just accepted, then send to them — in that
          order, in one place, at the bottom where the doing happens. */}
      <AddConnections onDone={() => refresh(archiveOpen)} />

      {/* Fed the board's OWN toContact stage. The column that used to render these is gone — one
          list, one number. Reading a second endpoint is what made it show 9 against the column's 53. */}
      <LinkedInSendList cards={t.stages.toContact} onChange={() => refresh(archiveOpen)} />

      <ArchiveSection
        archive={t.archive}
        counts={t.archiveCounts}
        open={archiveOpen}
        onToggle={async (open) => { setArchiveOpen(open); if (open) await refresh(true); }}
        onChange={() => refresh(true)}
      />

      <Baseline baseline={n.baseline} onSaved={() => refresh(archiveOpen)} />

      <Card className="p-5">
        <button onClick={() => setShowFunnel((v) => !v)} className="flex w-full items-center justify-between text-sm font-semibold text-[var(--text)]">
          <span>Pipeline</span>
          {showFunnel ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        </button>
        {showFunnel && (
          <div className="mt-4 space-y-4">
            <div className="grid grid-cols-3 gap-3">
              <Stat label="Live contacts" value={t.funnel.live} />
              <Stat label="Reply rate" value={`${t.funnel.replyRate}%`} />
              <Stat label="Calls booked" value={t.funnel.booked} />
            </div>
            <div className="space-y-2">
              {([["Live", t.funnel.live], ["Messaged", t.funnel.messaged], ["Replied", t.funnel.replied], ["Booked", t.funnel.booked]] as [string, number][]).map(([label, v]) => {
                const max = Math.max(1, t.funnel.live);
                return (
                  <div key={label} className="flex items-center gap-3">
                    <div className="w-24 text-xs text-[var(--dim)]">{label}</div>
                    <div className="h-6 flex-1 overflow-hidden rounded bg-[var(--panel-2)]">
                      <div className="flex h-full items-center justify-end rounded bg-[var(--blue)]/80 px-2 text-[11px] font-medium text-[var(--ink-on-blue)]" style={{ width: `${Math.max(6, (v / max) * 100)}%` }}>{v}</div>
                    </div>
                  </div>
                );
              })}
            </div>
            {/* Fit grade is a contrast ramp, never the status palette — see lib/ui-tokens.ts. */}
            <div className="flex gap-2 text-xs">
              {(["A", "B", "C"] as const).map((g) => (
                <span key={g} className={`rounded px-2 py-1 ${gradeStyle(g)}`}>{g} · {t.tiers[g]}</span>
              ))}
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}

/**
 * The day's connect pacing, stated as a number he cannot miss.
 *
 * WHY THIS EXISTS AT ALL. LinkedIn restricted this account for the sixth time on 2026-08-27, and
 * every time it has been the SCRAPING detector — the one that counts profile page loads over
 * weeks, not the invite limiter. A connection request is a profile load, so working a 1,100-person
 * queue by hand builds exactly the cumulative count that gets flagged. Until now this board showed
 * the whole queue and no daily number, which is an instruction to keep going.
 */
function ConnectPace({ c }: { c: Track["numbers"]["connects"] }) {
  const done = c.remaining === 0;
  const blocked = c.allowance === 0;
  const tone = blocked ? TONE.failed : done ? TONE.done : TONE.you;
  return (
    <div className={`rounded-lg border px-4 py-3 ${tone.border} bg-[var(--bg)]`}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className={`text-sm font-semibold ${tone.text}`}>
          {blocked ? "No connections today" : done ? "Today's connections are done" : `${c.remaining} connections left today`}
        </span>
        <span className="text-[11px] text-[var(--faint)]">
          {c.sentToday} of {c.allowance} sent · {c.reason}
        </span>
        <span className="ml-auto text-[11px] text-[var(--faint)]">
          {c.pool.toLocaleString()} in the queue behind it
          {c.windowed < c.pool && <span className="text-[var(--faint)]"> · showing the best {c.windowed}</span>}
        </span>
      </div>
      <p className="mt-1 text-[11px] text-[var(--faint)]">
        Every request is a profile load, and profile loads over time are what got the account
        restricted six times. When the Today column is empty, stop — the queue keeps.
      </p>
    </div>
  );
}

type CardKind = "connect" | "queued" | "step" | "responded" | "loom" | "loomsent" | "comeback";

// Column tones come from the colour language in lib/ui-tokens.ts and mean exactly what they mean
// everywhere else: amber = needs you, grey = waiting on them, green = done/running well,
// violet is reserved for the high-value LANE and is never used as a column tone.
const STAGE_COLUMNS: { key: StageKey; title: string; subtitle: string; tone: TokenTone; kind: CardKind; bulk?: boolean }[] = [
  // FIRST, because it is the step that comes first in real life. These people are not connections
  // yet — nothing can be sent to them until they accept, and the request is worked in LinkedIn
  // itself. Behind "Waiting" they read as people already messaged, which they are not.
  // SPLIT IN TWO (2026-08-28, after restriction #6). Every connection request is a profile load,
  // and profile loads over time are what the scraping detector counts. One column holding the
  // whole reservoir reads as "work until it is empty" — which is the burst that gets the account
  // flagged. So the day's allowance is the work, and the reservoir behind it is inventory.
  { key: "connectToday", title: "Connect today",  subtitle: "the day's allowance — stop when it is empty", tone: "you",     kind: "connect" },
  { key: "toConnect",    title: "Connect queue",  subtitle: "NOT today — they keep",                        tone: "waiting", kind: "queued" },
  // "Send banner" USED TO BE HERE. Removed 2026-09-04: it is the same people as the send list
  // below the board, which is where the banner is generated and the message actually goes out.
  // Two views of one queue is how they came to disagree by 44 people. The stage itself still
  // exists in lib/track-board.ts — the list is fed from it.
  { key: "waiting",    title: "Waiting",         subtitle: "sent · follow-up not due yet",      tone: "waiting", kind: "step" },
  { key: "fu1",        title: "Follow-up 1",     subtitle: "due — paste it by hand",            tone: "you",     kind: "step", bulk: true },
  { key: "waitingFu2", title: "Waiting",         subtitle: "FU1 sent · waiting for FU2",        tone: "waiting", kind: "step" },
  { key: "fu2",        title: "Follow-up 2",     subtitle: "due — the last one on LinkedIn",    tone: "you",     kind: "step", bulk: true },
  { key: "responded",  title: "Responded",       subtitle: "read it → yes / no / later",        tone: "auto",    kind: "responded" },
  { key: "sendLoom",   title: "Ask for the number", subtitle: "they said yes — get them onto WhatsApp", tone: "auto", kind: "loom" },
  // "Loom sent" USED TO BE HERE. It moved to /outreach/followups (2026-09-08) for the same
  // reason "Send banner" was removed above: two views of one queue disagree. The stage is still
  // built in lib/track-board.ts — it is what keeps a Loom-sent person from reappearing in the
  // cadence columns — it just no longer renders a second card offering a second next message.
  { key: "comeBack",   title: "Come back later", subtitle: "parked — resurface later",          tone: "waiting", kind: "comeback" },
];

// Which columns accept a dropped card, and the action that lands it there. Only stages that map
// 1:1 onto a real action are drop targets — the cadence columns are computed from touch state and
// a due date, so a drop cannot reliably land there.
const DROP_ACTIONS: Partial<Record<StageKey, string>> = {
  responded: "replied",
  sendLoom: "yes",
  comeBack: "snooze",
};

function FollowupBoard({ stages, parked, onChange, onPatch, onForget, onSoon }: {
  stages: Track["stages"];
  parked: { saidNo: number; booked: number; noReply: number; saved: number };
  onChange: () => Promise<void>;
  onPatch: (id: string, patch: Partial<BoardCard> | null) => void;
  /** Drop a not-yet-confirmed local change — the write failed, so stop hiding the card. */
  onForget: (id: string) => void;
  onSoon: () => void;
}) {
  const [sendMsg, setSendMsg] = useState<string | null>(null);
  const [marking, setMarking] = useState<{ key: StageKey; done: number; total: number } | null>(null);
  const [drag, setDrag] = useState<{ id: string; from: StageKey } | null>(null);

  function dropCard(id: string, to: StageKey) {
    const action = DROP_ACTIONS[to];
    if (!action) return;
    onPatch(id, null);
    jpost("/api/track/log", { id, action })
      .then(() => onSoon())
      .catch(async (e) => {
        // Never swallow it — a card silently snapping back with no feedback reads as a broken board.
        onForget(id);
        setSendMsg(e instanceof Error ? `Couldn't move that card: ${e.message}` : "Couldn't move that card — try again.");
        await onChange();
      });
  }

  const active = STAGE_COLUMNS.reduce((s, c) => s + stages[c.key].length, 0);
  const parkedTotal = parked.saidNo + parked.booked + parked.noReply + parked.saved;

  // MANUAL PIVOT (2026-07-15): follow-ups are sent BY HAND — no account automation. So this is a
  // bookkeeping button, not a sender: send the whole column by hand, then click once to log them
  // all. Confirmed first, because working a touch advances a cadence and there is no undo here.
  async function markAllSent(key: StageKey) {
    const cards = stages[key].filter((c) => c.touch_id && !c.blocked_reason);
    if (!cards.length) return;
    if (!confirm(`Log all ${cards.length} as sent? Only do this once you've actually sent them — this can't be undone from here.`)) return;
    setSendMsg(null);
    setMarking({ key, done: 0, total: cards.length });
    let failed = 0;
    // Sequential on purpose: each call advances one person's cadence, and a burst of parallel
    // writes against the same table is how the orphaned-run bug bit before.
    for (const c of cards) {
      try { await jpost("/api/track/log", { id: c.id, touchId: c.touch_id, action: "sent" }); }
      catch { failed++; }
      setMarking((m) => (m && m.key === key ? { ...m, done: m.done + 1 } : m));
    }
    setMarking(null);
    setSendMsg(failed
      ? `Logged ${cards.length - failed} of ${cards.length} — ${failed} failed, they're still in the column. Try again.`
      : `Logged ${cards.length} as sent — the next step is now dated.`);
    await onChange();
  }

  return (
    <Card className="p-4">
      <SectionTitle right={<span className="text-[11px] text-[var(--faint)]">banner → +2d → +3d · a reply ends the cadence</span>}>
        Follow-up pipeline
      </SectionTitle>

      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
        {STAGE_COLUMNS.map((c) => (
          <Pill key={c.key} label={c.title} value={stages[c.key].length} tone={c.tone} />
        ))}
        <span className="text-[var(--faint)]">|</span>
        <Pill label="Said no" value={parked.saidNo} tone="failed" muted />
        <Pill label="Booked" value={parked.booked} tone="done" muted />
        <Pill label="Ran out" value={parked.noReply} tone="waiting" muted />
        {parked.saved > 0 && <Pill label="Saved" value={parked.saved} tone="waiting" muted />}
        <span className="ml-auto text-[var(--faint)]">{active} active · {parkedTotal} parked</span>
      </div>
      {sendMsg && <p className="mb-2 text-xs text-[var(--ember)]">{sendMsg}</p>}

      <FindSomeone onChange={onChange} />

      <div className="flex gap-3 overflow-x-auto pb-2">
        {STAGE_COLUMNS.map((c) => (
          <BoardColumn key={c.key} stageKey={c.key} title={c.title} subtitle={c.subtitle} tone={c.tone}
            contacts={stages[c.key]} kind={c.kind} onChange={onChange} onPatch={onPatch} onForget={onForget} onSoon={onSoon}
            onSendAll={c.bulk ? () => markAllSent(c.key) : undefined}
            sending={marking?.key === c.key}
            progress={marking?.key === c.key ? { sent: marking.done, total: marking.total } : undefined}
            isDropTarget={!!DROP_ACTIONS[c.key]}
            drag={drag}
            onCardDragStart={(id) => setDrag({ id, from: c.key })}
            onCardDragEnd={() => setDrag(null)}
            onDropCard={(id) => { setDrag(null); void dropCard(id, c.key); }} />
        ))}
      </div>
    </Card>
  );
}

function Pill({ label, value, tone, muted }: { label: string; value: number; tone: TokenTone; muted?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1 ${muted ? "opacity-70" : ""}`}>
      <span className={`font-semibold ${TONE[tone].text}`}>{value}</span>
      <span className="text-[var(--dim)]">{label}</span>
    </span>
  );
}

function BoardColumn({ title, subtitle, tone, contacts, onChange, onPatch, onForget, onSoon, kind, onSendAll, sending, progress,
  stageKey, isDropTarget, drag, onCardDragStart, onCardDragEnd, onDropCard }: {
  title: string; subtitle: string; tone: TokenTone; contacts: BoardCard[];
  onChange: () => Promise<void>; kind: CardKind;
  onPatch: (id: string, patch: Partial<BoardCard> | null) => void; onForget: (id: string) => void; onSoon: () => void;
  onSendAll?: () => void; sending?: boolean;
  progress?: { sent: number; total: number };
  stageKey: StageKey; isDropTarget: boolean;
  drag: { id: string; from: StageKey } | null;
  onCardDragStart: (id: string) => void; onCardDragEnd: () => void; onDropCard: (id: string) => void;
}) {
  const [over, setOver] = useState(false);
  const canDrop = isDropTarget && drag !== null && drag.from !== stageKey;
  const dragActive = drag !== null;
  const st = TONE[tone];
  // Cue while dragging: valid targets brighten, everything else dims. Colour is never the only
  // signal here either — the invalid columns lose contrast as well as colour.
  // The ring colour is set inline from the tone's hex rather than as a class: Tailwind scans
  // source TEXT for class names, so a composed `ring-[#${hex}]` would name a class that is never
  // generated and the drop target would look identical to an invalid one.
  const dropCue = canDrop ? (over ? "ring-2 ring-offset-1 ring-offset-[var(--bg)]" : "ring-1")
    : dragActive ? "opacity-50" : "";
  const dropRing = canDrop ? { boxShadow: `0 0 0 ${over ? 2 : 1}px ${st.hex}` } : undefined;
  return (
    <div className={`flex w-[290px] flex-shrink-0 flex-col rounded-lg border transition-all ${st.border} bg-[var(--bg)] ${dropCue}`}
      style={dropRing}
      onDragOver={canDrop ? (e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (!over) setOver(true); } : undefined}
      onDragLeave={canDrop ? (e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); } : undefined}
      onDrop={canDrop ? (e) => { e.preventDefault(); setOver(false); const id = e.dataTransfer.getData("text/plain"); if (id) onDropCard(id); } : undefined}>
      <div className="sticky top-0 border-b border-[var(--panel-2)] px-3 py-2">
        <div className={`flex items-center justify-between text-xs font-semibold uppercase tracking-wide ${st.text}`}>
          <span>{title}</span><span>{contacts.length}</span>
        </div>
        <div className="text-[10px] text-[var(--faint)]">{subtitle}</div>
        {onSendAll && !progress && (
          <Button size="sm" className="mt-2 w-full" busy={sending} disabled={contacts.length === 0}
            onClick={onSendAll} title="You've sent this message to everyone in this column by hand — log them all in one click.">
            <Check size={12} /> Sent all ({contacts.length})
          </Button>
        )}
        {progress && (
          <div className="mt-2 rounded-full border border-[var(--ember)]/40 bg-[var(--blue)]/10 px-2 py-1.5 text-center text-[11px] font-medium text-[var(--ember)]">
            <span className="mr-1.5 inline-block h-2 w-2 animate-pulse rounded-full bg-[var(--blue)] align-middle" />
            Logging… {progress.sent} of {progress.total}
          </div>
        )}
      </div>
      <div className="flex-1 space-y-2 overflow-y-auto p-2" style={{ maxHeight: "68vh" }}>
        {contacts.length === 0
          ? <p className="px-1 py-3 text-center text-[11px] text-[var(--faint)]">—</p>
          : contacts.map((c) => (
              <BoardCardView key={c.id} c={c} onChange={onChange} onPatch={onPatch} onForget={onForget} onSoon={onSoon} kind={kind}
                dragging={drag?.id === c.id}
                onDragStart={() => onCardDragStart(c.id)} onDragEnd={onCardDragEnd} />
            ))}
      </div>
    </div>
  );
}

function BoardCardView({ c, onChange, onPatch, onForget, onSoon, kind, dragging, onDragStart, onDragEnd }: {
  c: BoardCard; onChange: () => Promise<void>; kind: CardKind;
  onPatch: (id: string, patch: Partial<BoardCard> | null) => void; onForget: (id: string) => void; onSoon: () => void;
  dragging?: boolean; onDragStart?: () => void; onDragEnd?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<"msg" | "link" | null>(null);
  const [bookedAccount, setBookedAccount] = useState<string | null>(null);

  /**
   * Fire and forget — the board changes NOW, the write happens behind it. If the write fails we
   * pull server truth back rather than leaving the board lying.
   */
  function act(fn: () => Promise<unknown>, optimistic: Partial<BoardCard> | null | undefined = null) {
    if (optimistic !== undefined) onPatch(c.id, optimistic);
    fn().then(() => onSoon()).catch(async (e) => {
      // The change never happened, so stop re-applying it on top of every snapshot — otherwise
      // the refresh below would put the card back and the next one would hide it again.
      onForget(c.id);
      await onChange();
      console.error("[track] action failed:", e);
    });
  }
  const log = (action: string, extra: Record<string, unknown> = {}, optimistic: Partial<BoardCard> | null = null) =>
    act(() => jpost("/api/track/log", { id: c.id, action, ...extra }), optimistic);
  const flag = (patch: Record<string, unknown>, optimistic: Partial<BoardCard> | null = null) =>
    act(() => jpost("/api/track/contact", { id: c.id, ...patch }), optimistic);

  // The one action that waits — but only on the write, which returns the new prospect id so the
  // "Open prospect" link can appear. The next thing Adam does is prep for that call, and hunting
  // for the new account in /prospects is exactly the friction this removes.
  async function book() {
    setBusy(true);
    try {
      const res = await jpost<{ accountId?: string | null }>("/api/track/log", { id: c.id, action: "booked" });
      if (res?.accountId) setBookedAccount(res.accountId);
      onSoon();
    } finally { setBusy(false); }
  }
  const bookedLink = bookedAccount ? (
    <a href={`/prospects/${bookedAccount}`} className="rounded bg-[#34D399]/15 px-1.5 py-1 text-[10px] font-semibold text-[#34D399] hover:underline">
      Open prospect →
    </a>
  ) : null;

  async function copyText(text: string | null, which: "msg" | "link") {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(which); setTimeout(() => setCopied(null), 1500);
    } catch { /* clipboard blocked */ }
  }
  const bookingButton = (
    <Button size="sm" variant="ghost" onClick={() => copyText(BOOKING_URL, "link")} title={`Copy ${BOOKING_URL}`}>
      {copied === "link" ? <><Check size={12} /> Copied</> : <><Link2 size={12} /> Booking link</>}
    </Button>
  );

  const loom = c.loom;
  const loomDone = !!loom && loom.step >= loom.total;

  return (
    <div draggable
      onDragStart={(e) => { e.dataTransfer.setData("text/plain", c.id); e.dataTransfer.effectAllowed = "move"; onDragStart?.(); }}
      onDragEnd={() => onDragEnd?.()}
      className={`cursor-grab rounded-md border border-[var(--line)] bg-[var(--panel-2)] p-2.5 transition-opacity active:cursor-grabbing ${dragging ? "opacity-40" : ""}`}>
      <div className="flex items-center gap-1.5">
        {c.is_important && <Star size={12} className="flex-shrink-0 fill-[#F59E0B] text-[#F59E0B]" />}
        {/* Violet = the HIGH-VALUE LANE, never a status. The word rides with the colour. */}
        {c.tier === "high_value" && (
          <span className={`flex-shrink-0 rounded px-1 py-px text-[8px] font-semibold uppercase ${TONE.lane.chip}`}>HV</span>
        )}
        {c.profile_url ? (
          <a href={c.profile_url} target="_blank" rel="noreferrer" className="truncate text-sm font-medium text-[var(--text)] hover:text-[var(--ember)]">{c.full_name ?? "—"}</a>
        ) : <span className="truncate text-sm font-medium text-[var(--text)]">{c.full_name ?? "—"}</span>}
        {/* Follow-up language — click to flip (force SV when the prior chat was Swedish voice notes) */}
        <button onClick={() => { const next = c.language === "sv" ? "en" : "sv"; flag({ language: next }, { language: next }); }} title="Follow-up language — click to switch"
          className="ml-auto flex-shrink-0 rounded bg-[var(--panel-2)] px-1.5 py-px text-[9px] font-semibold uppercase tracking-wide text-[#9aa] hover:text-[var(--text)]">
          {c.language ?? "en"}
        </button>
      </div>
      {c.company && <div className="truncate text-[11px] text-[var(--dim)]">{c.company}</div>}
      {/* Filed accounts on the connect cards only. A scarce profile load should be spent with the
          evidence visible — "24 MSEK · 31 anställda" is why this card is above the others, and
          "not looked up yet" is an honest blank rather than a silent demotion. */}
      {/* Why this card is where it is, in the order the gate decides: what Adam can grow first,
          what they can pay second. "Fastighetsmäklare — the customer is a person who chooses on
          trust" is a reason to spend a request; a card that only says "24 MSEK" is not. */}
      {c.fit && c.fit.tier !== "none" && (kind === "connect" || kind === "queued") && (
        <div className={`mt-0.5 truncate text-[10px] ${c.fit.tier === "A" ? "text-[#7DD3FC]" : "text-[var(--faint)]"}`}>
          {c.fit.tier === "A" ? "◆ " : "◇ "}{c.fit.reason}
        </div>
      )}
      {c.affordability && (kind === "connect" || kind === "queued") && (
        <div className={`mt-0.5 truncate text-[10px] ${c.affordability.state === "confirmed" ? "text-[#4ADE80]" : "text-[var(--faint)]"}`}>
          {c.affordability.state === "confirmed" ? "✓ " : ""}{c.affordability.label}
        </div>
      )}
      <div className="mt-0.5 text-[10px] text-[var(--dim)]">
        {c.label ? <span className="text-[#9aa]">{c.label} · </span> : null}
        last {ago(c.last_outbound_at)}
        {c.overdue > 0 && <span className="text-[#EF4444]"> · {c.overdue}d overdue</span>}
      </div>
      {kind === "comeback" && c.hold && (
        // WHY they are parked. "paused" is not a decision Adam made here — it is how the email
        // migration landed every backfilled contact, inert until it was reviewed — and reading it
        // as "I snoozed this person" would be wrong.
        <div className={`mt-1 inline-block rounded px-1.5 py-0.5 text-[10px] ${TONE.waiting.chip}`}>
          {c.hold === "paused" ? "paused by the import" : c.hold === "saved" ? "saved for later" : "snoozed"}
        </div>
      )}
      {c.blocked_reason && (
        // Waiting reads as waiting, not as a step that silently vanished from the sequence.
        <div className={`mt-1 rounded px-1.5 py-0.5 text-[10px] ${TONE.waiting.chip}`}>{c.blocked_reason}</div>
      )}
      {kind === "responded" && (
        <div className="mt-1.5 max-h-24 overflow-y-auto whitespace-pre-wrap rounded border border-[var(--ember)]/25 bg-[var(--blue)]/5 p-1.5 text-[11px] leading-snug text-[#cdd6e0]">
          {c.lastReply || "(reply text not captured — open the chat to read it)"}
        </div>
      )}
      {/* THE ASK, on the card. `copy` is the bridge message built in lib/track-board.ts — the
          reply that turns a thumbs up into a number. It was being attached to the card and never
          rendered, so this column showed a name and three buttons and nothing to send. */}
      {kind === "loom" && c.copy && (
        <div className="mt-1.5 max-h-28 overflow-y-auto whitespace-pre-wrap rounded border border-[#34D399]/25 bg-[#34D399]/5 p-1.5 text-[11px] leading-snug text-[#cdd6e0]">
          {c.copy}
        </div>
      )}
      {kind === "loomsent" && loom && (
        // The whole point of this column: the exact next message, already written, ready to paste.
        <div className="mt-1.5">
          <div className="mb-1 flex items-center gap-1.5 text-[10px]">
            <span className="rounded bg-[var(--panel-2)] px-1.5 py-px font-semibold uppercase tracking-wide text-[#9aa]">
              {loomDone ? `all ${loom.total} sent` : `follow-up ${loom.step + 1} of ${loom.total}`}
            </span>
            {c.overdue > 0 && !loomDone && <span className="text-[#EF4444]">{c.overdue}d overdue</span>}
            {c.overdue <= 0 && loom.next_at && !loomDone && <span className="text-[var(--faint)]">due {ago(loom.next_at)}</span>}
          </div>
          {loomDone ? (
            <div className={`rounded border p-1.5 text-[11px] leading-snug ${TONE.you.card} ${TONE.you.text}`}>
              All {loom.total} sent, no answer. Mark the no so the slot frees up — silence isn’t an outcome.
            </div>
          ) : (
            <div className="max-h-28 overflow-y-auto whitespace-pre-wrap rounded border border-[#34D399]/25 bg-[#34D399]/5 p-1.5 text-[11px] leading-snug text-[#cdd6e0]">
              {loom.copy ?? "(no copy for this step)"}
            </div>
          )}
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-1">
        {kind === "responded" ? (
          <>
            <Button size="sm" onClick={() => log("yes")} busy={busy} title="Interested → Send loom"><Check size={12} /> Yes</Button>
            {bookingButton}
            <Button size="sm" variant="ghost" onClick={() => log("loom_sent")} busy={busy} title="Loom already sent → starts the 8-step sequence"><Video size={12} /> Loom sent</Button>
            <Button size="sm" variant="ghost" onClick={() => log("no")} busy={busy} title="Not interested → Said no"><Ban size={12} /> No</Button>
            <Button size="sm" variant="ghost" onClick={() => log("snooze")} busy={busy} title="Come back later (14d)"><Clock size={12} /> Later</Button>
            <Button size="sm" variant="ghost" onClick={book} busy={busy} title="Call booked → creates the prospect"><CalendarCheck size={12} /></Button>
            {bookedLink}
          </>
        ) : kind === "comeback" ? (
          <Button size="sm" onClick={() => log("resume")} busy={busy} title="Bring back into the follow-up flow"><RotateCcw size={12} /> Resume</Button>
        ) : kind === "loom" ? (
          // They said yes. The job here is a NUMBER, so the number field is on the card — going to
          // "Find anyone" to search for someone already on screen was the friction.
          <>
            {c.copy && (
              <Button size="sm" onClick={() => copyText(c.copy, "msg")} title="Copy the ask — open the chat, paste it">
                {copied === "msg" ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy ask</>}
              </Button>
            )}
            <NumberCapture busy={busy} onSave={(n) => act(() => jpost("/api/track/contact", { id: c.id, whatsapp: n }), null)} />
            <Button size="sm" variant="ghost" onClick={book} busy={busy} title="Call booked → creates the prospect"><CalendarCheck size={12} /></Button>
            {bookedLink}
            {/* Still here for the 38 already mid-chase: logging a Loom sent by hand starts the old
                eight-step sequence. Not the default play any more, so it is no longer primary. */}
            <Button size="sm" variant="ghost" onClick={() => log("loom_sent")} busy={busy} title="Loom sent by hand → starts the old 8-step sequence"><Video size={12} /></Button>
            <Button size="sm" variant="ghost" onClick={() => log("no")} busy={busy} title="Said no → Archive"><Ban size={12} /></Button>
          </>
        ) : kind === "loomsent" ? (
          <>
            {!loomDone && loom?.copy && (
              <Button size="sm" variant="ghost" onClick={() => copyText(loom.copy, "msg")} title="Copy this follow-up — open the chat, paste, then hit Sent">
                {copied === "msg" ? <><Check size={12} /> Copied</> : <><Copy size={12} /> FU {loom.step + 1}</>}
              </Button>
            )}
            {!loomDone && loom?.touch_id && (
              <Button size="sm" onClick={() => log("loom_followup", { touchId: loom.touch_id }, { loom: { ...loom, step: loom.step + 1, next_at: null } })}
                title="You sent it by hand → dates the next one"><Check size={12} /> Sent</Button>
            )}
            {bookingButton}
            <Button size="sm" variant={loomDone ? "primary" : "ghost"} onClick={book} busy={busy} title="Call booked → creates the prospect"><CalendarCheck size={12} /> Booked</Button>
            {bookedLink}
            <Button size="sm" variant="ghost" onClick={() => log("no")} busy={busy} title="Said no → Archive"><Ban size={12} /></Button>
            <Button size="sm" variant="ghost" onClick={() => log("snooze")} busy={busy} title="Come back later (14d)"><Clock size={12} /></Button>
          </>
        ) : kind === "queued" ? (
          // The reservoir. Deliberately NOT workable: there is a Requested button one column to
          // the left and none here, because the whole point of splitting the queue is that this
          // column cannot be worked down. The only moves are to look at someone and to drop them.
          <>
            {c.profile_url && (
              <a href={c.profile_url} target="_blank" rel="noreferrer"
                className="inline-flex items-center gap-1 rounded bg-[var(--panel-2)] px-2 py-1 text-[10px] font-semibold text-[#9aa] hover:text-[var(--text)]">
                <ExternalLink size={12} /> Profile
              </a>
            )}
            <span className="text-[10px] text-[var(--faint)]">queued for a later day</span>
            <Button size="sm" variant="ghost" onClick={() => log("no")} busy={busy} title="Not worth connecting with → Archive"><Ban size={12} /></Button>
          </>
        ) : kind === "connect" ? (
          // Connect requests are sent in LinkedIn, by hand, and are deliberately not tracked as a
          // cadence — an unanswered request is a lottery ticket. So there are exactly two moves:
          // open the profile, and say the request is out. Acceptance comes back through the
          // acceptance import, which is what puts them in Send banner.
          <>
            {c.profile_url && (
              <a href={c.profile_url} target="_blank" rel="noreferrer"
                className="inline-flex items-center gap-1 rounded bg-[var(--panel-2)] px-2 py-1 text-[10px] font-semibold text-[#9aa] hover:text-[var(--text)]">
                <ExternalLink size={12} /> Profile
              </a>
            )}
            <Button size="sm" onClick={() => flag({ linkedin_status: "requested" }, null)} busy={busy}
              disabled={!c.profile_url}
              title="Request is out → off the board until they accept (the acceptance import brings them back)">
              <Check size={12} /> Requested
            </Button>
            <Button size="sm" variant="ghost" onClick={() => log("no")} busy={busy} title="Not worth connecting with → Archive"><Ban size={12} /></Button>
          </>
        ) : (
          // A cadence card. One-click jumps to every next stage so nobody has to drag through
          // Responded → Send loom by hand. Booked is here too: people do reply "sure, send a
          // time" out of nowhere, and when that happens the button has to be on the card you are
          // looking at.
          <>
            {c.copy && (
              <Button size="sm" variant="ghost" onClick={() => copyText(c.copy, "msg")} title="Copy this exact message (this step · their language) — open the chat, paste, then hit Sent">
                {copied === "msg" ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Message</>}
              </Button>
            )}
            {c.touch_id && (
              <Button size="sm" onClick={() => log("sent", { touchId: c.touch_id })} busy={busy}
                disabled={!!c.blocked_reason}
                title="You sent it by hand → marks this step done and dates the next one"><Check size={12} /> Sent</Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => log("replied")} busy={busy} title="They replied → move to Responded"><MessageSquareReply size={12} /> Responded</Button>
            <Button size="sm" variant="ghost" onClick={() => log("yes")} busy={busy} title="Interested → Send loom"><Video size={12} /> Loom</Button>
            <Button size="sm" variant="ghost" onClick={book} busy={busy} title="Call booked → creates the prospect"><CalendarCheck size={12} /></Button>
            {bookedLink}
            <Button size="sm" variant="ghost" onClick={() => log("no")} busy={busy} title="Said no → Archive"><Ban size={12} /> No</Button>
            <Button size="sm" variant="ghost" onClick={() => log("snooze")} busy={busy} title="Come back later (14d)"><Clock size={12} /></Button>
          </>
        )}
      </div>
    </div>
  );
}

function ArchiveSection({ archive, counts, open, onToggle, onChange }: {
  archive: Track["archive"];
  counts: Track["archiveCounts"];
  open: boolean;
  onToggle: (open: boolean) => Promise<void>;
  onChange: () => Promise<void>;
}) {
  const total = counts.saidNo + counts.booked + counts.noReply + counts.saved;
  const groups: [string, BoardCard[], string][] = [
    ["No reply (ran out)", archive.noReply, TONE.waiting.text],
    ["Said no", archive.saidNo, TONE.failed.text],
    ["Call booked", archive.booked, TONE.done.text],
    ["Saved", archive.saved, TONE.auto.text],
  ];
  return (
    <Card className="p-5">
      <button onClick={() => void onToggle(!open)} className="flex w-full items-center justify-between text-sm font-semibold text-[var(--text)]">
        <span className="flex items-center gap-1.5"><Archive size={15} /> Parked &amp; archived <span className="text-[var(--faint)]">· {total}</span></span>
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
      </button>
      {open && (
        <div className="mt-4 space-y-4">
          {total === 0 && <Empty>Nothing here yet. Said-no, booked, saved and ran-out conversations collect here.</Empty>}
          {groups.filter(([, list]) => list.length).map(([label, list, color]) => (
            <div key={label}>
              <div className={`mb-2 text-[11px] font-semibold uppercase tracking-wide ${color}`}>{label} · {list.length}</div>
              <div className="space-y-1.5">
                {list.map((c) => <ArchiveRow key={c.id} c={c} onChange={onChange} />)}
              </div>
            </div>
          ))}
          {/* The lists are capped — the archive exists so a conversation can be revived, not read. */}
          <p className="text-[10px] text-[var(--faint)]">Newest first, capped per group. Counts above are exact.</p>
        </div>
      )}
    </Card>
  );
}

function ArchiveRow({ c, onChange }: { c: BoardCard; onChange: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [moved, setMoved] = useState<string | null>(null);
  // "yes" is the same action the Responded column's Yes button fires. A parked or archived
  // conversation that comes back to life ("sure, send it over") should go straight to Send loom,
  // not back through the follow-up rotation first.
  async function act(action: "resume" | "replied" | "yes") {
    setBusy(true);
    try {
      await jpost("/api/track/log", { id: c.id, action });
      if (action === "yes") setMoved("→ Send loom");
      await onChange();
    } finally { setBusy(false); }
  }
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2">
      <div className="min-w-0 text-sm">
        {c.profile_url ? (
          <a href={c.profile_url} target="_blank" rel="noreferrer" className="text-[var(--text)] hover:text-[var(--ember)]">{c.full_name ?? "—"}</a>
        ) : <span className="text-[var(--text)]">{c.full_name ?? "—"}</span>}
        {c.company && <span className="text-xs text-[var(--dim)]"> · {c.company}</span>}
        <span className="ml-2 text-[11px] text-[var(--faint)]">last {ago(c.last_outbound_at)}</span>
      </div>
      <div className="flex items-center gap-2">
        {moved && <span className={`text-[11px] font-medium ${TONE.done.text}`}>{moved}</span>}
        <Button size="sm" onClick={() => act("yes")} busy={busy} title="They're interested → straight to Send loom"><Video size={12} /> Send loom</Button>
        <Button size="sm" variant="ghost" onClick={() => act("replied")} busy={busy} title="They actually replied → Responded for triage"><MessageSquareReply size={12} /> Responded</Button>
        <Button size="sm" variant="ghost" onClick={() => act("resume")} busy={busy} title="Put back into the follow-up rotation"><RotateCcw size={12} /> Reactivate</Button>
      </div>
    </div>
  );
}

function Baseline({ baseline, onSaved }: {
  baseline: Track["numbers"]["baseline"]; onSaved: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [m, setM] = useState(baseline.manual_messages_sent);
  const [r, setR] = useState(baseline.manual_replies);
  const [l, setL] = useState(baseline.manual_looms_sent);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      await jpost("/api/settings", { manual_messages_sent: m, manual_replies: r, manual_looms_sent: l });
      await onSaved();
      setOpen(false);
    } finally { setBusy(false); }
  }

  return (
    <Card className="p-4">
      <button onClick={() => setOpen((v) => !v)} className="flex w-full items-center justify-between text-xs font-semibold text-[#aaa]">
        <span className="flex items-center gap-1.5"><Pencil size={12} /> Manual baseline</span>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      {open && (
        <div className="mt-3 space-y-3">
          <p className="text-[11px] text-[var(--dim)]">
            Off-dashboard totals (messages you sent before this existed). Added on top of live counts.
            The CADENCE is no longer set here — it lives in the plan, in git (lib/sequence-plan.ts).
          </p>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Messages sent" value={m} onChange={setM} />
            <Field label="Replies" value={r} onChange={setR} />
            <Field label="Looms sent" value={l} onChange={setL} />
          </div>
          <Button size="sm" onClick={save} busy={busy}>Save</Button>
        </div>
      )}
    </Card>
  );
}

function Field({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <div>
      <label className="text-[10px] uppercase tracking-wide text-[var(--dim)]">{label}</label>
      <input type="number" value={value} onChange={(e) => onChange(parseInt(e.target.value, 10) || 0)}
        className="mt-1 w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-2 py-1.5 text-sm text-[var(--text)] outline-none focus:border-[var(--ember)]" />
    </div>
  );
}

function AddContact({ onDone }: { onDone: () => Promise<void> }) {
  const [form, setForm] = useState({
    full_name: "", company: "", email: "", profile_url: "", warm_note: "",
    is_important: false,
    first_message_at: new Date().toISOString().slice(0, 10),
    alreadyMessaged: true,
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  async function save() {
    if (!form.full_name.trim()) { setErr("Name is required"); return; }
    setBusy(true); setErr(null);
    try {
      await jpost("/api/track/contact", {
        full_name: form.full_name, company: form.company, email: form.email,
        profile_url: form.profile_url, warm_note: form.warm_note,
        is_important: form.is_important,
        first_message_at: form.alreadyMessaged ? form.first_message_at : null,
      });
      await onDone();
    } catch (e) { setErr(e instanceof Error ? e.message : "failed"); }
    finally { setBusy(false); }
  }

  return (
    <Card className="p-4">
      <SectionTitle>Add contact</SectionTitle>
      <div className="space-y-3">
        <p className="text-[11px] text-[var(--dim)]">
          Goes through the same dedupe as everything else — if they are already in the pipeline
          this updates them instead of creating a second row.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Text label="Name *" value={form.full_name} onChange={(v) => set({ full_name: v })} />
          <Text label="Company" value={form.company} onChange={(v) => set({ company: v })} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Text label="Email" value={form.email} onChange={(v) => set({ email: v })} />
          <Text label="LinkedIn URL" value={form.profile_url} onChange={(v) => set({ profile_url: v })} />
        </div>
        <Text label="Note (what you offered)" value={form.warm_note} onChange={(v) => set({ warm_note: v })} />
        <div className="flex flex-wrap gap-3 text-xs text-[var(--muted)]">
          <Check2 label="⭐ Important" on={form.is_important} onChange={(v) => set({ is_important: v })} />
          <Check2 label="I've already messaged them" on={form.alreadyMessaged} onChange={(v) => set({ alreadyMessaged: v })} />
        </div>
        {form.alreadyMessaged && (
          <div>
            <label className="text-[10px] uppercase tracking-wide text-[var(--dim)]">First message sent on</label>
            <input type="date" value={form.first_message_at} onChange={(e) => set({ first_message_at: e.target.value })}
              className="mt-1 rounded-md border border-[var(--line)] bg-[var(--bg)] px-2 py-1.5 text-sm text-[var(--text)] outline-none focus:border-[var(--ember)]" />
            <p className="mt-1 text-[10px] text-[var(--faint)]">The cadence is dated from here. Without it the steps stay undated and never come due.</p>
          </div>
        )}
        {err && <p className="text-xs text-[#EF4444]">{err}</p>}
        <Button size="sm" onClick={save} busy={busy}><Plus size={13} /> Add</Button>
      </div>
    </Card>
  );
}

function Text({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <label className="text-[10px] uppercase tracking-wide text-[var(--dim)]">{label}</label>
      <input value={value} onChange={(e) => onChange(e.target.value)}
        className="mt-1 w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-2 py-1.5 text-sm text-[var(--text)] outline-none focus:border-[var(--ember)]" />
    </div>
  );
}

function Check2({ label, on, onChange }: { label: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center gap-1.5">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} className="accent-[var(--ember)]" />
      {label}
    </label>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Find someone
//
// The board shows people who have something DUE. That is right for a work queue and useless the
// moment the work happened somewhere the board can't see: Hugo replied on LinkedIn from Adam's
// phone and was sent a Loom the same afternoon, neither fact was ever written down, so he appeared
// in no column — and since every action here hangs off a card, there was no way to record it.
//
// This is the way back in. The actions post to the same /api/track/log the cards use, so marking a
// Loom sent here enrols the eight follow-ups exactly as it does from the Send-loom column. A second
// path that set a flag without the sequence is precisely how people ended up with a Loom out and
// nothing scheduled behind it.
// ─────────────────────────────────────────────────────────────────────────────

interface FoundContact {
  id: string;
  full_name: string;
  company: string | null;
  headline: string | null;
  linkedin_url: string | null;
  status: string;
  hold: string | null;
  replied_at: string | null;
  reply_intent: string | null;
  loom_sent_at: string | null;
  disqualified: boolean;
  loom: { done: number; next: string | null } | null;
  whatsapp: string | null;
  wa_status: string | null;
}

function FindSomeone({ onChange }: { onChange: () => Promise<void> }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<FoundContact[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function search(term: string) {
    setQ(term);
    setMsg(null);
    if (term.trim().length < 2) { setResults(null); return; }
    try {
      const r = await jget<{ results: FoundContact[] }>(`/api/track/contact?q=${encodeURIComponent(term.trim())}`);
      setResults(r.results);
    } catch { setResults([]); }
  }

  async function act(c: FoundContact, action: string, label: string) {
    setBusy(`${c.id}:${action}`); setMsg(null);
    try {
      await jpost("/api/track/log", { id: c.id, action });
      setMsg(`${c.full_name}: ${label}`);
      await onChange();
      await search(q);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "That didn’t save.");
    } finally { setBusy(null); }
  }

  // THE CAPTURE. This is where a yes is now recorded: the number, not a thumbs up. It posts to
  // /api/track/contact, which starts the nurture in the same write — a number that only set a
  // column would repeat the loom_sent mistake of a flag with no sequence behind it.
  async function saveNumber(c: FoundContact, number: string) {
    setBusy(`${c.id}:wa`); setMsg(null);
    try {
      await jpost("/api/track/contact", { id: c.id, whatsapp: number });
      setMsg(`${c.full_name}: on WhatsApp — build their page, it's at the top of this screen`);
      await onChange();
      await search(q);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "That didn’t save.");
    } finally { setBusy(null); }
  }

  return (
    <div className="mb-3 rounded-lg border border-[var(--panel-2)] bg-[#0D0D0D] p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <Search size={13} className="text-[var(--faint)]" />
        <input value={q} onChange={(e) => void search(e.target.value)} spellCheck={false}
          placeholder="Find anyone — log a reply, or drop in the WhatsApp number they just sent"
          className="min-w-[16rem] flex-1 rounded border border-[var(--line)] bg-[var(--bg)] px-2 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none" />
      </div>

      {msg && <p className="mt-2 text-[11px] text-[var(--ember)]">{msg}</p>}

      {results && results.length === 0 && q.trim().length >= 2 && (
        <p className="mt-2 text-[11px] text-[var(--faint)]">Nobody matching “{q}”.</p>
      )}

      {results && results.length > 0 && (
        <div className="mt-2 space-y-1.5">
          {results.map((c) => {
            const loomOut = !!c.loom_sent_at;
            return (
              <div key={c.id} className="flex flex-wrap items-center gap-2 rounded border border-[var(--panel-2)] bg-[var(--panel-2)] px-2 py-1.5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-xs text-[var(--text)]">{c.full_name}</span>
                    {c.company && <span className="truncate text-[11px] text-[var(--dim)]">{c.company}</span>}
                    {c.linkedin_url && (
                      <a href={c.linkedin_url} target="_blank" rel="noreferrer" className="text-[var(--faint)] hover:text-[var(--ember)]">
                        <ExternalLink size={11} />
                      </a>
                    )}
                  </div>
                  {/* Where they actually stand, so the buttons below aren't a guess. */}
                  <div className="text-[10px] text-[var(--faint)]">
                    {loomOut
                      ? `Loom sent ${c.loom_sent_at!.slice(0, 10)} · ${c.loom?.done ?? 0} of 8 follow-ups sent${
                          c.loom?.next ? ` · next due ${c.loom.next.slice(0, 10)}` : " · nothing scheduled"}`
                      : c.replied_at
                        ? `Replied ${c.replied_at.slice(0, 10)}${c.reply_intent ? ` · ${c.reply_intent}` : ""}`
                        : `No reply or Loom recorded · ${c.status}`}
                  </div>
                </div>

                {!loomOut && !c.replied_at && (
                  <Button size="sm" variant="ghost" busy={busy === `${c.id}:yes`}
                    onClick={() => void act(c, "yes", "marked as replied — interested")}>
                    They replied
                  </Button>
                )}
                {!loomOut && (
                  <Button size="sm" busy={busy === `${c.id}:loom_sent`}
                    onClick={() => void act(c, "loom_sent", "Loom logged — 8 follow-ups scheduled")}>
                    <Video size={12} /> Loom sent
                  </Button>
                )}
                {loomOut && (
                  <span className="text-[11px] text-[#22C55E]">On the board</span>
                )}

                {c.whatsapp
                  ? <span className="font-mono text-[11px] text-[var(--ember)]">{c.whatsapp}</span>
                  : <NumberCapture busy={busy === `${c.id}:wa`} onSave={(n) => void saveNumber(c, n)} />}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Dropping in a number someone just sent. Small on purpose — it lives on a search result row, and
 * the gesture is: they replied with a number, paste it, done. Everything after that (the page, the
 * first message, the weekly check-in) is driven from the WhatsApp lane at the top of the page.
 */

/**
 * What moved off this page, and what is waiting there.
 *
 * A bare link would have been a regression: the WhatsApp card was worth its space because it put
 * a NUMBER on screen — how many people are on the list, how many are due. Losing the card must
 * not lose the count, or "out of sight" becomes true in the way that matters.
 */
function FollowupsLink() {
  const [wa, setWa] = useState<{ due: number; roster: number } | null>(null);
  const [loom, setLoom] = useState<{ due: number; count: number; exhausted: number } | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const [d, all, l] = await Promise.all([
          jget<{ count: number }>("/api/whatsapp"),
          jget<{ roster?: number }>("/api/whatsapp?all=1"),
          jget<{ due: number; count: number; exhausted: number }>("/api/followups"),
        ]);
        setWa({ due: d.count ?? 0, roster: all.roster ?? 0 });
        setLoom({ due: l.due ?? 0, count: l.count ?? 0, exhausted: l.exhausted ?? 0 });
      } catch { /* the board is not blocked on this strip */ }
    })();
  }, []);

  const owed = (wa?.due ?? 0) + (loom?.due ?? 0) + (loom?.exhausted ?? 0);

  return (
    <Link href="/outreach/followups"
      className="card-lift flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] px-4 py-3">
      <span className="text-sm font-semibold text-[var(--text)]">Follow-ups</span>
      <span className="text-xs text-[var(--dim)]">the people who already said yes</span>
      <span className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
        <span className="text-[var(--dim)]">On WhatsApp <span className="tabular-nums font-semibold text-[var(--text)]">{wa?.roster ?? "—"}</span></span>
        <span className="text-[var(--dim)]">Looms out <span className="tabular-nums font-semibold text-[var(--text)]">{loom?.count ?? "—"}</span></span>
        <span className={owed > 0 ? "text-[#F59E0B]" : "text-[var(--faint)]"}>
          {owed > 0 ? `${owed} owed a message` : "nothing owed"}
        </span>
      </span>
    </Link>
  );
}
