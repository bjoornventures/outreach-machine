"use client";

// The map (14 Nov 2026, Adam: "make a mind map of where we are starting, what the next step is, and what the possibilities are from that step … what the
// lanes should be, so that we have everything in a very good process that we can follow and improve"). Every stage a person can be in, in the order they
// travel it, with who does it (the machine or him), how many people are there right now, and what can happen next. Press a stage: who is in it, what
// happens to each of them next and when, and the exact words that go out there, with the link to change them.
// The numbers come from the cards (lib/ledger.ts), not from the sender's own list, so a stage that is stuck shows as late here.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { PageHead } from "@/components/hub";
import type { LedgerRow, LedgerSummary, StageKey } from "@/lib/ledger";

type Words = { edit: string; edit_label: string; items: { label: string; when: string; sv: string; en: string; who: "machine" | "you" }[] };
type Data = { summary: LedgerSummary; rows: LedgerRow[]; words: Record<string, Words> };

const LANES: { key: string; title: string; next: string }[] = [
  { key: "before", title: "1 · Before a yes", next: "From here one of three things happens. They say yes or press the button: they go to “Yes: Loom to record”. They write something else: “They wrote”. Nobody answers by day 14: “No answer”, and nothing more is sent." },
  { key: "talk", title: "2 · They wrote", next: "Thanks, praise, “what do you do?”, “send it as a file”: the machine answers in your words and the follow-ups carry on two days later. A price, “later”, a partnership, anyone past the yes: yours, on Today, with the answer already written. A clear no: off the board. “Talk to my assistant”: the machine writes to them." },
  { key: "warm", title: "3 · After a yes", next: "You record the Loom, the machine sends it. Then they book a call, write back, say later, or say no. Until one of those happens the follow-ups never stop: day 2, 3, 6, 10, then every week." },
  { key: "sale", title: "4 · The sale", next: "The machine sends the reminders. The calls, the concept and the price are yours." },
  { key: "end", title: "Ended", next: "Nothing is sent to anyone here." },
];
const WHO: Record<string, string> = { machine: "Machine", you: "You", both: "Machine, then you", done: "Nobody" };

const mins = (iso: string | null) => (iso ? (Date.now() - Date.parse(iso)) / 60_000 : NaN);
const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Makassar", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(Date.parse(iso)).replace(",", "") : "");

export default function MapView() {
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<StageKey | null>(null);
  const [market, setMarket] = useState<"all" | "sv" | "en">("all");
  const [lang, setLang] = useState<"sv" | "en">("sv");

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const r = await fetch("/api/ledger?rows=1&words=1", { cache: "no-store" });
      const j = await r.json().catch(() => ({}));
      if (r.ok) { setD(j as Data); setErr(null); } else setErr((j as { error?: string }).error ?? `HTTP ${r.status}`);
    } catch (e) { setErr(e instanceof Error ? e.message : "connection error"); } finally { setBusy(false); }
  }, []);
  useEffect(() => { const t = setTimeout(() => void load(), 0); return () => clearTimeout(t); }, [load]);

  const rows = (d?.rows ?? []).filter((r) => market === "all" || r.market === market);
  const count = (k: StageKey) => rows.filter((r) => r.stage === k).length;
  const late = rows.filter((r) => r.owner === "machine" && r.late_h > 0);
  const inPlay = rows.filter((r) => !["no", "quiet", "unreachable", "client"].includes(r.stage)).length;

  return (
    <div>
      <PageHead title="The map" subtitle={d ? `${inPlay} people in play · ${late.length ? `${late.length} late` : "nothing late"} · press a stage to see who is in it and what they get` : "Loading…"}
        actions={<>
          {(["all", "sv", "en"] as const).map((m) => <button key={m} type="button" className={`chip${market === m ? " on" : ""}`} style={{ cursor: "pointer" }} onClick={() => setMarket(m)}>{m === "all" ? "Everyone" : m === "sv" ? "Swedish" : "English"}</button>)}
          <button type="button" className="btn small ghost" onClick={() => void load()} disabled={busy} title="Read it again"><RefreshCw className={busy ? "animate-spin" : ""} /></button>
        </>} />
      {err && <div className="banner bad">{err}</div>}

      {d && LANES.map((lane) => {
        const stages = d.summary.stages.filter((s) => s.lane === lane.key);
        return (
          <section key={lane.key} className="map-lane">
            <h2>{lane.title}</h2>
            <p>{lane.next}</p>
            <div className="map-row">
              {stages.map((s) => {
                const n = count(s.key);
                const lateHere = late.filter((r) => r.stage === s.key).length;
                return (
                  <button key={s.key} type="button" className={`map-node${open === s.key ? " on" : ""}`} onClick={() => setOpen(open === s.key ? null : s.key)} aria-expanded={open === s.key}>
                    <span className={`map-who ${s.who}`}>{WHO[s.who]}</span>
                    <div className="n">{n}{lateHere > 0 && <small style={{ color: "var(--bad)" }}>{lateHere} late</small>}</div>
                    <div className="t">{s.label}</div>
                    <div className="w">{s.what}</div>
                  </button>
                );
              })}
            </div>
            {stages.some((s) => s.key === open) && open && (() => {
              const people = rows.filter((r) => r.stage === open).sort((a, b) => (b.late_h - a.late_h) || ((Date.parse(a.due_at ?? "") || Infinity) - (Date.parse(b.due_at ?? "") || Infinity)));
              const w = d.words?.[open];
              return (
                <div className="map-people">
                  {w && w.items.length > 0 && (
                    <div className="row" style={{ display: "block" }}>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginBottom: 6 }}>
                        <b style={{ fontSize: 13 }}>What they get here</b>
                        {(["sv", "en"] as const).map((l) => <button key={l} type="button" className={`chip${lang === l ? " on" : ""}`} style={{ cursor: "pointer" }} onClick={() => setLang(l)}>{l === "sv" ? "Swedish" : "English"}</button>)}
                        <a className="btn small" href={w.edit} target={w.edit.startsWith("http") ? "_blank" : undefined} rel="noreferrer">{w.edit_label} <ArrowUpRight /></a>
                      </div>
                      {w.items.map((it, i) => (
                        <div key={i} style={{ padding: "8px 0", borderTop: i ? "1px solid var(--line)" : "none" }}>
                          <div style={{ fontSize: 12, color: "var(--dim)" }}><b style={{ color: "var(--muted)" }}>{it.label}</b> · {it.when} · {it.who === "machine" ? "the machine sends it" : "you answer"}</div>
                          {it[lang] && <div className="now-quote" style={{ marginTop: 6 }}>{it[lang]}</div>}
                        </div>
                      ))}
                    </div>
                  )}
                  {!people.length && <div className="row"><span>Nobody is here right now.</span></div>}
                  {people.slice(0, 80).map((r) => (
                    <div key={r.id} className="row">
                      <Link href={`/people/${r.id}`}>{r.name}</Link>
                      <span>{r.next}{r.problem ? ` · ${r.problem}` : ""}</span>
                      <time className={r.late_h > 0 ? "late" : ""}>{r.late_h > 0 ? `${r.late_h} h late` : r.due_at ? (mins(r.due_at) > 0 && r.owner === "you" ? `waiting since ${when(r.due_at)}` : when(r.due_at)) : ""}</time>
                    </div>
                  ))}
                  {people.length > 80 && <div className="row"><span>And {people.length - 80} more.</span></div>}
                </div>
              );
            })()}
          </section>
        );
      })}
    </div>
  );
}
