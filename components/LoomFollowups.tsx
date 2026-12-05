"use client";

/**
 * The Loom lane — everyone who has watched something Adam made for them by hand.
 *
 * WHY IT IS NOT JUST A COLUMN ON /track. It was one, and that is the problem: the board is eleven
 * columns of cold people ordered by a daily LinkedIn budget, so the most invested list in the
 * business was only ever seen while doing something else. 38 Looms went out between 23 Jun and
 * 26 Aug. A Loom is the most expensive thing given away; the person who watched it going quiet is
 * the costliest silence in the funnel.
 *
 * WHAT THE ROW HAS TO SAY, in order: how long they have had it, which of the nine is next, and
 * whether anything is going to happen on its own. That last one is the whole reason this screen
 * exists — a contact with no pending touch looks completely fine on a board and will never come
 * due again. Those rows are called out, not sorted quietly to the bottom.
 *
 * THE MOVE OFF THIS SCREEN IS THE NUMBER. A Loom watched and a number given is the same yes said
 * twice; capturing it here hands the person to the WhatsApp lane above, where the follow-up is
 * weekly and open-ended instead of nine-and-out.
 *
 * NO SEND BUTTONS, same rule as the rest of the outreach pages. Copy, paste into the chat, mark
 * it sent.
 */

import { useCallback, useEffect, useState } from "react";
import { Ban, CalendarCheck, Check, Clock, Copy, ExternalLink, Video } from "lucide-react";
import { Button, Card, Empty, SectionTitle, Stat } from "@/components/ui";
import { jget, jpost } from "@/lib/clientapi";
import NumberCapture from "@/components/NumberCapture";
import GifStep from "@/components/GifStep";

interface LoomPerson {
  id: string; full_name: string | null; company: string | null;
  language: "sv" | "en" | null; linkedin_url: string | null; loom_url: string | null;
  loom_sent_at: string | null; whatsapp: string | null;
  step: number; total: number;
  touch_id: string | null; next_at: string | null; overdue: number;
  copy: string | null; exhausted: boolean; age: number;
  attach: { search: string; note: string } | null;
}

interface Payload { count: number; due: number; exhausted: number; people: LoomPerson[] }

function dueLabel(p: LoomPerson): { text: string; tone: string } {
  if (p.exhausted) {
    return p.step >= p.total
      ? { text: `all ${p.total} sent, no answer`, tone: "text-[#F59E0B]" }
      : { text: "nothing scheduled", tone: "text-[#EF4444]" };
  }
  if (p.overdue > 0) return { text: `${p.overdue}d overdue`, tone: "text-[#EF4444]" };
  if (p.next_at) {
    const d = Math.ceil((new Date(p.next_at).getTime() - Date.now()) / 86_400_000);
    return { text: d <= 0 ? "due now" : `due in ${d}d`, tone: d <= 0 ? "text-[var(--ember)]" : "text-[var(--faint)]" };
  }
  return { text: "", tone: "text-[var(--faint)]" };
}

export default function LoomFollowups() {
  const [data, setData] = useState<Payload | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try { setData(await jget<Payload>("/api/followups")); setErr(null); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }, []);

  // Deferred a tick on purpose: react-hooks/set-state-in-effect rejects a load that can settle
  // synchronously inside the effect body. The queue is never wanted before paint anyway.
  useEffect(() => {
    const t = setTimeout(() => { void refresh(); }, 0);
    return () => clearTimeout(t);
  }, [refresh]);

  const act = async (key: string, fn: () => Promise<unknown>, note?: string) => {
    setBusy(key);
    try { await fn(); await refresh(); setErr(null); if (note) setMsg(note); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  };

  const copy = async (p: LoomPerson) => {
    if (!p.copy) return;
    await navigator.clipboard.writeText(p.copy);
    setCopied(p.id);
    setTimeout(() => setCopied((c) => (c === p.id ? null : c)), 1500);
  };

  const people = data?.people ?? [];
  // Default view is the work: overdue, due now, and the rows nothing will ever move on its own.
  // "Show all" is the roster — the same reason the WhatsApp lane keeps its count on screen.
  const workable = people.filter((p) => p.exhausted || p.overdue > 0 || (p.next_at !== null && new Date(p.next_at) <= new Date()));
  const list = showAll ? people : workable;

  return (
    <Card className="p-5">
      <SectionTitle right={
        <button onClick={() => setShowAll((v) => !v)} className="text-xs text-[var(--dim)] hover:text-[var(--text)] cursor-pointer">
          {showAll ? "Show what needs you" : `Show all ${people.length}`}
        </button>
      }>Loom sent</SectionTitle>

      <div className="mb-4 mt-3 grid grid-cols-3 gap-3">
        <Stat label="Looms out" value={data?.count ?? "—"} accent />
        <Stat label="Follow-up due" value={data?.due ?? "—"} />
        {/* The number that used to be invisible. A sequence with nothing pending will never fire
            again, so this is a count of people who quietly stopped being followed up at all. */}
        <Stat label="Sequence spent" value={data?.exhausted ?? "—"} />
      </div>

      {err && <p className="mb-3 text-xs text-[#E5484D]">{err}</p>}
      {msg && <p className="mb-3 text-xs text-[#34D399]">{msg}</p>}

      {!data ? (
        <p className="text-xs text-[var(--faint)] pulse-soft">Reading the sequence…</p>
      ) : !list.length ? (
        <Empty>
          {showAll
            ? "No Looms out. They land here the moment one is logged on the board."
            : "Nothing owed today. Every Loom out has a follow-up dated ahead of it."}
        </Empty>
      ) : (
        <div className="space-y-2">
          {list.map((p) => {
            const d = dueLabel(p);
            return (
              <div key={p.id} className="rounded-lg border border-[#242424] bg-[var(--panel-2)] p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-[var(--text)]">{p.full_name ?? "(no name)"}</span>
                  {p.company && <span className="text-xs text-[var(--dim)]">{p.company}</span>}
                  <span className="rounded bg-[var(--panel-2)] px-2 py-0.5 text-[11px] text-[#AAA]">
                    {p.step} of {p.total} sent
                  </span>
                  <span className={`text-[11px] ${d.tone}`}>{d.text}</span>
                  <span className="ml-auto text-[11px] text-[var(--faint)]">Loom out {p.age}d</span>
                  {p.linkedin_url && (
                    <a href={p.linkedin_url} target="_blank" rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded bg-[var(--panel-2)] px-2 py-0.5 text-[10px] font-semibold text-[#9aa] hover:text-[var(--text)]">
                      <ExternalLink size={11} /> Profile
                    </a>
                  )}
                </div>

                {p.exhausted ? (
                  <p className="mt-2 text-xs text-[var(--dim)]">
                    {p.step >= p.total
                      ? `All ${p.total} sent and no answer. Mark the no so the slot frees up — silence isn’t an outcome.`
                      : "This Loom was logged before the sequence existed, so nothing is scheduled and nothing ever will be. Ask for the number, or close it off."}
                  </p>
                ) : p.attach ? (
                  // The one step with nothing to paste. See components/GifStep.tsx.
                  <GifStep attach={p.attach} />
                ) : (
                  <pre className="mt-2 whitespace-pre-wrap rounded bg-[var(--panel-2)] p-3 text-xs leading-relaxed text-[var(--muted)]">
                    {p.copy ?? "(no copy for this step)"}
                  </pre>
                )}

                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {!p.exhausted && !p.attach && p.copy && (
                    <Button size="sm" variant="ghost" onClick={() => void copy(p)} title="Copy, open the chat, paste, then hit Sent">
                      {copied === p.id ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Follow-up {p.step + 1}</>}
                    </Button>
                  )}
                  {!p.exhausted && p.touch_id && (
                    <Button size="sm" busy={busy === `${p.id}:sent`}
                      onClick={() => void act(`${p.id}:sent`, () => jpost("/api/track/log", { id: p.id, touchId: p.touch_id, action: "loom_followup" }))}
                      title="You sent it by hand → dates the next one">
                      <Check size={12} /> Sent
                    </Button>
                  )}
                  {/* The move that ends this lane. A Loom watched and a number given is the same
                      yes said twice — from here the follow-up becomes weekly and never runs out. */}
                  {p.whatsapp ? (
                    <span className="font-mono text-[11px] text-[var(--ember)]">{p.whatsapp}</span>
                  ) : (
                    <NumberCapture busy={busy === `${p.id}:wa`} label="Got their number"
                      onSave={(n) => void act(`${p.id}:wa`, () => jpost("/api/track/contact", { id: p.id, whatsapp: n }),
                        `${p.full_name ?? "They"} moved to WhatsApp — build their page in the lane above.`)} />
                  )}
                  <Button size="sm" variant="ghost" busy={busy === `${p.id}:booked`}
                    onClick={() => void act(`${p.id}:booked`, () => jpost("/api/track/log", { id: p.id, action: "booked" }), "Booked — the prospect is created.")}
                    title="Call booked → creates the prospect">
                    <CalendarCheck size={12} /> Booked
                  </Button>
                  <Button size="sm" variant="ghost" busy={busy === `${p.id}:no`}
                    onClick={() => void act(`${p.id}:no`, () => jpost("/api/track/log", { id: p.id, action: "no" }))}
                    title="Said no → Archive">
                    <Ban size={12} /> No
                  </Button>
                  <Button size="sm" variant="ghost" busy={busy === `${p.id}:snooze`}
                    onClick={() => void act(`${p.id}:snooze`, () => jpost("/api/track/log", { id: p.id, action: "snooze" }))}
                    title="Come back later (14d)">
                    <Clock size={12} /> Later
                  </Button>
                  {p.loom_url && (
                    <a href={p.loom_url} target="_blank" rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-[var(--faint)] hover:text-[var(--ember)]">
                      <Video size={13} /> the Loom
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
