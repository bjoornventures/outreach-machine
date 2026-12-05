"use client";

// Your moves, the top of Today (12 Nov 2026, plan v2 part 3): the one list of what only Adam does. The machine does the outreach; here are the
// Looms owed, the replies in his lane with the words ready to copy, the Later check-ins and gifts, the calls coming up, and whatever the machine
// says it could not do. GET /api/moves (lib/moves.ts) builds it; this only shows it. Each name opens their card.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Check, Copy, RefreshCw } from "lucide-react";
import { CHROME, TONE } from "@/lib/ui-tokens";
import { talkLabel } from "@/lib/talk-shared";
import type { Move, MoveKind, MovesResult } from "@/lib/moves";

const LABEL: Record<MoveKind, string> = { loom: "Loom", answer: "Answer", follow: "Follow up", checkin: "Check in", gift: "Gift", call: "Call", machine: "Machine" };
const PLURAL: Record<MoveKind, [string, string]> = {
  loom: ["Loom", "Looms"], answer: ["answer", "answers"], follow: ["follow-up", "follow-ups"], checkin: ["check-in", "check-ins"], gift: ["gift", "gifts"], call: ["call", "calls"], machine: ["machine problem", "machine problems"],
};
const ORDER: MoveKind[] = ["loom", "answer", "follow", "checkin", "gift", "call", "machine"];
const RED = "#EF4444", AMBER = TONE.you.hex, SLATE = "#6E8296", FAINT = "var(--faint)";
/** The kind's chip: amber is waiting on him; a call is scheduled (slate); the machine's problems are red. The word is always printed too. */
const KIND_TONE: Record<MoveKind, string> = { loom: AMBER, answer: AMBER, follow: AMBER, checkin: AMBER, gift: AMBER, call: SLATE, machine: RED };

const mins = (iso: string | null) => (iso ? (Date.now() - Date.parse(iso)) / 60_000 : NaN);
function span(m: number): string {
  const a = Math.abs(m);
  if (a < 60) return `${Math.max(1, Math.round(a))} min`;
  if (a < 48 * 60) return `${Math.round(a / 60)} h`;
  return `${Math.round(a / 1440)} d`;
}

/** How long it has waited (or, for a call, how long until it), and the colour that says whether that is late. */
function when(m: Move): { text: string; tone: string; title: string } | null {
  const age = mins(m.due_at);
  if (!Number.isFinite(age)) return null;
  switch (m.kind) {
    case "loom": return { text: span(age), tone: age >= 12 * 60 ? RED : AMBER, title: "Since they said yes" };
    case "answer": return { text: span(age), tone: age >= 120 ? RED : AMBER, title: "Since they wrote" };
    case "follow": return { text: span(age), tone: age >= 48 * 60 ? RED : AMBER, title: "Since they last did something, or since the follow-up was written" };
    case "checkin": return { text: age >= 24 * 60 ? `${span(age)} late` : "today", tone: age >= 24 * 60 ? RED : AMBER, title: "The day you said you'd be in touch" };
    case "gift": return { text: `${span(age)} ago`, tone: FAINT, title: "When the gift was planned" };
    case "call": return age < 0 ? { text: `in ${span(age)}`, tone: SLATE, title: "Until the call" } : { text: "now", tone: RED, title: "The call has started" };
    case "machine": return { text: `${span(age)} ago`, tone: RED, title: "When the machine said so" };
  }
}

function CopyText({ text, channel }: { text: string; channel: string | null }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked: the words are on screen to select */ }
  }
  return (
    <div className="mt-2 rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-[10px] text-[var(--faint)]">{channel ? `Ready to send on ${talkLabel(channel)}` : "Ready to send"}</span>
        <button
          onClick={() => void copy()}
          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] cursor-pointer ${copied ? "text-[#34D399]" : "text-[var(--ember-ink)] hover:bg-[var(--ember-soft)]"}`}
          title="Copy the words, line breaks and all"
        >
          {copied ? <Check size={11} /> : <Copy size={11} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <p className="whitespace-pre-wrap text-[12px] leading-relaxed text-[var(--muted)]">{text}</p>
    </div>
  );
}

function MoveRow({ m }: { m: Move }) {
  const w = when(m);
  const tone = KIND_TONE[m.kind];
  return (
    <div className="rounded-lg border border-[var(--panel-2)] bg-[var(--panel)] px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="w-16 shrink-0 rounded px-1.5 py-px text-center text-[10px]" style={{ color: tone, background: `${tone === FAINT ? "#6E6E7C" : tone}1F` }}>
          {LABEL[m.kind]}
        </span>
        {m.href ? (
          <Link href={m.href} className="w-36 shrink-0 truncate text-[12px] text-[var(--dim)] underline decoration-[var(--faint)] underline-offset-2 hover:text-[var(--ember)]" title={`Open ${m.name}'s card`}>
            {m.name}
          </Link>
        ) : (
          <span className="w-36 shrink-0 truncate text-[12px] text-[var(--faint)]">{m.name}</span>
        )}
        <span className="min-w-0 flex-1 text-[13px] text-[var(--text)]">{m.title}</span>
        {m.why && <span className="shrink-0 text-[10px] text-[var(--faint)]">{m.why}</span>}
        {w && (
          <span className="w-16 shrink-0 rounded px-1.5 py-px text-center text-[10px] tabular-nums" style={{ color: w.tone, background: `${w.tone === FAINT ? "#6E6E7C" : w.tone}1F` }} title={w.title}>
            {w.text}
          </span>
        )}
      </div>
      {m.detail && <div className="mt-1 text-[11px] leading-relaxed text-[var(--dim)] sm:pl-[14.5rem]">{m.detail}</div>}
      {m.text ? (
        <div className="sm:pl-[14.5rem]"><CopyText text={m.text} channel={m.channel} /></div>
      ) : m.kind === "answer" ? (
        <div className="mt-1 text-[11px] text-[var(--faint)] sm:pl-[14.5rem]">No draft yet. Open the card to get one.</div>
      ) : null}
    </div>
  );
}

export function YourMoves() {
  const [data, setData] = useState<MovesResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/moves", { cache: "no-store" });
      const d = await res.json().catch(() => ({}));
      if (res.ok) { setData(d as MovesResult); setError(null); }
      else setError((d as { error?: string }).error ?? `HTTP ${res.status}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "connection error");
    } finally { setBusy(false); }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    // fresh when he comes back to the tab, and every few minutes while it stays open
    const onShow = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onShow);
    const t = setInterval(() => void load(), 3 * 60_000);
    return () => { clearTimeout(first); document.removeEventListener("visibilitychange", onShow); clearInterval(t); };
  }, [load]);

  const items = data?.items ?? [];
  const hint = data
    ? items.length
      ? ORDER.filter((k) => data.counts[k] > 0).map((k) => `${data.counts[k]} ${PLURAL[k][data.counts[k] === 1 ? 0 : 1]}`).join(" · ")
      : "nothing waiting"
    : "";

  return (
    <section>
      <div className="mb-2.5 flex items-center justify-between">
        <h2 className="flex items-center gap-2.5">
          <span aria-hidden className={`h-3.5 ${CHROME.sectionRule}`} style={{ background: AMBER }} />
          <span className="text-[12px] font-semibold text-[#B0B0B0]">Your moves</span>
          {hint && <span className="text-[10px] font-normal text-[#6A6A6A]">{hint}</span>}
        </h2>
        <button
          onClick={() => void load()}
          disabled={busy}
          className="inline-flex items-center gap-1 text-[11px] text-[var(--faint)] hover:text-[var(--ember)] disabled:opacity-50 cursor-pointer"
          title="Read them again"
        >
          <RefreshCw size={11} className={busy ? "animate-spin" : ""} />
        </button>
      </div>

      {!data && !error && <p className="text-xs text-[var(--faint)] pulse-soft">Reading your moves…</p>}
      {error && !data && (
        <div className="flex items-center gap-3 rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#EF4444]">
          <span>Couldn&apos;t load your moves: {error}</span>
          <button onClick={() => void load()} className="text-[#EF4444]/80 underline hover:text-[#EF4444] cursor-pointer">Retry</button>
        </div>
      )}
      {data && (items.length ? (
        <div className="space-y-1.5">
          {items.map((m, i) => <MoveRow key={`${m.kind}:${m.person_id ?? "machine"}:${i}`} m={m} />)}
        </div>
      ) : (
        <div className="rounded-[14px] border border-dashed border-[#33333F] px-5 py-5 text-center">
          <p className="text-xs text-[#8A8A96]">Nothing for you right now.</p>
        </div>
      ))}
    </section>
  );
}
