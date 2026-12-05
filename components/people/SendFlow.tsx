"use client";

// Send today (4 Nov 2026). Adam: "get the person, see the video, see the message, and then just click for all the platforms … a six year old should be able to do this."
// One person on the screen. Each platform is one button: it copies the words, opens the chat and goes green. Pressing a green one opens it again; Not sent takes the
// green off. Next person when they are all green. The order is ten new videos, then every follow-up due, then extra (lib/send-flow.ts).
// The list is fixed for the day and nobody drops out of it: the person on the screen is a place in it, Back and Next walk it, a finished person stays all
// green (4 Nov 2026 evening, Adam: "have everyone in order and don't change it … I want to be able to go back to the first one, Göran, and then go to Mattias").
// Everything else (contact info, LinkedIn and Who accepted, communities, No video) lives on the Prepare tab, as four numbered steps.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Ban, Check, Copy, Download } from "lucide-react";
import { PageHead, Button, Chip } from "@/components/hub";
import { openIn, type Item, type SaidNo, type State, type Touch } from "@/components/people/SendView";
import { backIn, isFollowup, keyOfItem, placeIn, queueFor, stepOf as stepOfItem, VIDEOS_A_DAY, withLocalStarts } from "@/lib/send-flow";
import { copyWords } from "@/lib/copy-words";

const CONNECTS_A_DAY = 15;
const NOT_A_FIT = ["Sells nothing", "Too small", "Too big", "Wrong niche", "A woman", "Agency / B2B", "Bad clip", "Other"];
type SentRow = { id: string; name: string; company: string | null; step: number; label: string; at: string; channels: { ch: string; label: string; at: string; closed?: boolean; gmail: "seen" | "unseen" | "checking" | null }[] };
type Flow = State & { videosToday?: string[]; autoEmail?: boolean; profiles?: Record<string, string>; looms?: number; sentList?: SentRow[] };
/**
 * Someone whose only touch is an email the sender sends by itself needs nothing from him once he's seen the clip. Each touch says so itself (`auto`):
 * the switch alone hid emails nothing sends (no clip, after the Loom), 7 Nov 2026.
 */
const visible = (d: Flow | null) => (d?.today ?? []).filter((i) => i.touches.some((t) => !t.auto) || (i.review && !i.approved));
/** Never throws: no network reads as a failed save, so every press says so and takes its green back. */
const post = (body: object) => fetch("/api/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => new Response(null, { status: 599 }));

const tile = (green: boolean, off = false): React.CSSProperties => ({
  display: "flex", alignItems: "center", justifyContent: "center", gap: 8, width: "100%", padding: "13px 16px", borderRadius: 12, fontSize: 16, fontWeight: 600, cursor: off ? "default" : "pointer",
  border: `1px solid ${off ? "var(--line-2)" : green ? "var(--good)" : "var(--ember)"}`, background: off ? "transparent" : green ? "var(--good-soft)" : "var(--ember)", color: off ? "var(--muted)" : green ? "var(--good)" : "#fff",
  ...(off ? { textDecoration: "line-through" } : {}),
});

export default function SendFlow({ market = "sv" }: { market?: "sv" | "en" }) {
  const [d, setD] = useState<Flow | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [idx, setIdx] = useState(0);
  const [green, setGreen] = useState<Record<string, boolean>>({});
  const [closedNow, setClosedNow] = useState<Record<string, boolean>>({});
  const [connected, setConnected] = useState<Record<string, boolean>>({});
  const [finished, setFinished] = useState<Set<string>>(new Set());
  const [later, setLater] = useState<string[]>([]);
  const [firstSent, setFirstSent] = useState<Set<string>>(new Set());
  // the cards he pressed a button on today, before the server says so: they keep their place in the ten (10 Nov 2026)
  const [localStarted, setLocalStarted] = useState<Record<string, string>>({});
  const [fileNote, setFileNote] = useState<string | null>(null);
  const [showFit, setShowFit] = useState(false);
  // the words shown in the box when he picked a platform, and whose words are on the clipboard right now
  const [view, setView] = useState<{ key: string; ch: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  // a button saving right now: a second press waits (7 Nov 2026, a double press saved twice). The ref answers at once, the state greys the button
  const [saving, setSaving] = useState<Record<string, boolean>>({});
  const savingNow = useRef(new Set<string>());
  const loadedAt = useRef(0);
  // the newest next() and the person on the screen, for the move-on that fires a moment after the last button
  const nextRef = useRef<(force?: boolean) => void>(() => {});
  const curKey = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/send?market=${market}`);
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { setErr(j.error ?? "Could not load"); return null; }
      loadedAt.current = Date.now();
      setD(j);
      return j as Flow;
    } catch { setErr("Could not load. Check the internet and reload the page."); return null; }
  }, [market]);
  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);
  // back from a card where he answered, said no or booked them (7 Nov 2026): the list catches up, the person on the screen stays. Not more than once a minute:
  // the list is the biggest load in the hub, and every switch between Chrome windows is a focus
  useEffect(() => {
    const f = () => { if (Date.now() - loadedAt.current >= 60_000) void load(); };
    window.addEventListener("focus", f); return () => window.removeEventListener("focus", f);
  }, [load]);

  const videosToday = useMemo(() => new Set([...(d?.videosToday ?? []), ...firstSent]).size, [d?.videosToday, firstSent]);
  const q = useMemo(() => queueFor(withLocalStarts(visible(d), localStarted), videosToday, finished, later), [d, videosToday, finished, later, localStarted]);
  // someone earlier in the list left it (they pressed the button, a reply marked on Looms): the person on the screen stays on the screen
  const place = placeIn(q.queue, curKey.current, idx);
  if (place !== idx) setIdx(place);
  const current = q.queue[place] ?? null;
  // the strip lights the step the person on the screen belongs to
  // the same rule the list is built with, so the strip and the order never disagree (10 Nov 2026: the strip said Extra on the tenth card)
  const stage = current ? stepOfItem(current, q.extraKeys) : q.stage;

  const hk = (i: Item, ch: string) => `${keyOfItem(i)}:${ch}`;
  // his buttons: an email the sender sends by itself is not one of them; an email nothing sends always is (no clip, after the Loom)
  const hand = useMemo(() => current?.touches.filter((t) => !t.auto) ?? [], [current]);
  const auto = !!current && current.touches.some((t) => t.auto);
  const connect = useMemo(() => {
    if (current?.loom) return null;
    if (!current || connected[current.id]) return (current && connected[current.id]) ? d?.connect?.find((c) => c.id === current.id) ?? { id: current.id, href: "" } : null;
    return (d?.connectsToday ?? 0) < CONNECTS_A_DAY ? d?.connect?.find((c) => c.id === current.id) ?? null : null;
  }, [current, connected, d?.connect, d?.connectsToday]);
  const liWaiting = !!current && !current.loom && !!d?.invited?.some((c) => c.id === current.id);
  const liTomorrow = !!current && !current.loom && !connect && !!d?.connect?.some((c) => c.id === current.id);
  const connectsLeft = Math.min(d?.connect?.length ?? 0, Math.max(0, CONNECTS_A_DAY - (d?.connectsToday ?? 0)));
  // green: pressed now, or pressed earlier today (the server says so); shut: couldn't send there (DMs closed)
  const shut = (i: Item, t: Touch) => closedNow[hk(i, t.ch)] ?? !!t.closed;
  const lit = (i: Item, t: Touch) => !shut(i, t) && (green[hk(i, t.ch)] ?? !!t.done);
  // after the Loom one platform is enough: the other button stays there if he wants both
  const allGreen = !!current && (current.loom ? hand.some((t) => lit(current, t)) : hand.every((t) => lit(current, t) || shut(current, t)) && (!connect || !!connected[current.id]));
  const nextTouch = current ? hand.find((t) => !lit(current, t) && !shut(current, t)) ?? hand[0] ?? current.touches[0] : null;
  const shown = (current && view?.key === keyOfItem(current) ? current.touches.find((t) => t.ch === view.ch) : null) ?? nextTouch;

  /**
   * Copy one platform's words, nothing opens and nothing is marked (5 Nov 2026, Adam: "able to choose between the platforms … a button for Facebook, one button for Instagram, so that I
   * can just copy that message super easily"). A chat takes a while to load and the next button overwrites the clipboard, so when the chat is ready he copies its words again from here.
   */
  async function copyFor(t: Touch) {
    if (!current || !t.body) return;
    setErr(null);
    setView({ key: keyOfItem(current), ch: t.ch });
    try { await copyWords(t.body); setCopied(hk(current, t.ch)); } catch { setCopied(null); setErr("Couldn't copy that. Press it again."); }
  }

  async function press(t: Touch) {
    if (!current || shut(current, t)) return;
    const k = hk(current, t.ch), was = lit(current, t), who = current;
    if (savingNow.current.has(k)) return;   // still saving the last press
    savingNow.current.add(k); setSaving((s) => ({ ...s, [k]: true }));
    setErr(null);
    const failed = () => {
      setGreen((g) => ({ ...g, [k]: false }));
      if (who.review) setFirstSent((s) => { const n = new Set(s); n.delete(who.id); return n; });
      setErr("That didn't save. Press it again.");
    };
    try {
      if (t.openOnly) { if (t.href) await openIn(t.href, d?.profiles?.[t.profile]); return; }
      setView(null);
      // WhatsApp opens with the words in it. Everywhere else they go on the clipboard, with a real link for Gmail (lib/copy-words)
      if (t.body && t.ch !== "whatsapp") { try { await copyWords(t.body); setCopied(k); } catch { /* the chat still opens */ } }
      if (t.file && who.clip?.download) {
        const a = document.createElement("a"); a.href = who.clip.download; a.rel = "noreferrer"; document.body.appendChild(a); a.click(); a.remove();
        setFileNote(`The video is downloading. Drop it in the ${t.channel} chat, then paste the words.`);
      } else setFileNote(t.ch === "email" ? (/#all\//.test(t.href ?? "") ? "Their thread is open. Press Reply, then ⌘V: the words land with the link clickable. Then Send." : "Gmail opened with your signature. Press ⌘V: the words land with the link clickable. Then Send.") : null);
      if (t.href) await openIn(t.href, d?.profiles?.[t.profile]);
      if (was) return;   // pressed again: it opens again and stays green
      setGreen((g) => ({ ...g, [k]: true }));
      setLocalStarted((s) => (s[keyOfItem(who)] ? s : { ...s, [keyOfItem(who)]: new Date().toISOString() }));
      if (who.review) setFirstSent((s) => new Set(s).add(who.id));
      // the first press on a new card is the yes to its clip: the card is sent (markSentOn), so an email the sender sends follows by itself.
      // No separate approve here any more: it came after the save and put a sent card back to approved
      const res = await post({ id: who.id, step: who.step, ch: t.ch, action: "sent", body: t.body ?? undefined, by: "adam" });
      if (!res.ok) { failed(); return; }
      // the last button: on to the next person by itself, a moment later so the green is seen (4 Nov 2026: "you can go right away to the next person")
      if (hand.every((x) => x.ch === t.ch || lit(who, x) || shut(who, x)) && (!connect || !!connected[who.id])) {
        const key = keyOfItem(who);
        setTimeout(() => { if (curKey.current === key) nextRef.current(true); }, 700);
      }
    } catch { failed(); }
    finally { savingNow.current.delete(k); setSaving((s) => { const n = { ...s }; delete n[k]; return n; }); }
  }

  async function notSent(t: Touch) {
    if (!current) return;
    const k = hk(current, t.ch);
    const res = await post({ id: current.id, step: current.step, ch: t.ch, action: "undo" });
    if (!res.ok) { setErr("Could not take that back. Try again."); return; }
    const rest = { ...green, [k]: false };
    setGreen(rest);
    if (current.review && !current.touches.some((x) => rest[hk(current, x.ch)] ?? !!x.done)) setFirstSent((s) => { const n = new Set(s); n.delete(current.id); return n; });
    if (current.loom) void load();
  }

  /** No way to message them there (DMs closed): off the card and off their channels from now on. The round goes on with the others. */
  async function cant(t: Touch) {
    if (!current) return;
    const k = hk(current, t.ch);
    const res = await post({ id: current.id, step: current.step, ch: t.ch, action: "cant" });
    if (!res.ok) { setErr("Could not save that. Try again."); return; }
    setClosedNow((c) => ({ ...c, [k]: true })); setGreen((g) => ({ ...g, [k]: false })); setFileNote(null);
    if (hand.every((x) => x.ch === t.ch || lit(current, x) || shut(current, x)) && (!connect || !!connected[current.id])) {
      const key = keyOfItem(current);
      setTimeout(() => { if (curKey.current === key) nextRef.current(true); }, 700);
    }
    void load();
  }
  async function reopen(t: Touch) {
    if (!current) return;
    const res = await post({ id: current.id, step: current.step, ch: t.ch, action: "reopen" });
    if (!res.ok) { setErr("Could not reopen that."); return; }
    setClosedNow((c) => ({ ...c, [hk(current, t.ch)]: false }));
    await load();
  }

  /** They talked before on his old Instagram account: the Instagram button opens that one (it lived on Prepare's full list, gone 7 Nov 2026). */
  async function setOld(on: boolean) {
    if (!current) return;
    const res = await post({ id: current.id, action: "ig_old", on });
    if (!res.ok) { setErr("Could not save that. Try again."); return; }
    await load();
  }

  /** A free trial he doesn't want to join for this person after all: it goes back under Communities, the round goes on with the others. */
  async function notTrial() {
    if (!current) return;
    const res = await post({ id: current.id, action: "co_trial_off" });
    if (!res.ok) { setErr("Could not save that. Try again."); return; }
    await load();
  }

  async function setAuto(on: boolean) {
    const res = await post({ action: "auto_email", on });
    if (!res.ok) { setErr("Could not change that."); return; }
    await load();
  }


  async function pressConnect() {
    if (!current || !connect?.href) return;
    await openIn(connect.href, d?.profiles?.linkedin);
    if (connected[current.id]) return;
    setConnected((c) => ({ ...c, [current.id]: true }));
    const res = await post({ id: current.id, action: "invited" });
    if (!res.ok) { setConnected((c) => ({ ...c, [current.id]: false })); setErr("That one didn't save. Press it again."); }
  }

  async function undoConnect() {
    if (!current) return;
    const res = await post({ id: current.id, action: "uninvite" });
    if (!res.ok) { setErr("Could not take that back. Try again."); return; }
    setConnected((c) => ({ ...c, [current.id]: false }));
  }

  /** On to the next person. Not all green = they come back at the end of the list. */
  function next(force = false) {
    if (!current) return;
    const k = keyOfItem(current);
    const done = force || allGreen;
    curKey.current = null;   // he is moving on: the place he asks for, not the person he was on
   
    // only an email that goes by itself and he's seen the clip: Next is the yes, and it goes by itself
    const onlyEmail = done && !hand.length && current.review && current.touches.some((t) => t.auto) && !current.approved;
    if (onlyEmail) {
      void fetch(`/api/people/${current.id}/value`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "approve" }) });
      setFirstSent((s) => new Set(s).add(current.id));
    }
    setShowFit(false); setFileNote(null);
    if (done) setIdx((i) => i + 1);
    else {
      // skip for now: to the end of the list, and the next person takes this spot
      setLater((l) => [...l.filter((x) => x !== k), k]);
      if (idx >= q.queue.length - 1) setIdx((i) => i + 1);
    }
    void load();
  }

  /** From the Sent today list: that button wasn't really sent. They come back up at once. */
  async function unsend(p: SentRow, ch: string) {
    const res = await post({ id: p.id, step: p.step, ch, action: "undo" });
    if (!res.ok) { setErr("Could not take that back. Try again."); return; }
    const k = `${p.id}:${p.step}`;
    setGreen((g) => ({ ...g, [`${k}:${ch}`]: false }));
    setFinished((s) => { const n = new Set(s); n.delete(k); return n; });
    setLater((l) => l.filter((x) => x !== k));
    const fs = new Set(firstSent); fs.delete(p.id); setFirstSent(fs);
    const j = await load();
    const pos = queueFor(visible(j), new Set([...(j?.videosToday ?? []), ...fs]).size, finished, later).queue.findIndex((x) => keyOfItem(x) === k);
    if (pos >= 0) { curKey.current = null; setIdx(pos); setShowFit(false); setFileNote(null); }
  }

  nextRef.current = next;
  curKey.current = current ? keyOfItem(current) : null;

  // Back stays inside the step he's in (9 Nov 2026: from the first follow-up it jumped to the last first message, in step 1)
  const backTo = backIn(q.queue, place, q.extraKeys);
  function back() {
    if (backTo < 0) return;
    curKey.current = null;
    setIdx(backTo); setShowFit(false); setFileNote(null);
  }

  async function dropPerson(body: () => Promise<Response>) {
    if (!current) return;
    const res = await body();
    if (!res.ok) { setErr("Could not save that."); return; }
    setFinished(new Set(finished).add(keyOfItem(current))); setShowFit(false); setFileNote(null);
    void load();
  }
  const notFit = (why: string) => dropPerson(() => fetch(`/api/people/${current!.id}/value`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "no", plan: { feedback: `Not a fit: ${why}` } }) }));

  /**
   * A press on a step box: to the first person in that step who still has a button to press (6 Nov 2026, Adam: "click the box for follow-ups so that
   * I can actually get there and send the follow-ups that are due today"). All done there = the first one in it. The list keeps its order.
   */
  const stepOf = (i: Item) => stepOfItem(i, q.extraKeys);
  const doneHere = (i: Item) => {
    const ts = i.touches.filter((t) => !t.auto);
    return i.loom ? ts.some((t) => lit(i, t)) : ts.every((t) => lit(i, t) || shut(i, t));
  };
  const firstIn = (key: string) => {
    const open = q.queue.findIndex((i) => stepOf(i) === key && !doneHere(i));
    return open >= 0 ? open : q.queue.findIndex((i) => stepOf(i) === key);
  };
  function goTo(key: string) {
    const pos = firstIn(key);
    if (pos < 0) return;
    curKey.current = null;
    setIdx(pos); setShowFit(false); setFileNote(null);
  }

  const other = market === "en" ? { href: "/people/send", label: "Swedish" } : { href: "/english/send", label: "English" };
  const steps = [
    // the ten count across both lists; with nobody new left on this list it says so, or "7 of 10" reads as three more to send (9 Nov 2026)
    { key: "videos", text: `1. Send ${VIDEOS_A_DAY} videos`, count: `${Math.min(videosToday, VIDEOS_A_DAY)} of ${VIDEOS_A_DAY}${videosToday < VIDEOS_A_DAY && !q.newLeft ? " · nobody new left here" : ""}` },
    { key: "followups", text: "2. Follow-ups", count: `${q.followupsLeft} left` },
    { key: "extra", text: "3. Extra", count: videosToday > VIDEOS_A_DAY ? `${videosToday - VIDEOS_A_DAY} sent` : q.extraLeft ? `${q.extraLeft} more, if you have time` : "if you have time" },
  ];

  return (
    <>
      <PageHead title={market === "en" ? "Send today · English" : "Send today · Swedish"} subtitle={d ? undefined : "Loading…"} />
      {err && <div className="banner bad" style={{ maxWidth: 760, marginBottom: 12 }}>{err}</div>}
      {!!d?.trials?.length && (
        <div className={`banner ${d.trials.some((t) => Date.now() - new Date(t.at).getTime() >= 5 * 86_400_000) ? "bad" : "gold"}`} style={{ maxWidth: 760, marginBottom: 12 }}>
          Leave before you pay: {d.trials.map((t) => `${t.name} (${t.label})`).join(", ")}. <Link href={`${market === "en" ? "/english/prepare" : "/people/prepare"}#communities`} style={{ textDecoration: "underline" }}>Open</Link>
        </div>
      )}
      {(() => {
        // only a no with its own day (no_at): an old one the Mac touched since is not today's
        const fresh = (d?.saidNo ?? []).filter((r) => r.known && Date.now() - new Date(r.at).getTime() < 86_400_000);
        return fresh.length ? <div className="dim" style={{ fontSize: 13, maxWidth: 760, marginBottom: 10 }}>Said no today: {fresh.map((r) => r.name).join(", ")}. No more messages to them. <a href="#said-no" style={{ textDecoration: "underline" }}>See it</a></div> : null;
      })()}
      {!!d?.looms && <div className="banner gold" style={{ maxWidth: 760, marginBottom: 12 }}>{d.looms} waiting for a Loom. <Link href="/looms" style={{ textDecoration: "underline" }}>Open them</Link></div>}
      {d && (connectsLeft > 0 || !!d.invited?.length) && (
        <div className="dim" style={{ fontSize: 13, maxWidth: 760, marginBottom: 10 }}>
          LinkedIn first: {connectsLeft ? `send ${connectsLeft} connects, then screenshot who accepted.` : "screenshot who accepted."} <Link href={`${market === "en" ? "/english/prepare" : "/people/prepare"}#linkedin`} style={{ textDecoration: "underline" }}>Open step 2</Link>
        </div>
      )}
      {d && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, maxWidth: 760, marginBottom: 14 }}>
          {steps.map((s) => {
            const to = firstIn(s.key), can = to >= 0 && to !== place;
            return (
              <div key={s.key} role={can ? "button" : undefined} tabIndex={can ? 0 : undefined} title={can ? `Go to ${s.text.replace(/^\d\.\s*/, "").toLowerCase()}` : undefined}
                onClick={can ? () => goTo(s.key) : undefined}
                onKeyDown={can ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); goTo(s.key); } } : undefined}
                style={{ padding: "10px 12px", borderRadius: 10, border: `1px solid ${stage === s.key ? "var(--ember)" : "var(--line)"}`, background: stage === s.key ? "var(--ember-soft)" : "transparent", opacity: stage === s.key ? 1 : 0.65, cursor: can ? "pointer" : "default" }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>{s.text}{can && <ArrowRight size={12} style={{ display: "inline", marginLeft: 4, verticalAlign: "-1px" }} />}</div>
                <div className="dim" style={{ fontSize: 12 }}>{s.count}{s.key === "followups" && <> · <Link href={market === "en" ? "/english/followups" : "/people/followups"} onClick={(e) => e.stopPropagation()} style={{ textDecoration: "underline" }}>edit the words</Link></>}</div>
              </div>
            );
          })}
        </div>
      )}

      {/* The day's list, in the order it is worked (4 Nov 2026: "just have everyone in order … I want to be able to go back to the first one"). One line a person, press a name to go there,
          so marking "couldn't send" on someone earlier never needs a rule to find them (10 Nov 2026). */}
      {d && q.queue.length > 0 && (
        <div className="card" style={{ padding: "10px 14px", maxWidth: 760, marginBottom: 14, maxHeight: 236, overflowY: "auto" }}>
          <div className="dim" style={{ fontSize: 12, marginBottom: 6 }}>Today, in order · press a name to go there · {place < q.queue.length ? `${place + 1} of ${q.queue.length}` : `${q.queue.length} done`}</div>
          {q.queue.map((i, n) => {
            const here = n === place, skipped = later.includes(keyOfItem(i));
            const ts = i.touches.filter((t) => !t.auto);
            return (
              <button key={keyOfItem(i)} type="button" onClick={() => { curKey.current = null; setIdx(n); setShowFit(false); setFileNote(null); }}
                style={{ all: "unset", boxSizing: "border-box", cursor: "pointer", display: "grid", gridTemplateColumns: "22px minmax(0, 1fr) auto", gap: 8, alignItems: "center", width: "100%", padding: "4px 6px", borderRadius: 8, fontSize: 13, background: here ? "var(--ember-soft)" : "transparent" }}>
                <span className="dim" style={{ fontSize: 11 }}>{n + 1}</span>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: here ? 700 : 500 }}>
                  {i.name}<span className="dim" style={{ fontSize: 11 }}> · {i.catchUp ? "late platform" : isFollowup(i) ? i.label : stepOfItem(i, q.extraKeys) === "extra" ? "extra video" : "video"}{skipped ? " · skipped" : ""}</span>
                </span>
                <span style={{ display: "flex", gap: 8, fontSize: 11 }}>
                  {ts.map((t) => <span key={t.ch} title={`${t.channel}: ${shut(i, t) ? "couldn't send" : lit(i, t) ? "sent" : "not yet"}`} style={{ color: lit(i, t) && !shut(i, t) ? "var(--good)" : "var(--muted)" }}>{shut(i, t) ? "✕" : lit(i, t) ? "✓" : "○"} {t.channel.slice(0, 2)}</span>)}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {d && !current && (
        <div className="card" style={{ padding: 24, maxWidth: 760 }}>
          <b style={{ fontSize: 20 }}>All done on this list.</b>
          {later.length > 0 && <div style={{ marginTop: 10 }}><Button variant="primary" onClick={() => { const pos = q.queue.findIndex((i) => later.includes(keyOfItem(i))); setIdx(pos >= 0 ? pos : 0); }}>Go through the {later.length} you skipped</Button></div>}
          {backTo >= 0 && <div style={{ marginTop: 10 }}><button type="button" onClick={back} style={{ all: "unset", cursor: "pointer", fontSize: 13 }} className="dim"><ArrowLeft size={12} /> Back to the last person</button></div>}
          <div style={{ marginTop: 12 }}><Link className="btn primary" href={other.href}>Go to {other.label} <ArrowRight size={14} /></Link></div>
        </div>
      )}

      {current && (
        <div className="card" style={{ padding: 18, maxWidth: 760 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
            <Link href={`/people/${current.id}`} target="_blank" title="Their card" style={{ fontSize: 22, fontWeight: 700 }}>{current.name}</Link>
            {current.company && <span className="dim" style={{ fontSize: 13 }}>{current.company}</span>}
            <span style={{ flex: 1 }} />
            {current.step > 0 ? <Chip tone={current.loom ? "gold" : "dim"}>{current.label}</Chip> : <b style={{ fontSize: 13, color: "var(--ember-ink)" }}>{current.catchUp ? "Late platform · not one of the ten" : current.label}</b>}
          </div>
          {current.catchUp && <div className="dim" style={{ fontSize: 13, marginTop: 4 }}>They got the first message on their other platforms on an earlier day. This platform opened later, so it sits with the follow-ups and doesn&apos;t count as a new video.</div>}
          {current.step > 0 && (
            <div className="dim" style={{ fontSize: 13, marginTop: 4 }}>
              {current.loom
                ? <>You sent the Loom and page{current.loom.pageSentAt ? ` on ${new Date(current.loom.pageSentAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : ""}.{current.loom.pageUrl && <> <a href={`${current.loom.pageUrl}?preview=1`} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>See their page</a></>}{current.loom.to && <> <b style={{ color: "var(--ember-ink)" }}>This one goes to {current.loom.to}.</b></>}</>
                : "They haven't replied to your first message."}
            </div>
          )}
          {current.clip_note && <div className="banner gold" style={{ margin: "10px 0 0", fontSize: 13 }}>{current.clip_note}</div>}

          <div style={{ display: "flex", gap: 16, marginTop: 14, alignItems: "flex-start", flexWrap: "wrap" }}>
            {current.clip?.url && (
              <video key={current.clip.url} src={current.clip.url} poster={current.clip.poster ?? undefined} controls playsInline preload="metadata"
                style={{ flex: "0 0 auto", width: 220, height: 391, objectFit: "cover", borderRadius: 12, border: "1px solid var(--line)", background: "#000" }} />
            )}
            <div className="stack" style={{ gap: 10, flex: "1 1 280px", minWidth: 0 }}>
              <div style={{ fontSize: 15, whiteSpace: "pre-wrap", background: "var(--bg)", border: "1px solid var(--line)", borderRadius: 12, padding: "12px 14px" }}>
                {current.loom?.wroteBack ? (
                  <>
                    <div className="dim" style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>They wrote back</div>
                    {current.loom.said || <span className="dim">You didn&apos;t note what they said.</span>}
                  </>
                ) : (
                  <>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}>
                      <span className="dim" style={{ fontSize: 12 }}>Copy for</span>
                      {current.touches.filter((t) => t.body && !shut(current, t)).map((t) => {
                        const isCopied = copied === hk(current, t.ch);
                        return (
                          <button key={t.ch} type="button" className="chip" title={`Copy the words for ${t.channel}. Nothing opens, nothing is marked as sent.`} onClick={() => void copyFor(t)}
                            style={{ display: "inline-flex", alignItems: "center", gap: 5, ...(isCopied ? { borderColor: "var(--good)", color: "var(--good)" } : shown?.ch === t.ch ? { borderColor: "var(--ember)" } : {}) }}>
                            {isCopied ? <Check size={12} /> : <Copy size={12} />} {t.channel}
                          </button>
                        );
                      })}
                    </div>
                    {shown && <div className="dim" style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>The words for {shown.channel}</div>}
                    {shown?.subject && <div style={{ fontWeight: 600, marginBottom: 6 }}>{shown.subject}</div>}
                    {shown?.body ?? <span className="dim">No words for this step.</span>}
                  </>
                )}
              </div>
              {/* they wrote back: everything about the answer lives in their conversation (7 Nov 2026), this card only points there */}
              {current.loom?.wroteBack && <Link className="btn primary" href={`/people/${current.id}#talk`} target="_blank" style={{ justifyContent: "center", padding: "12px 16px", fontSize: 15 }}>Open their conversation</Link>}

              {/* a button that would only open the chat to answer (they wrote back) is not shown: the answer starts in their conversation */}
              {hand.filter((t) => !t.openOnly).map((t) => {
                const on = lit(current, t), off = shut(current, t);
                return (
                  <div key={t.ch}>
                    <button type="button" disabled={!t.href || off || !!saving[hk(current, t.ch)]} onClick={() => void press(t)} style={tile(on, off)}>
                      {on && <Check size={18} />}{off && <Ban size={16} />} {t.channel}{t.where ? ` · ${t.where}` : ""}{off ? " · couldn't send" : ""}
                    </button>
                    {on && (
                      <div className="dim" style={{ display: "flex", justifyContent: "center", gap: 14, fontSize: 12, marginTop: 3 }}>
                        <button type="button" onClick={() => void notSent(t)} style={{ all: "unset", cursor: "pointer" }}>Not sent</button>
                        <button type="button" onClick={() => void cant(t)} style={{ all: "unset", cursor: "pointer" }} title="No way to message them there: it comes off their channels for good">Couldn&apos;t send</button>
                      </div>
                    )}
                    {off && <button type="button" onClick={() => void reopen(t)} className="dim" style={{ all: "unset", cursor: "pointer", fontSize: 12, display: "block", textAlign: "center", width: "100%", marginTop: 3 }}>Try again</button>}
                    {t.ch === "instagram" && current.review && !on && !off && (
                      <label className="dim" style={{ display: "flex", gap: 6, justifyContent: "center", alignItems: "center", fontSize: 12, marginTop: 3 }} title="You talked before on your old account, so there is no message request">
                        <input type="checkbox" checked={current.ig_old} onChange={(e) => void setOld(e.target.checked)} /> We talked on my old Instagram
                      </label>
                    )}
                    {t.ch === "other" && !!current.community?.trial && !off && (
                      <div className="dim" style={{ fontSize: 12, textAlign: "center", marginTop: 3 }}>
                        {on ? "Now leave before you pay. It stays on your list until you do." : <>Join the free trial, send, then leave before you pay. <button type="button" onClick={() => void notTrial()} style={{ all: "unset", cursor: "pointer", textDecoration: "underline" }}>Not now</button></>}
                      </div>
                    )}
                  </div>
                );
              })}
              {connect && (
                <div>
                  <button type="button" onClick={() => void pressConnect()} style={tile(!!connected[current.id])}>{connected[current.id] && <Check size={18} />} LinkedIn connect</button>
                  {connected[current.id] && <button type="button" onClick={() => void undoConnect()} className="dim" style={{ all: "unset", cursor: "pointer", fontSize: 12, display: "block", textAlign: "center", width: "100%", marginTop: 3 }}>Not sent</button>}
                </div>
              )}
              {auto && <div className="dim" style={{ fontSize: 13, textAlign: "center" }}>Email goes by itself</div>}
              {liWaiting && <div className="dim" style={{ fontSize: 13, textAlign: "center" }}>LinkedIn comes up here once they accept</div>}
              {current.community?.waiting && <div className="dim" style={{ fontSize: 13, textAlign: "center" }}>{current.community.label}: {current.community.joined ? "waiting to be let in, it comes up here then" : "ask to join first (Prepare), it comes up here once they let you in"}</div>}
              {current.community?.paid && <div className="dim" style={{ fontSize: 13, textAlign: "center" }}>{current.community.label} costs money: not a place to send</div>}
              {liTomorrow && <div className="dim" style={{ fontSize: 13, textAlign: "center" }}>LinkedIn connect tomorrow: today&apos;s {CONNECTS_A_DAY} are used</div>}
              {fileNote && <div style={{ fontSize: 13, display: "flex", gap: 6, alignItems: "center" }}><Download size={13} style={{ flex: "none" }} /> {fileNote}</div>}

              <Button variant={allGreen ? "primary" : "ghost"} onClick={() => next()} style={{ marginTop: 6, justifyContent: "center", padding: "12px 16px", fontSize: 15 }}>
                {allGreen ? <>Next person <ArrowRight size={16} /></> : "Skip for now"}
              </Button>
              <div style={{ display: "flex", gap: 14, justifyContent: "center", fontSize: 12, flexWrap: "wrap" }} className="dim">
                {backTo >= 0 && <button type="button" onClick={back} style={{ all: "unset", cursor: "pointer", display: "inline-flex", gap: 4, alignItems: "center" }}><ArrowLeft size={12} /> Back</button>}
                {/* Send today is the robot: buttons only. Anything they said (an answer, a no, a booking) goes in the conversation box on their card (7 Nov 2026) */}
                {!current.review && !current.loom?.wroteBack && <Link href={`/people/${current.id}#talk`} target="_blank" style={{ textDecoration: "underline" }}>They answered or said no? Open their conversation</Link>}
                {current.review && <button type="button" onClick={() => setShowFit((x) => !x)} style={{ all: "unset", cursor: "pointer" }}>Not a fit</button>}
              </div>
              {showFit && (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "center", fontSize: 12 }}>
                  {NOT_A_FIT.map((why) => <button key={why} type="button" className="chip" onClick={() => void notFit(why)}>{why}</button>)}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {d && (
        <label className="dim" style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13, marginTop: 14, maxWidth: 760 }} title="From your warm mailbox, only to people with a video, 9 to 17 on weekdays where they live. A reply stops it. An email nothing sends, like the ones after the Loom, keeps its button.">
          <input type="checkbox" checked={!!d.autoEmail} onChange={(e) => void setAuto(e.target.checked)} /> Send emails by themselves
        </label>
      )}
      {!!d?.sentList?.length && <SentToday rows={d.sentList} unsend={(r, ch) => void unsend(r, ch)} retry={(r, ch) => void post({ id: r.id, step: r.step, ch, action: "reopen" }).then(() => load())} />}
      {!!d?.saidNo?.length && <SaidNoList rows={d.saidNo} undo={(id) => void post({ id, action: "no_undo" }).then(() => load())} />}
    </>
  );
}

/**
 * Who said no (5 Nov 2026, Adam: "Now someone said no. So what's happening in the system then? … I just saw this by chance"). The Mac takes a no by email off the lists by itself; a no on
 * another platform is marked on the card or in the box on Looms. Undo is there in case the Mac misread one, asking once like Sent today.
 */
function SaidNoList({ rows, undo }: { rows: SaidNo[]; undo: (id: string) => void }) {
  const [ask, setAsk] = useState<string | null>(null);
  return (
    <div id="said-no" className="card" style={{ padding: 16, maxWidth: 760, marginTop: 14 }}>
      <b style={{ fontSize: 16 }}>Said no ({rows.length})</b>
      <div className="dim" style={{ fontSize: 12, margin: "2px 0 10px" }}>They&apos;re off your lists: no more messages on any platform, and their email is blocked. If one is wrong, press Undo.</div>
      {rows.map((r) => (
        <div key={r.id} style={{ display: "grid", gridTemplateColumns: "150px minmax(0, 1fr) 62px 74px", gap: 10, alignItems: "center", minHeight: 36, padding: "5px 0", fontSize: 13, borderTop: "1px solid var(--line)" }}>
          <Link href={`/people/${r.id}`} target="_blank" style={{ fontWeight: 700, fontSize: 14, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{r.name}</Link>
          <span className="dim" title={r.words} style={{ overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>{r.on ? `${r.on}: ` : ""}{r.words || "No words noted"}</span>
          <span className="dim" style={{ fontSize: 12 }}>{new Date(r.at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</span>
          <button type="button" className="chip" style={{ justifyContent: "center" }} onMouseLeave={() => setAsk(null)} onClick={() => { if (ask === r.id) { setAsk(null); undo(r.id); } else setAsk(r.id); }}>{ask === r.id ? "Sure?" : "Undo"}</button>
        </div>
      ))}
    </div>
  );
}

const SENT_ORDER = ["email", "instagram", "linkedin", "facebook", "whatsapp", "x", "other"];

/**
 * Who went out today: one row per person, one column per platform (5 Nov 2026, Adam: "chaos just like the skool community tab was before"). One mark per platform. Pressing a
 * mark asks once before it takes it back, so a slip doesn't pull someone back up the list.
 */
function SentToday({ rows, unsend, retry }: { rows: SentRow[]; unsend: (r: SentRow, ch: string) => void; retry: (r: SentRow, ch: string) => void }) {
  const [ask, setAsk] = useState<string | null>(null);
  const used = SENT_ORDER.filter((ch) => rows.some((r) => r.channels.some((c) => c.ch === ch)));
  const nameOf = (ch: string) => rows.flatMap((r) => r.channels).find((c) => c.ch === ch)?.label ?? ch;
  const missing = rows.filter((r) => r.channels.some((c) => c.gmail === "unseen")).map((r) => r.name);
  const cols = `minmax(0, 1fr) repeat(${used.length}, 72px)`;
  return (
    <div className="card" style={{ padding: 16, maxWidth: 760, marginTop: 14 }}>
      <b style={{ fontSize: 16 }}>Sent today ({rows.length})</b>
      <div className="dim" style={{ fontSize: 12, margin: "2px 0 10px" }}>✓ you pressed it · ✕ couldn&apos;t send. If one didn&apos;t go out, press its ✓ and then Not sent.</div>
      {!!missing.length && <div style={{ fontSize: 13, color: "var(--bad)", marginBottom: 10 }}>Not in your Gmail: {missing.join(", ")}. If it didn&apos;t go out, press the red ! and then Not sent.</div>}
      <div className="dim" style={{ display: "grid", gridTemplateColumns: cols, gap: 4, fontSize: 11, paddingBottom: 5 }}>
        <span />
        {used.map((ch) => <span key={ch} style={{ textAlign: "center" }}>{nameOf(ch)}</span>)}
      </div>
      {rows.map((r) => (
        <div key={`${r.id}:${r.step}`} style={{ display: "grid", gridTemplateColumns: cols, gap: 4, alignItems: "center", minHeight: 34, fontSize: 14, borderTop: "1px solid var(--line)" }}>
          <div style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            <Link href={`/people/${r.id}`} target="_blank" style={{ fontWeight: 700 }}>{r.name}</Link>
            {r.label !== "First message" && <span className="dim" style={{ fontSize: 12 }}> · {r.label}</span>}
          </div>
          {used.map((ch) => {
            const c = r.channels.find((x) => x.ch === ch);
            if (!c) return <span key={ch} />;
            const k = `${r.id}:${r.step}:${ch}`, sure = ask === k;
            const title = c.closed ? "Couldn't send" : c.gmail === "seen" ? "In your Gmail" : c.gmail === "unseen" ? "Nothing in your Gmail" : c.gmail === "checking" ? "Checking your Gmail" : "You pressed it";
            if (sure) return (
              <button key={ch} type="button" onMouseLeave={() => setAsk(null)} onClick={() => { setAsk(null); if (c.closed) retry(r, ch); else unsend(r, ch); }}
                style={{ all: "unset", cursor: "pointer", textAlign: "center", fontSize: 11, fontWeight: 600, border: "1px solid var(--line-2)", borderRadius: 8, padding: "3px 2px" }}>
                {c.closed ? "Try again" : "Not sent"}
              </button>
            );
            return (
              <button key={ch} type="button" title={title} onClick={() => setAsk(k)}
                style={{ all: "unset", cursor: "pointer", textAlign: "center", fontSize: 16, fontWeight: 700, color: c.closed ? "var(--muted)" : c.gmail === "unseen" ? "var(--bad)" : "var(--good)", opacity: c.gmail === "checking" ? 0.55 : 1 }}>
                {c.closed ? "✕" : c.gmail === "unseen" ? "!" : "✓"}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
