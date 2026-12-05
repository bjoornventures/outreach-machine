"use client";

// CALL MODE — the plan and the notes on one screen, next to the call.
//
// This exists to kill one specific chore: rewriting the whole discovery plan into a notebook before
// every call, because most of it is the same and only a few lines change. The plan is generated
// once and tweaked in place (Prep tab → Edit); this screen is what's open while the call runs.
//
// Every phase gets its own note box, every question can be ticked as asked, and there's one scratch
// box for everything that doesn't belong to a phase. It autosaves — a call is not a moment to be
// pressing Save — and "End call" writes the whole thing into the prospect's vault Calls/ folder next
// to the plan it was taken against.

import { use, useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, CircleDot, Loader2, PhoneOff, Save } from "lucide-react";
import { Button, Card, Empty } from "@/components/ui";
import { jget, jpost } from "@/lib/clientapi";
import type { Account, CallNoteSession, CallPrep } from "@/lib/tracking-types";

/** Matches SCRATCH_KEY in lib/call-notes.ts. */
const SCRATCH_KEY = "_top";
/** Long enough that typing a sentence is one write, short enough that nothing is lost on a reload. */
const AUTOSAVE_MS = 700;

type SavePatch = { notes?: Record<string, string>; asked?: string[]; title?: string };

export default function CallModePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [account, setAccount] = useState<Account | null>(null);
  const [session, setSession] = useState<CallNoteSession | null>(null);
  const [saving, setSaving] = useState(false);
  const [ending, setEnding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Starting the call is what opening this page means. startSession is idempotent server-side, so a
  // reload mid-call rejoins the running session instead of forking a second one.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [acc, live] = await Promise.all([
          jget<{ account: Account }>(`/api/accounts/${id}`),
          jpost<CallNoteSession>(`/api/accounts/${id}/call-notes`, { action: "start" }),
        ]);
        if (cancelled) return;
        setAccount(acc.account);
        setSession(live);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Couldn’t open call mode.");
      }
    })();
    return () => { cancelled = true; };
  }, [id]);

  // One debounce timer per note key: typing in phase 3 must not cancel the pending save for the
  // scratch box, which is what a single shared timer would do. `pending` holds what each timer will
  // send, so End call, the back button and leaving the page can send it NOW instead of dropping it.
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const pending = useRef<Record<string, SavePatch>>({});
  // Every save goes through this one chain, one request at a time and in the order they were made.
  // The server merges each PATCH into the stored row, so two in flight at once could each read the
  // old row and the later write would wipe the earlier one.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const inFlight = useRef(0);
  const sessionId = session?.id ?? null;

  const send = useCallback((patch: SavePatch, keepalive = false): Promise<void> => {
    if (!sessionId) return queue.current;
    inFlight.current += 1;
    setSaving(true);
    const run = async () => {
      try {
        const res = await fetch(`/api/accounts/${id}/call-notes`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: sessionId, ...patch }),
          // Lets the last save finish even when the page is being left.
          keepalive,
        });
        if (!res.ok) throw new Error(`save failed (${res.status})`);
        setError(null);
      } catch (e) {
        // Loud, because the whole promise of this screen is that the notes are safe.
        setError(e instanceof Error ? e.message : "Note didn’t save.");
      } finally {
        inFlight.current -= 1;
        if (inFlight.current === 0) setSaving(false);
      }
    };
    queue.current = queue.current.then(run);
    return queue.current;
  }, [id, sessionId]);

  function schedule(key: string, patch: SavePatch) {
    clearTimeout(timers.current[key]);
    pending.current[key] = patch;
    timers.current[key] = setTimeout(() => {
      delete timers.current[key];
      delete pending.current[key];
      void send(patch);
    }, AUTOSAVE_MS);
  }

  /** Send every save still waiting on its timer, then wait until all saves have landed. */
  const flush = useCallback((keepalive = false): Promise<void> => {
    for (const key of Object.keys(pending.current)) {
      clearTimeout(timers.current[key]);
      const patch = pending.current[key];
      delete timers.current[key];
      delete pending.current[key];
      void send(patch, keepalive);
    }
    return queue.current;
  }, [send]);

  // Leaving the page any other way (the sidebar, browser back, closing the tab): send what is left.
  const flushRef = useRef(flush);
  useEffect(() => { flushRef.current = flush; }, [flush]);
  useEffect(() => {
    const onHide = () => { void flushRef.current(true); };
    window.addEventListener("pagehide", onHide);
    return () => { window.removeEventListener("pagehide", onHide); void flushRef.current(true); };
  }, []);

  function setNote(key: string, value: string) {
    setSession((s) => (s ? { ...s, notes: { ...s.notes, [key]: value } } : s));
    schedule(key, { notes: { [key]: value } });
  }

  function toggleAsked(mark: string) {
    if (!session) return;
    const asked = session.asked.includes(mark) ? session.asked.filter((a) => a !== mark) : [...session.asked, mark];
    setSession({ ...session, asked });
    // Ticks are single clicks, not typing — save immediately rather than debouncing.
    void send({ asked });
  }

  async function back() {
    await flush();
    router.push(`/prospects/${id}`);
  }

  async function end() {
    if (!session) return;
    setEnding(true);
    try {
      // The last words typed are still on their timers: save them before the call is archived.
      await flush();
      await jpost(`/api/accounts/${id}/call-notes`, { action: "end", id: session.id });
      router.push(`/prospects/${id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t end the call.");
      setEnding(false);
    }
  }

  if (error && !account) return <div className="p-8 text-sm text-[#EF4444]">{error}</div>;
  if (!account || !session) return <div className="p-8 text-sm text-[var(--faint)]">Opening call mode…</div>;

  const prep = account.call_prep as CallPrep | null;
  const who = account.name;

  return (
    <div className="flex-1 overflow-y-auto">
      {/* The bar stays put: on a live call the End button and the save state must never be scrolled
          away from. */}
      <div className="sticky top-0 z-20 border-b border-[var(--panel-2)] bg-[var(--bg)]/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-6 py-3">
          <button onClick={() => void back()}
            className="inline-flex items-center gap-1 text-xs text-[var(--dim)] hover:text-[var(--text)]">
            <ArrowLeft size={13} /> {who}
          </button>
          <input
            value={session.title}
            onChange={(e) => {
              const title = e.target.value;
              setSession((s) => (s ? { ...s, title } : s));
              schedule("__title", { title });
            }}
            className="min-w-[10rem] flex-1 rounded border border-transparent bg-transparent px-2 py-1 text-sm font-medium text-[var(--text)] hover:border-[var(--line)] focus:border-[var(--ember)] focus:outline-none" />
          <Elapsed from={session.started_at} />
          <span className="inline-flex w-16 items-center gap-1 text-[11px] text-[var(--faint)]">
            {saving ? <><Loader2 size={11} className="animate-spin" /> Saving</> : <><Check size={11} className="text-[#22C55E]" /> Saved</>}
          </span>
          <Button size="sm" variant="ghost" onClick={() => void end()} busy={ending}>
            <PhoneOff size={13} /> End call
          </Button>
        </div>
        {error && <p className="px-6 pb-2 text-[11px] text-[#EF4444]">{error}</p>}
      </div>

      <div className="mx-auto max-w-6xl space-y-4 px-6 py-5">
        {/* The sheet he actually reads, first and verbatim — his own template, this prospect's slots.
            The phases below are the preparation behind it, there when a phase needs unpacking. */}
        {prep?.discovery_doc && (
          <Card className="p-3">
            <div className="mb-1 text-[10px] uppercase tracking-wide text-[var(--dim)]">The sheet</div>
            <pre className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-[12.5px] leading-relaxed text-[var(--muted)]">
              {prep.discovery_doc}
            </pre>
          </Card>
        )}

        {/* Scratch first — the thing they say in the first thirty seconds never belongs to a phase. */}
        <Card className="p-3">
          <div className="mb-1 text-[10px] uppercase tracking-wide text-[var(--dim)]">Notes</div>
          <NoteBox value={session.notes[SCRATCH_KEY] ?? ""} rows={4}
            placeholder="Anything that doesn't belong to a phase — what they actually want, numbers they said, the thing to follow up on."
            onChange={(v) => setNote(SCRATCH_KEY, v)} />
        </Card>

        {prep && (
          <Card className="p-3">
            <div className="mb-1 text-[10px] uppercase tracking-wide text-[var(--dim)]">Hold the frame</div>
            <div className="grid gap-2 sm:grid-cols-3">
              <Frame label="Impressive" value={prep.frame.impressive} />
              <Frame label="Competitor" value={prep.frame.competitor} />
              <Frame label="Can’t buy" value={prep.frame.cant_buy} highlight />
            </div>
            {prep.frame.known_facts?.length > 0 && (
              <p className="mt-2 text-[11px] text-[var(--dim)]">
                <span className="text-[var(--faint)]">Already known — don’t ask: </span>
                {prep.frame.known_facts.join(" · ")}
              </p>
            )}
          </Card>
        )}

        {!prep ? (
          <Empty>
            No plan generated for {who} yet — the notes below still save, but generate the plan from
            the Prep tab first and this screen becomes the call itself.
          </Empty>
        ) : (
          prep.phases.map((ph) => (
            <Card key={ph.key} className="p-0">
              <div className="grid md:grid-cols-2">
                {/* Left: the plan. Right: what's actually happening. Side by side rather than
                    stacked, so you're not scrolling away from the question you just asked. */}
                <div className="border-b border-[var(--panel-2)] p-3 md:border-b-0 md:border-r">
                  <div className="text-sm font-medium text-[var(--text)]">
                    {ph.key ? `${ph.key} · ` : ""}{ph.title}
                  </div>
                  {ph.purpose && <p className="mt-0.5 text-[11px] italic text-[var(--dim)]">{ph.purpose}</p>}

                  {ph.spoken.map((s, j) => (
                    <p key={j} className="mt-2 border-l-2 border-[var(--line)] pl-2 text-[13px] text-[var(--muted)]">{s}</p>
                  ))}

                  {ph.questions.length > 0 && (
                    <div className="mt-2 space-y-1.5">
                      {ph.questions.map((q, j) => {
                        const mark = `${ph.key}:${j}`;
                        const done = session.asked.includes(mark);
                        return (
                          <button key={j} onClick={() => toggleAsked(mark)}
                            className="flex w-full items-start gap-2 rounded px-1 py-0.5 text-left hover:bg-[var(--panel-2)]">
                            <span className={`mt-0.5 shrink-0 ${done ? "text-[#22C55E]" : "text-[var(--line)]"}`}>
                              {done ? <Check size={13} /> : <CircleDot size={13} />}
                            </span>
                            <span className="min-w-0">
                              <span className={`block text-[13px] ${done ? "text-[var(--faint)] line-through" : "text-[var(--text)]"}`}>
                                {q.question}
                              </span>
                              {q.follow_up && <span className="block text-[11px] text-[#9aa]">↳ {q.follow_up}</span>}
                              {q.note && <span className="block text-[11px] text-[var(--dim)]">{q.note}</span>}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {ph.branches.length > 0 && (
                    <div className="mt-2 space-y-1">
                      {ph.branches.map((b, j) => (
                        <p key={j} className="text-[11px] text-[#9aa]">
                          <span className="text-[var(--muted)]">“{b.answer}”</span> → {b.response}
                        </p>
                      ))}
                    </div>
                  )}

                  {ph.notes.length > 0 && (
                    <ul className="mt-2 space-y-0.5">
                      {ph.notes.map((n, j) => <li key={j} className="text-[11px] text-[#F5C97A]">· {n}</li>)}
                    </ul>
                  )}

                  {ph.bridge && (
                    <p className="mt-2 border-t border-[var(--panel-2)] pt-2 text-[12px] italic text-[var(--muted)]">→ {ph.bridge}</p>
                  )}
                </div>

                <div className="p-3">
                  <NoteBox value={session.notes[ph.key] ?? ""} rows={8}
                    placeholder={`What they said in ${ph.title.toLowerCase()}…`}
                    onChange={(v) => setNote(ph.key, v)} />
                </div>
              </div>
            </Card>
          ))
        )}

        {prep?.objections?.length ? (
          <Card className="p-3">
            <div className="mb-1 text-[10px] uppercase tracking-wide text-[var(--dim)]">If they ask</div>
            <div className="space-y-1.5">
              {prep.objections.map((o, i) => (
                <p key={i} className="text-[12px] text-[#9aa]">
                  <span className="text-[var(--text)]">“{o.objection}”</span> → {o.response}
                </p>
              ))}
            </div>
          </Card>
        ) : null}

        <div className="flex justify-end pb-8">
          <Button size="sm" onClick={() => void end()} busy={ending}>
            <Save size={13} /> End call &amp; save to vault
          </Button>
        </div>
      </div>
    </div>
  );
}

function NoteBox({ value, onChange, rows, placeholder }: {
  value: string; onChange: (v: string) => void; rows: number; placeholder?: string;
}) {
  return (
    <textarea value={value} rows={rows} placeholder={placeholder} spellCheck={false}
      onChange={(e) => onChange(e.target.value)}
      className="w-full resize-y rounded border border-[var(--line)] bg-[#0D0D0D] px-2 py-1.5 text-[13px] leading-relaxed text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none" />
  );
}

function Frame({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className={`rounded border px-2 py-1.5 ${highlight ? "border-[var(--ember)]/40 bg-[var(--blue)]/5" : "border-[var(--line)] bg-[#0D0D0D]"}`}>
      <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">{label}</div>
      <div className="text-[12px] text-[var(--muted)]">{value || "—"}</div>
    </div>
  );
}

/** Minutes since the call started. A discovery call has a shape in time — 45 minutes in is a
 *  different move from 10 minutes in — and the clock is the one thing paper never gave. */
function Elapsed({ from }: { from: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const mins = Math.max(0, Math.floor((now - new Date(from).getTime()) / 60000));
  return <span className="tabular-nums text-[11px] text-[var(--faint)]">{mins} min</span>;
}
