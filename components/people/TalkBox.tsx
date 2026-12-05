"use client";

// The conversation box, the one place on a person's card where anything they or he said goes (7 Nov 2026, Adam: "there's one they wrote box and then
// there's what happened. Paste conversation as well … It needs to just be way more simple and functional"). Three kinds, any platform:
//   They wrote → saved, and the Mac says what's going on, what to do and the exact words (lib/talk.ts + lib/worker/talk-jobs.ts)
//   I wrote    → saved as his message (an answer after the Loom: the follow-ups carry on)
//   A note     → a call, a meeting, anything that happened; the Mac files the facts (lib/crm-log.ts)
// Under it, the outcomes: they said no (on that platform), booked a call, want the breakdown (→ Looms). Nothing pasted + the button = "what should I send now?".
// A Dream 100 person who writes before their yes gets the choice right under it: the breakdown (→ Looms), a no, or something else (keep talking).
// Interested, later (11 Nov 2026, Anders: "intresserad … på Nyåret … håll bollen"): a day to get back in touch, no follow-ups until then, the CRM's Later section,
// and the gifts he gives them meanwhile (a story for their event, a clip), each marked sent when it went out.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Check, Clock, Copy, ExternalLink, Gift, MessageSquare, RotateCcw, UserPlus } from "lucide-react";
import { Button, Textarea } from "@/components/hub";
import { copyWords } from "@/lib/copy-words";
import { TALK_CHANNELS, talkLabel, type TalkChannel, type TalkReply, type TalkState } from "@/lib/talk-shared";
import type { PersonDetail } from "@/lib/people";

const ago = (at: string) => {
  const m = Math.round((Date.now() - Date.parse(at)) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
};

/** Where to press send: Gmail with the address and subject (the words go on the clipboard, his signature stays), the chat for the rest. */
function openHref(r: TalkReply, p: PersonDetail): string | null {
  const mail = r.to.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0] ?? p.email ?? null;
  if (r.channel === "email" && mail) {
    if (!r.subject) return `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(`from:${mail} OR to:${mail}`)}`;
    const q = new URLSearchParams({ view: "cm", fs: "1", to: mail, su: r.subject, ...(r.cc && /@/.test(r.cc) ? { cc: r.cc } : {}) });
    return `https://mail.google.com/mail/u/0/?${q.toString()}`;
  }
  const wa = String(p.whatsapp ?? "").replace(/[^\d]/g, "");
  if (r.channel === "whatsapp" && wa) return `https://wa.me/${wa}?text=${encodeURIComponent(r.body)}`;
  if (r.channel === "instagram_dm" && p.instagram_handle) return `https://www.instagram.com/${p.instagram_handle.replace(/^@/, "")}/`;
  if (r.channel === "linkedin_dm" && p.linkedin_url) return p.linkedin_url;
  if (r.channel === "facebook_dm" && p.facebook_url) return p.facebook_url;
  return null;
}

/** A month from now, the default day to get back in touch. */
const inAMonth = () => new Date(Date.now() + 8 * 3600_000 + 30 * 86_400_000).toISOString().slice(0, 10);
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });

type Mode = "them" | "me" | "note";
const MODES: { key: Mode; label: string; hint: string }[] = [
  { key: "them", label: "They wrote", hint: "Paste what they wrote (one message or the whole thread)…" },
  { key: "me", label: "I wrote", hint: "Paste what you sent them…" },
  { key: "note", label: "A note", hint: "A call, a meeting, anything that happened…" },
];

export function TalkBox({ person, onChange }: { person: PersonDetail; onChange: () => void }) {
  const id = person.id;
  const status = person.value_plan?.status ?? null;
  const [talk, setTalk] = useState<TalkState | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [mode, setMode] = useState<Mode>("them");
  const [text, setText] = useState("");
  const [channel, setChannel] = useState<TalkChannel>(person.email ? "email" : "instagram_dm");
  const [caught, setCaught] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState<string | null>(null);
  const [hint, setHint] = useState("");
  const [added, setAdded] = useState<{ id: string; name: string } | null>(null);
  const [tick, setTick] = useState(0);
  // what they wrote, kept after the box empties: the outcomes under it (no, the breakdown) say what they said
  const [lastSaid, setLastSaid] = useState<string | null>(null);
  // a Dream 100 person wrote before the yes: is it the yes?
  const [choose, setChoose] = useState(false);
  // interested, later: the day picker (open) and the gift being typed
  const later = person.value_plan?.later ?? null;
  const [laterPick, setLaterPick] = useState<string | null>(null);
  const [giftText, setGiftText] = useState("");

  const load = useCallback(async () => {
    const res = await fetch(`/api/people/${id}/talk`).catch(() => null);
    if (!res?.ok) { setLoaded(true); return; }
    const j = (await res.json()) as { talk: TalkState | null; pending: { channel: TalkChannel; body: string; at: string } | null };
    setTalk(j.talk);
    // a reply the Mac caught (Gmail) or he marked on Send today: the box opens with it in
    if (j.pending) { setText(j.pending.body); setChannel(j.pending.channel); setCaught(j.pending.at); setMode("them"); }
    setLoaded(true);
  }, [id]);
  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);

  // the Mac is on it: look every few seconds
  const running = talk?.status === "running";
  useEffect(() => {
    if (!running || !talk) return;
    const iv = setInterval(async () => {
      setTick((n) => n + 1);
      const res = await fetch(`/api/people/${id}/talk?order=${talk.order_id}`).catch(() => null);
      if (!res?.ok) return;
      const j = (await res.json()) as { talk: TalkState | null };
      if (j.talk && j.talk.status !== "running") { setTalk(j.talk); setEdits({}); onChange(); }
    }, 3000);
    return () => clearInterval(iv);
  }, [running, talk, id, onChange]);

  async function post(url: string, body: object, method = "POST") {
    const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((j as { error?: string }).error ?? "That didn't work. Try again.");
    return j as Record<string, unknown>;
  }
  const talkPost = (body: object) => post(`/api/people/${id}/talk`, body);
  async function act(fn: () => Promise<void>) {
    setBusy(true); setErr(null); setDone(null);
    try { await fn(); } catch (e) { setErr(e instanceof Error ? e.message : "That didn't work."); } finally { setBusy(false); }
  }
  const startAnswer = (orderId: string, they: TalkState["they"]) => {
    setTalk({ order_id: orderId, status: "running", error: null, at: new Date().toISOString(), they, answer: null });
    setTick(0); setAdded(null); setEdits({});
  };
  const clear = () => { setText(""); setCaught(null); };
  const beforePage = person.dream100 && ["ready", "approved", "sent"].includes(status ?? "");
  // they wrote and it's saved: keep it for the outcomes, and before the yes ask what it is
  const saidIt = (body: string) => { setLastSaid(body); if (beforePage) setChoose(true); };

  // the main button: what it does depends on the kind and on whether anything is pasted
  const main = () => act(async () => {
    const body = text.trim();
    if (mode === "them" && body) {
      const j = await talkPost({ action: "wrote", text: body, channel });
      // "what do you sell?" before the Loom has gone out: no answer is written, it is on Record a Loom (24 Nov 2026)
      if (j.loom) { setDone("On Record a Loom: they asked what you sell, and you answer that in the Loom."); clear(); setLastSaid(body); return; }
      startAnswer(String(j.order_id), { channel, body, at: new Date().toISOString() }); clear(); saidIt(body);
    } else if (mode === "them") {
      const j = await talkPost({ action: "ask" });
      startAnswer(String(j.order_id), null);
    } else if (mode === "me") {
      await talkPost({ action: "save", who: "me", text: body, channel });
      setDone("Saved on their record as what you sent."); clear();
    } else {
      await post("/api/crm/log", { person_id: id, text: body });
      setDone("Saved. Your Mac files the facts from it in a minute."); clear();
    }
    onChange();
  });
  const justSave = () => act(async () => {
    const body = text.trim();
    await talkPost({ action: "save", who: "them", text: body, channel });
    setDone("Saved on their record."); clear(); saidIt(body); onChange();
  });
  const chOf = () => TALK_CHANNELS.find((c) => c.key === channel)?.ch ?? null;
  const said = () => (text.trim() || lastSaid || talk?.they?.body || "").slice(0, 500);
  const saidNo = () => act(async () => {
    if (!window.confirm(`${person.full_name ?? "They"} said no on ${talkLabel(channel)}? They come off every list and get no more messages.`)) return;
    const words = said() || "Not interested";
    // the Dream 100 has its own no (the rounds stop, their email is blocked); anyone else: off the list, their deal lost, the reminders done
    if (person.dream100 && status) await post("/api/send", { id, action: "said_no", channel: chOf(), said: words });
    else await talkPost({ action: "outcome", kind: "no", channel, said: words });
    setDone("Off every list. No more messages to them."); clear(); setChoose(false); onChange();
  });
  /** An assistant or gatekeeper said no (10 Nov 2026): not the person's no. Only this channel closes; the others keep their clock. */
  const assistantNo = () => act(async () => {
    await post("/api/send", { id, action: "gatekeeper_no", channel: chOf(), said: said() || "An assistant declined" });
    setDone(`Noted: an assistant said no on ${talkLabel(channel)}. That channel is closed, the others stay on their clock. The answer to the assistant is a statement, not a goodbye.`); setChoose(false); onChange();
  });
  const booked = () => act(async () => {
    // the Dream 100 card says booked (its follow-ups stop), and for everyone the deal is made, so the Deal panel shows it
    if (person.dream100 && status) await post(`/api/people/${id}/value`, { action: "booked" }, "PATCH");
    await talkPost({ action: "outcome", kind: "booked", channel });
    setDone(person.dream100 ? "Marked as booked. The follow-ups stop, and their deal is on the card." : "Marked as booked. Their deal is on the card."); setChoose(false); onChange();
  });
  // before the page: their answer is the yes, they go to Looms for their Loom
  const wantsIt = () => act(async () => {
    await post("/api/send", { id, action: "replied", channel: chOf() ?? "email", said: (text.trim() || lastSaid || "").slice(0, 2000) });
    setDone("On the Looms tab now: record their Loom."); clear(); setChoose(false); onChange();
  });
  const putLater = (until: string) => act(async () => {
    await talkPost({ action: "later", until, channel, said: said() || null });
    setDone(`In Later until ${dayLabel(until)}: no follow-ups until then, and a reminder that day. Add the gifts you give them meanwhile.`); setLaterPick(null); setChoose(false); onChange();
  });
  const laterBack = () => act(async () => {
    await talkPost({ action: "later_off" });
    setDone("Back from Later. The follow-ups go on from where they were."); onChange();
  });
  const addGift = () => act(async () => {
    await talkPost({ action: "gift", what: giftText });
    setGiftText(""); onChange();
  });
  const giftDone = (index: number, sent: boolean) => act(async () => { await talkPost({ action: "gift_sent", index, sent }); onChange(); });
  // stop waiting for the Mac: the box is free again
  const stop = () => act(async () => {
    const orderId = talk?.order_id;
    await talkPost({ action: "stop" });
    setTalk((t) => (t ? { ...t, status: "failed", error: "Stopped" } : t));
    // the Mac may have finished just before: then its answer shows instead
    const res = orderId ? await fetch(`/api/people/${id}/talk?order=${orderId}`).catch(() => null) : null;
    const j = res?.ok ? ((await res.json()) as { talk: TalkState | null }) : null;
    if (j?.talk && j.talk.status !== "running") setTalk(j.talk);
  });
  const again = (h: string) => act(async () => {
    const j = await talkPost({ action: "again", hint: h });
    setTalk((t) => (t ? { ...t, order_id: String(j.order_id), status: "running", answer: null, error: null } : t));
    setHint(""); setTick(0);
  });
  const words = (r: TalkReply) => edits[r.id ?? ""] ?? r.body;
  async function copy(r: TalkReply) {
    try { await copyWords(words(r)); setCopied(r.id); setTimeout(() => setCopied(null), 1500); } catch { setErr("Couldn't copy. Select the words and copy them."); }
  }
  async function open(r: TalkReply) {
    await copy(r);
    const href = openHref(r, person);
    if (href) window.open(href, "_blank", "noreferrer");
  }
  const sent = (r: TalkReply) => act(async () => {
    if (!r.id) return;
    await talkPost({ action: "sent", message_id: r.id, body: words(r), subject: r.subject });
    setTalk((t) => (t?.answer ? { ...t, answer: { ...t.answer, replies: t.answer.replies.map((x) => (x.id === r.id ? { ...x, body: words(r), sent: true } : x)) } } : t));
    onChange();
  });
  const addPerson = () => act(async () => {
    const np = talk?.answer?.new_person;
    if (!np) return;
    const j = await talkPost({ action: "add_person", name: np.name, email: np.email, role: np.role });
    setAdded({ id: String(j.id), name: np.name });
    onChange();
  });

  if (!loaded) return null;
  const a = talk?.answer;
  const allSent = !!a && a.replies.length > 0 && a.replies.every((r) => r.sent);
  const box: React.CSSProperties = { background: "var(--bg)", border: "1px solid var(--line)", borderRadius: 12, padding: "10px 12px" };
  const empty = !text.trim();
  const mainLabel = busy ? "Saving…" : mode === "them" ? (empty ? "What should I send now?" : "Save and tell me what to answer") : "Save";
  const link: React.CSSProperties = { all: "unset", cursor: "pointer", textDecoration: "underline" };
  // already done: no button to do it again
  const isNo = (person.dream100 && status === "no") || person.tags.includes("rejected");
  const isBooked = (person.dream100 && status === "booked") || person.account?.kind === "client"
    || (person.account?.kind === "prospect" && ["call_booked", "discovery_done", "sales_call_booked", "proposal", "won"].includes(person.account.status));

  return (
    <div className="card" id="talk" style={{ padding: 16 }}>
      <b style={{ fontSize: 16, display: "inline-flex", alignItems: "center", gap: 6 }}><MessageSquare size={15} style={{ display: "inline" }} /> Conversation</b>
      {err && <div className="banner bad" style={{ marginTop: 10 }}>{err}</div>}
      {done && <div className="banner info" style={{ marginTop: 10 }}>{done}</div>}

      {later && (
        <div id="later" style={{ ...box, borderColor: "var(--gold)", marginTop: 12 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 14 }}>
            <Clock size={14} style={{ display: "inline" }} />
            <b>Interested, later</b>
            <span className="dim">· back in touch</span>
            <input type="date" className="input" value={later.until} disabled={busy} onChange={(e) => { if (e.target.value) void putLater(e.target.value); }} style={{ fontSize: 13, padding: "2px 6px", width: "auto", flex: "none" }} />
            <span style={{ flex: 1 }} />
            <button type="button" style={{ ...link, fontSize: 13 }} className="dim" disabled={busy} onClick={() => void laterBack()}>They want to talk now</button>
          </div>
          {later.said && <div className="dim" style={{ fontSize: 13, marginTop: 6, whiteSpace: "pre-wrap" }}>They said: {later.said}</div>}
          <div className="dim" style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: ".06em", marginTop: 10, marginBottom: 4 }}>Gifts until then</div>
          <div className="stack" style={{ gap: 4 }}>
            {(later.gifts ?? []).map((g, i) => (
              <div key={`${g.at}-${i}`} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}>
                <Gift size={13} style={{ display: "inline", flex: "none" }} />
                <span style={{ flex: 1 }}>{g.what}</span>
                {g.sent_at
                  ? <button type="button" style={{ ...link, textDecoration: "none", color: "var(--good)", fontSize: 13 }} title="Not sent after all" disabled={busy} onClick={() => void giftDone(i, false)}><Check size={13} style={{ display: "inline" }} /> Sent {ago(g.sent_at)}</button>
                  : <Button small disabled={busy} onClick={() => void giftDone(i, true)}><Check size={13} /> I sent it</Button>}
              </div>
            ))}
            {!(later.gifts ?? []).length && <div className="dim" style={{ fontSize: 13 }}>Nothing yet. What are they doing right now (an event, a launch)? Make them something for it.</div>}
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
            <input className="input" value={giftText} onChange={(e) => setGiftText(e.target.value)} placeholder="A gift: a story for their event, a clip, a tip…" style={{ flex: "1 1 240px", fontSize: 13 }}
              onKeyDown={(e) => { if (e.key === "Enter" && giftText.trim()) void addGift(); }} />
            <Button small disabled={busy || !giftText.trim()} onClick={() => void addGift()}><Gift size={13} /> Add</Button>
          </div>
        </div>
      )}

      <div className="stack" style={{ gap: 8, marginTop: 12 }}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {MODES.map((m) => <button key={m.key} type="button" className={`chip${mode === m.key ? " on" : ""}`} onClick={() => setMode(m.key)} style={{ fontWeight: 600 }}>{m.label}</button>)}
        </div>
        {mode !== "note" && (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <span className="dim" style={{ fontSize: 12 }}>On</span>
            {TALK_CHANNELS.map((c) => <button key={c.key} type="button" className={`chip${channel === c.key ? " on" : ""}`} onClick={() => setChannel(c.key)}>{c.label}</button>)}
          </div>
        )}
        <Textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder={MODES.find((m) => m.key === mode)!.hint} style={{ fontSize: 14 }} />
        {caught && mode === "them" && <div className="dim" style={{ fontSize: 12 }}>Their answer came in {ago(caught)} and is filled in. Check it, then press the button.</div>}
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          {/* while the Mac writes an answer, only a new "They wrote" waits; "I wrote" and a note can still be saved */}
          <Button variant="primary" disabled={busy || (mode === "them" && running) || (mode !== "them" && empty)} onClick={() => void main()}>{mainLabel}</Button>
          {mode === "them" && !empty && <Button variant="ghost" disabled={busy} onClick={() => void justSave()}>Just save it</Button>}
        </div>
        {choose && beforePage && (
          <div style={{ ...box, borderColor: "var(--gold)" }}>
            <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>{person.first_name ?? person.full_name ?? "They"} wrote back. What is it?</div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Button small variant="primary" disabled={busy} onClick={() => void wantsIt()}>They want the breakdown → Looms</Button>
              <Button small disabled={busy} onClick={() => void saidNo()}>They said no</Button>
              {person.dream100 && <Button small disabled={busy} title="A gatekeeper's no is not the person's no: only this channel closes, email and the rest keep their clock" onClick={() => void assistantNo()}>An assistant said no</Button>}
              <Button small variant="ghost" disabled={busy} onClick={() => setChoose(false)}>Something else, keep talking</Button>
            </div>
          </div>
        )}
        <div className="dim" style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 13 }}>
          {!isNo && <button type="button" style={link} disabled={busy} onClick={() => void saidNo()}>They said no</button>}
          {!isNo && person.dream100 && <button type="button" style={link} disabled={busy} title="Only this channel closes; the person hasn't seen it" onClick={() => void assistantNo()}>An assistant said no</button>}
          {!isBooked && <button type="button" style={link} disabled={busy} onClick={() => void booked()}>Booked a call</button>}
          {!isNo && !isBooked && !later && <button type="button" style={link} disabled={busy} title="Interested, not now: no follow-ups until the day you pick, gifts meanwhile" onClick={() => setLaterPick(laterPick ? null : inAMonth())}>Interested, later</button>}
          {beforePage && !choose && <button type="button" style={link} disabled={busy} onClick={() => void wantsIt()}>They want the breakdown → Looms</button>}
        </div>
        {laterPick && !later && (
          <div style={{ ...box, borderColor: "var(--gold)", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span style={{ fontSize: 14 }}>Get back in touch on</span>
            <input type="date" className="input" value={laterPick} onChange={(e) => setLaterPick(e.target.value)} style={{ fontSize: 13, padding: "2px 6px", width: "auto", flex: "none" }} />
            <Button small variant="primary" disabled={busy || !laterPick} onClick={() => void putLater(laterPick)}>Put them in Later</Button>
            <Button small variant="ghost" disabled={busy} onClick={() => setLaterPick(null)}>Cancel</Button>
          </div>
        )}
      </div>

      {talk && (
        <div className="stack" style={{ gap: 10, marginTop: 16, paddingTop: 14, borderTop: "1px solid var(--line)" }}>
          {talk.they ? (
            <div style={box}>
              <div className="dim" style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: ".06em", marginBottom: 4 }}>They wrote · {talkLabel(talk.they.channel)} · {ago(talk.they.at)}</div>
              <div style={{ fontSize: 14, whiteSpace: "pre-wrap", maxHeight: 160, overflow: "auto" }}>{talk.they.body}</div>
            </div>
          ) : <div className="dim" style={{ fontSize: 12, textTransform: "uppercase", letterSpacing: ".06em" }}>What to send now · {ago(talk.at)}</div>}

          {running && (
            <div className="dim" style={{ fontSize: 14 }}>
              Your Mac is reading everything you&apos;ve sent them… {tick * 3 > 0 ? `${tick * 3} s` : ""}{" "}
              <button type="button" style={{ ...link, fontSize: 13 }} disabled={busy} onClick={() => void stop()}>Stop waiting</button>
              {tick * 3 >= 120 && <div style={{ marginTop: 4 }}>Taking longer than usual. The Mac may be busy or asleep; it picks this up when it&apos;s back.</div>}
            </div>
          )}

          {talk.status === "failed" && (
            <div className={`banner ${talk.error === "Stopped" ? "info" : "bad"}`}>
              {talk.error === "Stopped" ? "You stopped waiting." : <>The Mac couldn&apos;t write it: {talk.error}.</>}{" "}
              <button type="button" className="chip" disabled={busy} onClick={() => void again("Try again.")}>Try again</button>
            </div>
          )}

          {a && (
            <>
              <div style={{ fontSize: 15, fontWeight: 600 }}>{a.situation}</div>
              {a.todo.length > 0 && (
                <ol style={{ margin: 0, paddingLeft: 20, fontSize: 14 }} className="stack">
                  {a.todo.map((t, i) => <li key={i}>{t}</li>)}
                </ol>
              )}
              {a.replies.map((r) => (
                <div key={r.id ?? r.body} style={{ ...box, borderColor: r.sent ? "var(--good)" : "var(--line)" }}>
                  <div className="dim" style={{ fontSize: 12, marginBottom: 6 }}>
                    To <b style={{ color: "var(--ink)" }}>{r.to}</b> · {talkLabel(r.channel)}{r.cc ? <> · CC {r.cc} (add their address in Gmail)</> : null}
                  </div>
                  {r.subject && <div style={{ fontSize: 13, marginBottom: 6 }}><span className="dim">Subject:</span> {r.subject}</div>}
                  <Textarea rows={Math.min(10, Math.max(3, words(r).split("\n").length + 1))} value={words(r)} disabled={r.sent}
                    onChange={(e) => setEdits((x) => ({ ...x, [r.id ?? ""]: e.target.value }))} style={{ fontSize: 14 }} />
                  <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
                    {r.sent ? <span style={{ color: "var(--good)", fontSize: 14, display: "inline-flex", alignItems: "center", gap: 6 }}><Check size={14} style={{ display: "inline" }} /> Sent, on the record</span> : (
                      <>
                        <Button small onClick={() => void copy(r)}>{copied === r.id ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy</>}</Button>
                        {openHref(r, person) && <Button small onClick={() => void open(r)} title="Copies the words and opens it"><ExternalLink size={13} /> Copy and open {talkLabel(r.channel)}</Button>}
                        <Button small variant="primary" disabled={busy} onClick={() => void sent(r)}><Check size={13} /> I sent it</Button>
                      </>
                    )}
                  </div>
                  {!r.sent && r.channel === "email" && <div className="dim" style={{ fontSize: 12, marginTop: 6 }}>{r.subject ? "Gmail opens with the address and subject. Press ⌘V in the body, then Send." : "Gmail opens on your emails with them. Open the thread, Reply, ⌘V, Send."}</div>}
                </div>
              ))}
              {a.replies.length === 0 && <div className="dim" style={{ fontSize: 14 }}>Nothing to send right now.</div>}

              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {a.new_person && (added
                  ? <Link className="btn small" href={`/people/${added.id}`}>Open {added.name}&apos;s card</Link>
                  : <Button small disabled={busy} onClick={() => void addPerson()}><UserPlus size={13} /> Add {a.new_person.name} as a person</Button>)}
                {a.status === "booked" && !isBooked && <Button small disabled={busy} onClick={() => void booked()}>Mark as booked</Button>}
                {a.status === "not_interested" && !isNo && <Button small disabled={busy} onClick={() => void saidNo()}>They said no: take them off the list</Button>}
                {a.status === "later" && !later && !isNo && !isBooked && <Button small disabled={busy} onClick={() => void putLater(a.later_until && /^\d{4}-\d{2}-\d{2}$/.test(a.later_until) ? a.later_until : inAMonth())}><Clock size={13} /> Put them in Later: back in touch {dayLabel(a.later_until && /^\d{4}-\d{2}-\d{2}$/.test(a.later_until) ? a.later_until : inAMonth())}</Button>}
              </div>

              {!allSent && (
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <input className="input" value={hint} onChange={(e) => setHint(e.target.value)} placeholder="Change it: shorter, in English, don't mention the call…" style={{ flex: "1 1 260px", fontSize: 13 }}
                    onKeyDown={(e) => { if (e.key === "Enter" && hint.trim()) void again(hint); }} />
                  <Button small disabled={busy || !hint.trim()} onClick={() => void again(hint)}><RotateCcw size={13} /> Write it again</Button>
                </div>
              )}
              {allSent && <div className="dim" style={{ fontSize: 13 }}>Done. When they answer, paste it in the box above.</div>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
