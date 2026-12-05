"use client";

// Today, the part that is Adam's (14 Nov 2026). He said: "I'm almost never going into the today tab, probably because it's too complex … I always have to
// remember to go into Looms follow-ups … a 6, 7-year-old should be able to go into this, understand everything, see what needs to be done." So this is one
// column that works in a narrow window, and everything on it is done right here:
//   Record   a yes: copy the notes, paste the Loom link, Send it (the machine sends the breakdown by itself)
//   Answer   their words, the answer already written, Send it (the machine sends it through his browser), or "I already answered"
//   Follow up  a follow-up written for someone after the Loom, Send it
//   Calls, check-ins, and what the machine could not do
// Then one block that says what the machine did today, who it is late on (by name) and what it does next. Nothing here needs another page.
// GET /api/moves (lib/moves.ts) is the list, GET /api/ledger (lib/ledger.ts) the machine's side, GET /api/looms the Loom notes.

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Check, Copy, RefreshCw } from "lucide-react";
import { talkLabel } from "@/lib/talk-shared";
import type { Move, MoveKind, MovesResult } from "@/lib/moves";
import type { LedgerRow, LedgerSummary, TodaySends } from "@/lib/ledger";
import type { Decision } from "@/app/api/decisions/route";
import type { WarmRow } from "@/lib/warm";

type Ledger = { summary: LedgerSummary; today: TodaySends; beat_at: string | null; browser?: boolean | null; score: { market: string; messaged: number; yes: number; looms_out: number; booked: number; week_messaged: number; left: number; held: number }[] };
type LoomRow = { id: string; lang?: "sv" | "en"; ready?: boolean; notes?: string | null; clipFile?: string | null };
// The breakdown goes out the minute his Loom link is in (its own every-minute job), between 06:00 and 22:00 their time (Adam, 14 Nov 2026:
// "The Loom goes out as soon as possible … we can send it at 6 a.m."). Swedes: Stockholm. English: London or New York, whichever is awake.
function breakdownWhen(first: string, lang?: "sv" | "en"): string {
  const hourIn = (tz: string) => Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: tz }).format(new Date()));
  const day = (h: number) => h >= 6 && h < 22;
  const awake = lang === "en" ? day(hourIn("Europe/London")) || day(hourIn("America/New_York")) : day(hourIn("Europe/Stockholm"));
  return awake ? `Done. ${first} gets it within a couple of minutes.` : `Done. It is night for ${first} now, so it goes out at 06:00 their time.`;
}
/** The platforms the machine sends on (lib/talk MACHINE_SENDS). On anything else the words are copied and sent by hand. */
const MACHINE = ["email", "instagram_dm", "facebook_dm", "linkedin_dm"];

const mins = (iso: string | null | undefined) => (iso ? (Date.now() - Date.parse(iso)) / 60_000 : NaN);
function span(m: number): string {
  const a = Math.abs(m);
  if (a < 60) return `${Math.max(1, Math.round(a))} min`;
  if (a < 48 * 60) return `${Math.round(a / 60)} h`;
  return `${Math.round(a / 1440)} days`;
}
const bali = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Makassar", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(Date.parse(iso)).replace(",", "");
const baliDay = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Makassar", weekday: "short", day: "numeric", month: "short" }).format(Date.parse(iso));

async function call(url: string, body: unknown, method = "POST"): Promise<void> {
  const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((d as { error?: string }).error ?? `It did not work (${res.status}).`);
}

function CopyBtn({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="btn small" onClick={async () => { try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500); } catch { /* the words are on screen */ } }}>
      {done ? <Check /> : <Copy />}{done ? "Copied" : label}
    </button>
  );
}

function Age({ m }: { m: Move }) {
  const age = mins(m.due_at);
  if (!Number.isFinite(age)) return null;
  if (m.kind === "call") return <span className={`now-age ${age >= 0 ? "late" : "calm"}`}>{age >= 0 ? "now" : `in ${span(age)}`}</span>;
  const lateAfter: Partial<Record<MoveKind, number>> = { loom: 12 * 60, answer: 120, follow: 48 * 60, checkin: 24 * 60 };
  return <span className={`now-age ${age >= (lateAfter[m.kind] ?? Infinity) ? "late" : ""}`} title={m.kind === "loom" ? "Since they said yes" : "How long it has waited"}>{span(age)}</span>;
}

/**
 * Everything he has done by hand with someone who wrote (1 Dec 2026, Adam: "more options here … like just continue with follow ups. Remove entirely from the
 * outreach etc. every possible thing I'd maybe want to do"): a yes to the breakdown, nothing to answer, later, a booked call, an assistant's no, their no, not a fit.
 */
function ReplyOptions({ m, id, run, reply }: { m: Move; id: string; run: (key: string, fn: () => Promise<void>, done?: string) => Promise<void>; reply: boolean }) {
  const [later, setLater] = useState(false);
  const [until, setUntil] = useState(() => new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10));
  const key = `${m.kind}:${id}`;
  const first = m.name.split(" ")[0];
  const said = m.said ?? (m.detail || "").replace(/^“|”$/g, "");
  const go = (body: Record<string, unknown>, done: string, url = "/api/send") => void run(key, () => call(url, { id, ...body }), done);
  const talk = (body: Record<string, unknown>, done: string) => void run(key, () => call(`/api/people/${id}/talk`, body), done);
  return (
    <>
      <div className="now-acts">
        {reply && <button type="button" className="btn small" title="Their words are a yes to the breakdown: they go to Record a Loom" onClick={() => go({ action: "replied", channel: m.channel, said }, `${first} is on Record a Loom.`)}>It&apos;s a yes: record a Loom</button>}
        <button type="button" className="btn small" title="Nothing to answer: the follow-ups go on, the next one in two days" onClick={() => go({ action: "keep_following", message_id: m.message_id ?? null }, `Nothing to answer. The follow-ups to ${first} go on.`)}>Keep following up</button>
        <button type="button" className="btn small" title="Interested, not now: no follow-ups until the day you pick, then a reminder" onClick={() => setLater((x) => !x)}>Later…</button>
        <button type="button" className="btn small" title="They booked a call" onClick={() => talk({ action: "outcome", kind: "booked", channel: m.channel }, `${first} is booked.`)}>Booked a call</button>
        {reply && <button type="button" className="btn small" title="An assistant or team said no, not them: only this platform closes, the rest go on" onClick={() => go({ action: "gatekeeper_no", channel: m.channel, said }, `Only ${m.channel ? talkLabel(m.channel) : "this platform"} closes for ${first}.`)}>Their assistant said no</button>}
        <button type="button" className="btn small danger" title="They said no: off the list, their email blocked" onClick={() => talk({ action: "outcome", kind: "no", channel: m.channel }, `${first} is off the list.`)}>They said no</button>
        <button type="button" className="btn small danger" title="You take them off: never written to again, a reply never brings them back" onClick={() => go({ action: "not_a_fit" }, `${first} is out of the outreach for good.`)}>Remove: not a fit</button>
      </div>
      {later && (
        <div className="now-acts">
          <input className="input" type="date" value={until} min={new Date().toISOString().slice(0, 10)} onChange={(e) => setUntil(e.target.value)} aria-label="Back in touch on" />
          <button type="button" className="btn small primary" disabled={!until} onClick={() => talk({ action: "later", until, channel: m.channel, said: reply ? said : null }, `${first} is in Later until ${until}.`)}>Back in touch that day</button>
        </div>
      )}
    </>
  );
}

/** One card. `run` does the action, shows what went wrong on the card itself, and reads the lists again. */
function Card({ m, loom, run }: { m: Move; loom: LoomRow | null; run: (key: string, fn: () => Promise<void>, done?: string) => Promise<void> }) {
  const [words, setWords] = useState(m.text ?? "");
  const [link, setLink] = useState("");
  const [more, setMore] = useState(false);
  const key = `${m.kind}:${m.person_id ?? m.title}`;
  const id = m.person_id;
  const canSend = !!m.channel && MACHINE.includes(m.channel);
  const where = m.channel ? talkLabel(m.channel) : "";
  // the words he changed stay his while the list refreshes underneath
  const seeded = useRef(m.text ?? "");
  useEffect(() => { if ((m.text ?? "") !== seeded.current) { seeded.current = m.text ?? ""; setWords(m.text ?? ""); } }, [m.text]);

  const head = (
    <div className="now-top">
      {m.href && id ? <Link href={`/people/${id}`} className="now-name" title="Open their card">{m.name}</Link> : <span className="now-name">{m.name}</span>}
      <Age m={m} />
    </div>
  );

  if (m.kind === "loom") {
    return (
      <div className="now-card">
        {head}
        <div className="now-what">{m.title}{m.detail ? ` · ${m.detail}` : ""}</div>
        <div className="now-acts">
          {loom?.ready && loom.notes ? <CopyBtn text={loom.notes} label="Copy my notes" /> : <span className="now-note" style={{ margin: 0 }}>{loom ? "Your notes are being written, a few minutes. They show up here by themselves." : ""}</span>}
          {id && loom?.ready && loom.notes && <a className="btn small" href={`/loom/${id}`} target="_blank" rel="noreferrer">Notes page <ArrowUpRight /></a>}
        </div>
        <div className="now-acts">
          <input className="input grow" placeholder="Paste the Loom link when it is recorded" value={link} onChange={(e) => setLink(e.target.value)} />
          <button type="button" className="btn primary" disabled={!id || !link.trim()} onClick={() => void run(key, () => call(`/api/people/${id}/value`, { action: "loom", loom_id: link.trim() }, "PATCH"), breakdownWhen(m.name.split(" ")[0], loom?.lang))}>Send it</button>
        </div>
      </div>
    );
  }

  if (m.kind === "answer" || (m.kind === "follow" && (m.card_id || m.message_id))) {
    // an answer and a follow-up the Mac wrote on their card go the same way (a draft on the record); a follow-up card has its own table
    const answer = m.kind === "answer" || !m.card_id;
    const reply = m.kind === "answer";
    const send = () => answer
      ? call(`/api/people/${id}/talk`, { action: "approve", message_id: m.message_id ?? "", body: words, channel: m.channel })
      : call("/api/loom-followups", { id: m.card_id, action: "approve", channel: m.channel, body: words });
    const back = () => answer
      ? call(`/api/people/${id}/talk`, { action: "unapprove", message_id: m.message_id ?? "" })
      : call("/api/loom-followups", { id: m.card_id, action: "unsent" });
    return (
      <div className={`now-card${m.queued ? " sent" : ""}`}>
        {head}
        <div className="now-what">{reply ? `Wrote on ${where || "a platform"}${m.why ? ` · yours because: ${m.why}` : ""}` : m.detail}</div>
        {reply && !m.unread && (m.said || m.detail) && <blockquote className="now-quote">{m.said ?? m.detail.replace(/^“|”$/g, "")}</blockquote>}
        {reply && !!m.unread && <div className="now-note">The machine has not read them: {where || "the platform"} shows only “{m.unread} new messages” until the chat is opened.{m.text ? " The answer below was written without their words." : ""}</div>}
        {reply && m.title && !/^Answer /.test(m.title) && <div className="now-note">What to do: {m.title}</div>}
        {m.queued ? (
          <>
            <blockquote className="now-quote">{m.text}</blockquote>
            <div className="now-note good">On its way: the machine sends it on {where} in their daytime, usually within minutes.</div>
            <div className="now-acts"><button type="button" className="btn small ghost" onClick={() => void run(key, back)}>Take it back</button></div>
          </>
        ) : (
          <>
            {m.voice && <div className="now-note">Say it in your own voice on {where || "their platform"}, about 30 seconds. The machine cannot send voice. These are the points, not a script to read out.</div>}
            {m.text || words ? <textarea className="textarea now-words" value={words} onChange={(e) => setWords(e.target.value)} aria-label={`What goes to ${m.name}`} /> : m.unread ? null : <div className="now-note">No answer written yet.</div>}
            <div className="now-acts">
              {m.chat && (m.unread || m.kind === "answer") && <a className={`btn${m.unread ? " primary" : ""}`} href={m.chat} target="_blank" rel="noreferrer">Open the chat{where ? ` on ${where}` : ""} <ArrowUpRight /></a>}
              {m.voice && m.card_id && <button type="button" className="btn primary" onClick={() => void run(key, () => call("/api/loom-followups", { id: m.card_id, action: "sent", channel: m.channel, body: `(Voice message) ${words.trim()}` }), `Marked as sent to ${m.name.split(" ")[0]}.`)}>I sent it</button>}
              {!m.voice && canSend && words.trim() && <button type="button" className={`btn${m.unread ? "" : " primary"}`} onClick={() => void run(key, send, `Sending to ${m.name.split(" ")[0]} on ${where}.`)}>Send it</button>}
              {!m.voice && !canSend && words.trim() && <CopyBtn text={words} label={`Copy (send it on ${where || "their platform"} yourself)`} />}
              {answer && !words.trim() && id && !m.unread && <button type="button" className="btn" onClick={() => void run(key, () => call(`/api/people/${id}/talk`, { action: "ask" }), "Writing it. It shows here in a minute or two.")}>Write it for me</button>}
              {reply && id && <button type="button" className="btn" onClick={() => void run(key, () => call("/api/send", { id, action: "reply_clear" }), "Marked as answered.")}>I already answered</button>}
              {m.card_id && <button type="button" className="btn" onClick={() => void run(key, () => call("/api/loom-followups", { id: m.card_id, action: "skip" }), "Skipped.")}>Skip</button>}
              <button type="button" className="btn ghost small" onClick={() => setMore((x) => !x)}>{more ? "Less" : "More"}</button>
            </div>
            {(reply || (m.kind === "follow" && !m.card_id)) && id && <ReplyOptions m={m} id={id} run={run} reply={reply} />}
            {more && (
              <div className="now-acts">
                {words.trim() && canSend && <CopyBtn text={words} label="Copy the words" />}
                {m.kind === "follow" && !m.card_id && id && <button type="button" className="btn small" onClick={() => void run(key, () => call("/api/send", { id, action: "answered_myself" }), "Marked as answered.")}>I already answered</button>}
                {id && <Link className="btn small" href={m.card_id ? "/looms/follow-up" : `/people/${id}`}>{m.card_id ? "Send it myself" : "Open their card"} <ArrowUpRight /></Link>}
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  // a call, a check-in, a gift, a follow-up with no words written, or something the machine could not do: what it is, and the one place to go
  return (
    <div className="now-card">
      {head}
      <div className="now-what">{m.title}</div>
      {m.detail && <div className="now-note">{m.detail}</div>}
      {m.text && <blockquote className="now-quote">{m.text}</blockquote>}
      <div className="now-acts">
        {m.text && <CopyBtn text={m.text} label="Copy the words" />}
        {m.kind === "follow" && !m.text && id && <button type="button" className="btn" onClick={() => void run(key, () => call(`/api/people/${id}/talk`, { action: "ask" }), "Writing a follow-up. It shows here in a minute or two, with Send it.")}>Write it for me</button>}
        {m.href && <Link className="btn small" href={m.href}>{m.kind === "call" ? "Call prep" : m.kind === "machine" ? "Open" : "Open their card"} <ArrowUpRight /></Link>}
        {m.kind === "follow" && !m.card_id && id && <button type="button" className="btn ghost small" onClick={() => setMore((x) => !x)}>{more ? "Less" : "More"}</button>}
      </div>
      {more && m.kind === "follow" && !m.card_id && id && (
        <>
          <div className="now-acts">
            <button type="button" className="btn small" onClick={() => void run(key, () => call("/api/send", { id, action: "answered_myself" }), "Marked as answered.")}>I already answered</button>
          </div>
          <ReplyOptions m={m} id={id} run={run} reply={false} />
        </>
      )}
    </div>
  );
}

/** A decision that is his: the question, the facts, one button a choice (the one the asker would pick is the blue one). Answered: what he chose and what was done. */
function DecideCard({ d, run }: { d: Decision; run: (key: string, fn: () => Promise<void>, done?: string) => Promise<void> }) {
  const [note, setNote] = useState("");
  const [more, setMore] = useState(false);
  const key = `decide:${d.key}`;
  const chosen = d.options.find((o) => o.key === d.answer);
  if (d.answered_at) {
    return (
      <div className="now-card sent">
        <div className="now-top"><span className="now-name" style={{ fontSize: 15 }}>{d.question}</span></div>
        <div className="now-what">You chose: <b>{chosen?.label ?? d.answer}</b>{d.note ? ` · “${d.note}”` : ""}</div>
        <div className={`now-note ${d.applied_at ? "good" : ""}`}>{d.applied_at ? `Done: ${d.applied_note ?? "acted on."}` : "Got it. It is acted on within the hour."}</div>
        {!d.applied_at && <div className="now-acts"><button type="button" className="btn small ghost" onClick={() => void run(key, () => call("/api/decisions", { key: d.key, answer: null }))}>Change my answer</button></div>}
      </div>
    );
  }
  return (
    <div className="now-card">
      <div className="now-top"><span className="now-name" style={{ fontSize: 15 }}>{d.question}</span></div>
      {d.why && more && <div className="now-what" style={{ whiteSpace: "pre-wrap" }}>{d.why}</div>}
      <div className="now-acts">
        {d.options.map((o) => (
          <button key={o.key} type="button" className={`btn${o.key === d.recommended ? " primary" : ""}`} title={o.what ?? undefined}
            onClick={() => void run(key, () => call("/api/decisions", { key: d.key, answer: o.key, note }), `Noted: ${o.label}.`)}>{o.label}</button>
        ))}
        <button type="button" className="btn ghost small" onClick={() => setMore((x) => !x)}>{more ? "Less" : "Why, and what each does"}</button>
      </div>
      {more && (
        <>
          <ul className="now-list">{d.options.map((o) => <li key={o.key}><time style={{ width: 150 }}>{o.label}{o.key === d.recommended ? " (my pick)" : ""}</time><span>{o.what ?? ""}</span></li>)}</ul>
          <input className="input" style={{ width: "100%", marginTop: 8 }} placeholder="Anything to add? Write it, then press your choice" value={note} onChange={(e) => setNote(e.target.value)} />
        </>
      )}
    </div>
  );
}

const SECTIONS: { kinds: MoveKind[]; title: string; hint: string }[] = [
  { kinds: ["call"], title: "Calls", hint: "next seven days" },
  { kinds: ["loom"], title: "Record a Loom", hint: "they said yes" },
  { kinds: ["answer"], title: "Answer", hint: "the ones only you can answer" },
  { kinds: ["follow"], title: "Follow up", hint: "after the Loom" },
  { kinds: ["checkin", "gift"], title: "Check in", hint: "the people who said later" },
  { kinds: ["machine"], title: "The machine needs you", hint: "it could not do these by itself" },
];

/** Shown open under Closest to money: the Looms, calls and answers only he can give. Everything else sits in the "More" fold. */
const TOP: MoveKind[] = ["loom", "call", "answer"];

export function DoNow() {
  const [moves, setMoves] = useState<MovesResult | null>(null);
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [looms, setLooms] = useState<LoomRow[]>([]);
  const [decisions, setDecisions] = useState<{ open: Decision[]; answered: Decision[] }>({ open: [], answered: [] });
  const [warm, setWarm] = useState<WarmRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<Record<string, { text: string; bad?: boolean }>>({});

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const [m, l, dc, wm] = await Promise.all([fetch("/api/moves", { cache: "no-store" }), fetch("/api/ledger", { cache: "no-store" }), fetch("/api/decisions", { cache: "no-store" }), fetch("/api/warm", { cache: "no-store" })]);
      if (wm.ok) setWarm((((await wm.json()) as { items?: WarmRow[] }).items ?? []));
      if (dc.ok) setDecisions((await dc.json()) as { open: Decision[]; answered: Decision[] });
      const md = await m.json().catch(() => ({}));
      if (m.ok) { setMoves(md as MovesResult); setError(null); } else setError((md as { error?: string }).error ?? `HTTP ${m.status}`);
      if (l.ok) setLedger((await l.json()) as Ledger);
      if (m.ok && (md as MovesResult).items.some((i) => i.kind === "loom")) {
        const r = await fetch("/api/looms", { cache: "no-store" });
        if (r.ok) setLooms((((await r.json()) as { record?: LoomRow[] }).record ?? []));
      }
    } catch (e) { setError(e instanceof Error ? e.message : "connection error"); } finally { setBusy(false); }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const onShow = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onShow);
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 2 * 60_000);
    return () => { clearTimeout(first); document.removeEventListener("visibilitychange", onShow); clearInterval(t); };
  }, [load]);

  const run = useCallback(async (key: string, fn: () => Promise<void>, done?: string) => {
    try { await fn(); setNotes((n) => ({ ...n, [key]: { text: done ?? "Done." } })); await load(); }
    catch (e) { setNotes((n) => ({ ...n, [key]: { text: e instanceof Error ? e.message : "It did not work.", bad: true } })); }
  }, [load]);

  const items = moves?.items ?? [];
  const s = ledger?.summary;
  const warmLate = (s?.late ?? []).filter((r) => r.stage === "after" || r.stage === "breakdown" || r.stage === "answer");
  const beatAge = mins(ledger?.beat_at);
  const stopped = Number.isFinite(beatAge) && beatAge > 45;
  const pill = !ledger ? null
    : stopped ? { cls: "bad", text: `The machine stopped ${span(beatAge)} ago` }
    // alive, but its browser is closed: said as it is, never "running" (16 Nov 2026: nothing reopens the browser any more)
    : ledger.browser === false ? { cls: "bad", text: "The machine's browser is closed · nothing is sent or read" }
    : warmLate.length ? { cls: "bad", text: `Late: ${warmLate.slice(0, 2).map((r) => r.name).join(", ")}${warmLate.length > 2 ? ` +${warmLate.length - 2}` : ""}` }
    : (s?.late.length ?? 0) > 0 ? { cls: "warn", text: `Machine running · ${ledger.today.total} sent today · ${s!.late.length} behind schedule` }
    : { cls: "", text: `Machine running · ${ledger.today.total} sent today · nothing late` };
  // 30 Nov 2026 (Adam: "a 5 year old boy should be able to understand everything … only status for the most important things and SUPER clear
  // when something is in his to do list"): every person once. A Loom card is the action for someone who also wrote (Daniel: Loom + Answer), and
  // a check-in for someone already in Closest to money is that row (Brandco twice). The rows far in the future fold into one line.
  const warmIds = new Set((warm ?? []).map((w) => w.id));
  const loomIds = new Set(items.filter((m) => m.kind === "loom").map((m) => m.person_id));
  const shown = items.filter((m) => !(m.kind === "answer" && m.person_id && loomIds.has(m.person_id)) && !((m.kind === "checkin" || m.kind === "gift") && m.person_id && warmIds.has(m.person_id)));
  const warmNow = (warm ?? []).filter((w) => w.now), warmLater = (warm ?? []).filter((w) => !w.now);
  const openDecisions = decisions.open;
  // an answered decision stays one day so he sees it was taken, then it leaves the page
  const recentAnswered = decisions.answered.filter((d) => d.answered_at && Date.now() - Date.parse(d.answered_at) < 24 * 3600_000);
  const yours = shown.filter((m) => TOP.includes(m.kind)).length + warmNow.length + openDecisions.length;
  const rest = shown.filter((m) => !TOP.includes(m.kind));
  const doneNotes = Object.entries(notes).filter(([k]) => !k.startsWith("decide:") && !items.some((m) => `${m.kind}:${m.person_id ?? m.title}` === k));

  return (
    <div className="now">
      <div className="now-head">
        <div>
          <h1 className="page-title">Today</h1>
          <p className="page-sub">{new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}{moves ? ` · ${yours ? `${yours} for you` : "nothing for you right now"}` : ""}</p>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {pill && <Link href="/map" className={`now-pill ${pill.cls}`} title="Open the map: every stage and who is in it"><i />{pill.text}</Link>}
          <button type="button" className="btn small ghost" onClick={() => void load()} disabled={busy} title="Read it again"><RefreshCw className={busy ? "animate-spin" : ""} /></button>
        </div>
      </div>

      {error && !moves && <div className="banner bad"><span>Couldn&apos;t load your list: {error}</span><button type="button" className="btn small" onClick={() => void load()}>Retry</button></div>}
      {!moves && !error && <p className="now-note pulse-soft">Reading what is yours…</p>}

      {doneNotes.map(([k, n]) => <div key={k} className={`now-note ${n.bad ? "bad" : "good"}`} style={{ marginBottom: 10 }}>{n.text}</div>)}

      {moves && !yours && (
        <div className="now-empty"><b>Nothing for you right now.</b>The machine is doing the outreach. A yes, a question only you can answer or a call shows up here.</div>
      )}

      {/* Closest to money (Adam, 26 Nov 2026): the people with a call, after a call, or interested. Last step, next step and when. */}
      {warm && warm.length > 0 && (
        <section className="now-sec">
          <h2>Closest to money <span>{warmNow.length ? `${warmNow.length} need${warmNow.length === 1 ? "s" : ""} you today` : "nothing for you today"}</span></h2>
          <div className="warm-list">
            {warmNow.map((w) => (
              <div key={w.id} className={`warm-row${w.now ? " now" : ""}`}>
                <Link href={w.href ?? `/people/${w.id}`} className="warm-name" title={w.href ? "Open it" : "Open their card"}>{w.name}</Link>
                <span className={`warm-tag t-${w.where.split(" ")[0].toLowerCase()}`}>{w.where}</span>
                <span className="warm-line">{w.line}</span>
                <span className="warm-next"><b>{w.when}:</b> {w.next}</span>
                {w.wrote && (
                  <div className="warm-wrote">
                    <b>{w.name.split(/\s+/)[0]} wrote:</b>
                    {w.wrote.texts.map((t, i) => <span key={i}>“{t}”</span>)}
                    {w.wrote.unread > 0 && <span className="warm-unread">+{w.wrote.unread} not read yet: open the chat{w.wrote.on ? ` on ${w.wrote.on}` : ""}</span>}
                  </div>
                )}
                {w.say && (
                  <div className="warm-say">
                    <span>{w.say}</span>
                    <button type="button" onClick={() => navigator.clipboard?.writeText(w.say!)}>Copy</button>
                    {(w.say_id || w.say_channel) && (
                      <button type="button" title="You sent it yourself: it goes on their record and the row moves on"
                        onClick={() => void run(`warm:${w.id}`, () => w.say_id
                          ? call(`/api/people/${w.id}/talk`, { action: "sent", message_id: w.say_id, body: w.say })
                          : call(`/api/people/${w.id}/talk`, { action: "save", who: "me", text: w.say, channel: w.say_channel }), `Noted: sent to ${w.name}.`)}>I sent it</button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
          {warmLater.length > 0 && (
            <p className="now-note" style={{ margin: "8px 0 0" }}>
              Waiting, nothing to do yet: {warmLater.map((w, i) => <span key={w.id}>{i ? " · " : ""}<Link href={w.href ?? `/people/${w.id}`}>{w.name}</Link>, {w.when.replace(/^In /, "in ").replace(/:$/, "")}</span>)}
            </p>
          )}
        </section>
      )}

      {[...SECTIONS.filter((x) => TOP.some((k) => x.kinds.includes(k))), null].map((sec) => {
        // his decisions sit between what he does and what the machine reports: each is one press
        if (!sec) {
          if (!openDecisions.length && !recentAnswered.length) return null;
          return (
            <section key="decide" className="now-sec">
              <h2>Decide <span>{openDecisions.length ? `${openDecisions.length} · one press each, the blue button is what I would pick` : "answered"}</span></h2>
              {[...openDecisions, ...recentAnswered].map((d) => (
                <div key={d.key}>
                  <DecideCard d={d} run={run} />
                  {notes[`decide:${d.key}`]?.bad && <div className="now-note bad" style={{ margin: "-4px 0 10px 4px" }}>{notes[`decide:${d.key}`].text}</div>}
                </div>
              ))}
            </section>
          );
        }
        const list = shown.filter((m) => sec.kinds.includes(m.kind));
        if (!list.length) return null;
        return (
          <section key={sec.title} className="now-sec">
            <h2>{sec.title} <span>{list.length} · {sec.hint}</span></h2>
            {list.map((m, i) => {
              const key = `${m.kind}:${m.person_id ?? m.title}`;
              return (
                <div key={`${key}:${i}`}>
                  <Card m={m} loom={m.kind === "loom" ? looms.find((l) => l.id === m.person_id) ?? null : null} run={run} />
                  {notes[key] && <div className={`now-note ${notes[key].bad ? "bad" : "good"}`} style={{ margin: "-4px 0 10px 4px" }}>{notes[key].text}</div>}
                </div>
              );
            })}
          </section>
        );
      })}

      {/* closed: what the machine does by itself is not his to read every day (30 Nov 2026) */}
      <details className="now-fold">
      <summary>▸ Show more: {rest.length ? `${rest.length} for later, ` : ""}what the machine did, the numbers</summary>
      {SECTIONS.filter((x) => !TOP.some((k) => x.kinds.includes(k))).map((sec) => {
        const list = rest.filter((m) => sec.kinds.includes(m.kind));
        if (!list.length) return null;
        return (
          <section key={sec.title} className="now-sec">
            <h2>{sec.title} <span>{list.length} · {sec.hint}</span></h2>
            {list.map((m, i) => {
              const key = `${m.kind}:${m.person_id ?? m.title}`;
              return (
                <div key={`${key}:${i}`}>
                  <Card m={m} loom={null} run={run} />
                  {notes[key] && <div className={`now-note ${notes[key].bad ? "bad" : "good"}`} style={{ margin: "-4px 0 10px 4px" }}>{notes[key].text}</div>}
                </div>
              );
            })}
          </section>
        );
      })}
      {ledger && s && (
        <section className="now-sec">
          <h2>The machine <span>what it did today and what it does next</span></h2>
          <div className="now-nums">
            <div className="now-num"><b>{ledger.today.total}</b><small>sent today</small></div>
            <div className="now-num"><b>{ledger.today.first}</b><small>first messages</small></div>
            <div className="now-num"><b>{ledger.today.followups}</b><small>follow-ups</small></div>
            <div className="now-num"><b>{ledger.today.after_loom}</b><small>after a Loom</small></div>
            <div className="now-num"><b style={{ color: warmLate.length ? "var(--bad)" : s.late.length ? "var(--gold)" : "var(--good)" }}>{s.late.length}</b><small>behind schedule</small></div>
          </div>
          {warmLate.length > 0 && (
            <ul className="now-list">
              {warmLate.slice(0, 6).map((r: LedgerRow) => <li key={r.id}><time style={{ color: "var(--bad)" }}>{r.late_h} h late</time><span><Link href={`/people/${r.id}`}>{r.name}</Link> · {r.next}</span></li>)}
            </ul>
          )}
          {s.machine_next.length > 0 && (
            <ul className="now-list">
              {s.machine_next.filter((r) => r.stage !== "making").slice(0, 5).map((r: LedgerRow) => <li key={r.id}><time>{r.due_at && mins(r.due_at) > -20 * 60 && mins(r.due_at) < 20 * 60 ? bali(r.due_at) : r.due_at ? baliDay(r.due_at) : ""}</time><span><Link href={`/people/${r.id}`}>{r.name}</Link> · {r.next}</span></li>)}
            </ul>
          )}
          <div className="now-acts"><Link className="btn small" href="/map">See everyone on the map <ArrowUpRight /></Link></div>
        </section>
      )}

      {ledger && ledger.score.length > 0 && (
        <section className="now-sec">
          <h2>The numbers <span>since the start</span></h2>
          {ledger.score.map((m) => (
            <div key={m.market} style={{ marginBottom: 10 }}>
              <div className="now-note" style={{ margin: "0 0 6px" }}>{m.market === "sv" ? "Swedish" : "English"} · {m.left} left to send to{m.week_messaged ? ` · ${m.week_messaged} messaged this week` : ""}</div>
              <div className="now-nums">
                <div className="now-num"><b>{m.messaged}</b><small>messaged</small></div>
                <div className="now-num"><b>{m.yes}</b><small>said yes</small></div>
                <div className="now-num"><b>{m.looms_out}</b><small>Looms out</small></div>
                <div className="now-num"><b>{m.booked}</b><small>calls booked</small></div>
              </div>
            </div>
          ))}
        </section>
      )}
      </details>
    </div>
  );
}
