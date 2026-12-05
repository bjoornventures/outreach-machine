"use client";

// /people/prepare + /english/prepare: four numbered steps before sending (7 Nov 2026): 1 contact info, 2 LinkedIn (connects and Who accepted), 3 communities,
// 4 No video. Sending itself is Send today only (components/people/SendFlow.tsx). Born as Send today (30 Oct 2026).
// The types of Send today's list (GET /api/send) live here too: SendFlow, GoView and lib/send-flow read them.

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, Check } from "lucide-react";
import { PageHead, Button, Chip } from "@/components/hub";
import WhoAccepted from "@/components/people/WhoAccepted";
import { canAsk, unsureLink } from "@/lib/contact-gaps";

export interface Touch {
  ch: string; channel: string; where: string | null; subject: string | null; body: string | null; href: string | null; to: string[] | null;
  file: boolean; auto: boolean; profile: string;
  /** pressed today already (the card stays in the day's list, all green, so he can go back): when, and for email whether the Mac saw it in his Gmail */
  done?: boolean; at?: string | null; gmail?: "seen" | "unseen" | "checking" | null;
  /** "Couldn't send": closed for messages, greyed on the card, off their channels from now on */
  closed?: boolean;
  /** they wrote back: the button opens the chat so he can answer, no words are copied and nothing is marked */
  openOnly?: boolean;
}
/** One person, one round: every platform they are on, the same day (2 Nov 2026). */
export interface Item {
  id: string; name: string; company: string | null; lang: "sv" | "en"; step: number; label: string; touches: Touch[];
  /** a follow-up after the Loom, not to the first message: one press is the follow-up sent; wroteBack = his answer comes first */
  loom?: { wroteBack: boolean; said: string | null; on: string | null; pageUrl: string | null; pageSentAt: string | null; to?: string | null };
  /** the first button he pressed today on this round: the day's list keeps him in that order (4 Nov 2026) */
  startedAt?: string | null;
  /** a first message on a platform that opened after the round went out (LinkedIn accepted later): not a new video, it waits with the follow-ups */
  catchUp?: boolean;
  /** their community: waiting = he has to be let in before it is a place to send; paid = never */
  community?: { label: string; waiting: boolean; paid: boolean; joined: boolean; trial?: boolean } | null;
  clip: { url: string | null; poster: string | null; download: string | null } | null;
  clipAt?: string | null; newPerson?: boolean; have: Need["have"]; source: string | null; review: boolean; approved?: boolean; ig_old: boolean; clip_note?: string | null; hook: string | null; sells: string | null; leak: string | null; overdue: boolean;
}
export type Li = { id: string; name: string; company?: string | null; href: string; at?: string; have?: string[]; card?: Need["have"] };
export type Co = { id: string; name: string; label: string; full?: string; href: string; joined: string | null; state: "ask" | "waiting" | "trial" | "paid"; paidByHand?: boolean };
export type Trial = { id: string; name: string; label: string; href: string; at: string };
export type Need = {
  id: string; name: string; company: string | null; held: boolean; hold: string[]; flag: string[]; tried: string[]; guessed: string[]; smtp: string | null;
  unsure: { channel: string; value: string; why?: string }[];
  have: {
    email: string[]; instagram: string | null; linkedin: string | null; whatsapp: string | null; facebook: string | null; website: string | null;
    youtube: string | null; tiktok: string | null; x: string | null; community: { label: string; url: string } | null;
  };
  /** only what is still missing, each with where to look */
  look: { label: string; href: string; ch?: string }[];
};
export type NoVid = { id: string; name: string; company: string | null; why: string };
export type Yes = { id: string; name: string; company: string | null; ask: string | null; reply: string | null; replyOn: string | null; whatsapp: string | null; hasLoom: boolean; ready: boolean; pageUrl: string | null; sendHref: string | null };
export type CheckIn = { id: string; name: string; company: string | null; href: string | null; text: string };
/** known: `at` is when they said no (no_at); without it `at` is only the last change on the card, so it never counts as today's */
export type SaidNo = { id: string; name: string; at: string; known?: boolean; on: string | null; words: string };
export type State = { looms?: number; saidNo?: SaidNo[]; communities?: Co[]; trials?: Trial[]; lastAccepted?: { name: string; at: string } | null; sentToday?: Record<string, number>; connectsToday?: number; today: Item[]; connect: Li[]; invited: Li[]; contact: Li[]; needs: Need[]; noVideo: NoVid[]; yes: Yes[]; checkins: CheckIn[]; later: number; waiting: number; finished: number; profiles: Record<string, string>; autoEmail: boolean };

/**
 * Open a link in the Chrome profile set for its channel (Instagram in "Personal Brand"…): the Mac worker does it
 * (app/api/local/chrome). Without a profile, or when the worker is not reachable, the link opens here.
 */
/** The Loom link is saved: the Mac starts on the steps now instead of at its next tick. Asleep or away, the tick still does it. */
export function startStepsNow() {
  void fetch("http://127.0.0.1:3007/api/local/steps", { method: "POST" }).catch(() => {});
}

export async function openIn(url: string, profile?: string) {
  if (profile) {
    try {
      const r = await fetch("http://127.0.0.1:3007/api/local/chrome", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url, profile }) });
      if (r.ok) return;
    } catch { /* worker asleep: open it here */ }
  }
  window.open(url, "_blank", "noopener");
}

/**
 * Prepare (7 Nov 2026, Adam: "preparing as well needs to be done in a good, clear sequence … a five-year-old should be able to do this without even having looked
 * at the page before"). Four numbered steps, top to bottom, each with one line on what to do and "Nothing to do" when it's empty. Sending is Send today only:
 * the clip review that was here was the same look as the first press there, and the full list was a second way to send.
 */
export default function SendView({ market = "sv" }: { market?: "sv" | "en" }) {
  const [d, setD] = useState<State | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/send?market=${market}`);
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { setErr((j as { error?: string }).error ?? "Could not load"); return; }
      setD(j as State);
    } catch { setErr("Could not load. Check the internet and reload the page."); }
  }, [market]);
  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);
  // a link to one step (#linkedin from Send today, #contact from Today, #novideo from the Pipeline, an old ?tab=novideo link): the page scrolls there once the list is in
  const landed = useRef(false);
  useEffect(() => {
    if (!d || landed.current) return;
    landed.current = true;
    const id = window.location.hash.slice(1) || (new URLSearchParams(window.location.search).get("tab") === "novideo" ? "novideo" : "");
    if (id) setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: "start" }), 0);
  }, [d]);

  const needs = d?.needs ?? [];
  const contactLeft = needs.filter((n) => n.held || n.hold.length || !n.have.email.length).length;
  const liLeft = (d?.connect.length ?? 0) + (d?.invited.length ?? 0) + (d?.contact?.length ?? 0);
  // the number is what needs him (leave a trial, ask, waiting to be let in); a free trial or a paid one is listed, nothing to press
  const coAny = (d?.communities?.length ?? 0) + (d?.trials?.length ?? 0);
  const coLeft = (d?.communities ?? []).filter((c) => c.state === "ask" || c.state === "waiting").length + (d?.trials?.length ?? 0);
  const noVideo = d?.noVideo ?? [];
  const send = market === "en" ? "/english/send" : "/people/send";
  const count = (n: number) => (d && n ? ` (${n})` : "");
  return (
    <>
      <PageHead title={market === "en" ? "Prepare · English" : "Prepare · Swedish"}
        subtitle={d ? "Four steps, top to bottom. Then send on Send today." : "Loading…"}
        actions={<Link className="btn" href="/processes/client-acquisition">Change the messages</Link>} />
      {err && <div className="banner error" style={{ maxWidth: 820 }} onClick={() => setErr(null)}>{err}</div>}

      <Step n={1} id="contact" title={`Contact info${count(contactLeft)}`} line="Find what's missing for each person. Paste it in their box and press Save.">
        {!d ? <Waiting /> : <ContactNeeded needs={needs} reload={load} profiles={d.profiles ?? {}} />}
      </Step>

      <Step n={2} id="linkedin" title={`LinkedIn${count(liLeft)}`} line="Press Connect on each person, with no note. Then screenshot your newest connections below: the ones who accepted come up on Send today. Someone who accepted: open their contact info and paste what's new.">
        {!d ? <Waiting /> : !liLeft ? <Nothing /> : (
          <>
            <LinkedIn connect={d.connect} connectsToday={d.connectsToday ?? 0} invited={d.invited} contact={d.contact ?? []} profile={d.profiles?.linkedin} profiles={d.profiles ?? {}} reload={load} />
            {/* who accepted, from a screenshot of his newest connections (31 Oct 2026): no clicking through every invite */}
            {(d.invited.length > 0 || d.connect.length > 0) && <div style={{ marginTop: 14 }}><WhoAccepted onDone={load} last={d.lastAccepted} oldestInvite={d.invited.map((c) => c.at).filter((x): x is string => !!x).sort()[0] ?? null} profile={d.profiles?.linkedin} /></div>}
          </>
        )}
      </Step>

      <Step n={3} id="communities" title={`Communities${count(coLeft)}`} line="Open their community and ask to join. Then press what happened.">
        {!d ? <Waiting /> : !coAny ? <Nothing /> : <Communities people={d.communities ?? []} trials={d.trials ?? []} profiles={d.profiles ?? {}} reload={load} />}
      </Step>

      <Step n={4} id="novideo" title={`No video${count(noVideo.length)}`} line="No video could be made for these people. Paste a YouTube link to cut one from, send without a video, or remove them.">
        {!d ? <Waiting /> : !noVideo.length ? <Nothing /> : <NoVideo people={noVideo} reload={load} />}
      </Step>

      {d && <div style={{ maxWidth: 820 }}><Link className="btn primary" href={send}>Done. Go to Send today <ArrowRight size={14} /></Link></div>}
    </>
  );
}

/** One numbered step: what to do in one line, then the people. */
function Step({ n, id, title, line, children }: { n: number; id: string; title: string; line: string; children: React.ReactNode }) {
  return (
    <section id={id} className="card" style={{ padding: 16, maxWidth: 820, marginBottom: 14, scrollMarginTop: 16 }}>
      <b style={{ fontSize: 17 }}>{n}. {title}</b>
      <div className="dim" style={{ fontSize: 13, margin: "2px 0 12px" }}>{line}</div>
      {children}
    </section>
  );
}
const Nothing = ({ children }: { children?: React.ReactNode }) => (
  <div style={{ fontSize: 14, display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}><Check size={14} style={{ color: "var(--good)", flex: "none" }} /> <span>Nothing to do{children ? "." : ""}</span>{children}</div>
);
const Waiting = () => <div className="dim" style={{ fontSize: 13 }}>Loading…</div>;

/**
 * Their community (Skool, Discord…), like a LinkedIn connect: ask to join, then it is a place to send once they let him in. A paid one has no way in
 * (4 Nov 2026, Gustav Marsh: "a $50 per month school community that I can't join … it should be like LinkedIn").
 */
/**
 * Their communities (5 Nov 2026, Adam: "The school community one is chaos … make it super simple, easy to view so that a five-year-old could do this"). One list per step, every
 * row the same, the next thing to press filled in. A free trial comes up on Send today: he joins when he sends, and it stays under Leave before you pay until he has left.
 */
function Communities({ people, trials, profiles, reload }: { people: Co[]; trials: Trial[]; profiles: Record<string, string>; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  // the page takes seconds to reload: a row moves the moment it's pressed
  const [moved, setMoved] = useState<Record<string, Co["state"] | "gone">>({});
  const act = async (id: string, action: string, to: Co["state"] | "gone") => {
    setBusy(id);
    const before = moved[id];
    setMoved((m) => ({ ...m, [id]: to }));
    try {
      const r = await fetch("/api/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, action }) });
      if (!r.ok) setMoved((m) => { const n = { ...m }; if (before) n[id] = before; else delete n[id]; return n; });
      await reload();
    } finally { setBusy(null); }
  };
  const stateOf = (p: Co) => moved[p.id] ?? p.state;
  const day = (at: string) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const ago = (at: string) => Math.floor((Date.now() - new Date(at).getTime()) / 86_400_000);
  const Row = ({ id, name, label, href, title, note, late, children }: { id: string; name: string; label: string; href: string; title?: string; note?: React.ReactNode; late?: boolean; children: React.ReactNode }) => (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 96px 150px 224px", gap: 10, alignItems: "center", fontSize: 14, padding: "7px 0", borderTop: "1px solid var(--line)" }}>
      <Link href={`/people/${id}`} target="_blank" style={{ fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{name}</Link>
      <button type="button" className="chip" title={title} style={{ justifyContent: "center" }} onClick={() => void openIn(href, profiles.other)}>{label} <ArrowUpRight size={11} /></button>
      <span className={late ? undefined : "dim"} style={{ fontSize: 12, ...(late ? { color: "var(--bad)", fontWeight: 600 } : {}) }}>{note}</span>
      <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>{children}</div>
    </div>
  );
  const Head = ({ title, n, tip, bad }: { title: string; n: number; tip: string; bad?: boolean }) => (
    <div style={{ marginTop: 6 }}>
      <div style={{ fontSize: 14, fontWeight: 700, ...(bad ? { color: "var(--bad)" } : {}) }}>{title} ({n})</div>
      <div className="dim" style={{ fontSize: 12, margin: "2px 0 6px" }}>{tip}</div>
    </div>
  );
  const dead = (id: string) => busy === id;
  const leave = trials.filter((t) => moved[t.id] !== "gone");
  const ask = people.filter((p) => stateOf(p) === "ask");
  const waiting = people.filter((p) => stateOf(p) === "waiting");
  const trial = people.filter((p) => stateOf(p) === "trial");
  const paid = people.filter((p) => stateOf(p) === "paid");
  const Trial_ = ({ p }: { p: Co }) => <Button small disabled={dead(p.id)} onClick={() => void act(p.id, "co_trial", "trial")}>Free trial</Button>;
  const Paid_ = ({ p }: { p: Co }) => <Button small variant="ghost" disabled={dead(p.id)} onClick={() => void act(p.id, "co_paid", "paid")}>Paid</Button>;
  return (
    <div className="stack" style={{ gap: 8 }}>
      {!leave.length && !ask.length && !waiting.length && !trial.length && <Nothing />}
      {!!leave.length && (
        <>
          <Head title="Leave before you pay" n={leave.length} bad tip="You joined these free trials. Leave them, then press I left." />
          {leave.map((t) => (
            <Row key={t.id} id={t.id} name={t.name} label={t.label} href={t.href} late={ago(t.at) >= 5} note={ago(t.at) ? `joined ${day(t.at)}, ${ago(t.at)} ${ago(t.at) === 1 ? "day" : "days"} ago` : "joined today"}>
              <Button small variant="primary" disabled={dead(t.id)} onClick={() => void act(t.id, "co_left", "gone")}>I left</Button>
            </Row>
          ))}
        </>
      )}
      {!!ask.length && (
        <>
          <Head title="Ask to join" n={ask.length} tip="Open it and ask to join. Then press what you found." />
          {ask.map((p) => (
            <Row key={p.id} id={p.id} name={p.name} label={p.label} href={p.href} title={p.full}>
              <Button small variant="primary" disabled={dead(p.id)} onClick={() => void act(p.id, "co_join", "waiting")}>I asked</Button>
              <Trial_ p={p} /><Paid_ p={p} />
            </Row>
          ))}
        </>
      )}
      {!!waiting.length && (
        <>
          <Head title="Waiting for them" n={waiting.length} tip="You asked. Press when they let you in." />
          {waiting.map((p) => (
            <Row key={p.id} id={p.id} name={p.name} label={p.label} href={p.href} title={p.full} note={p.joined ? `asked ${day(p.joined)}` : "asked today"}>
              <Button small variant="primary" disabled={dead(p.id)} onClick={() => void act(p.id, "co_accepted", "gone")}>They let me in</Button>
              <Trial_ p={p} /><Paid_ p={p} />
            </Row>
          ))}
        </>
      )}
      {!!trial.length && (
        <>
          <Head title="Free trial" n={trial.length} tip="Nothing to do now. It comes up on Send today: join the trial, send, then leave before you pay." />
          {trial.map((p) => (
            <Row key={p.id} id={p.id} name={p.name} label={p.label} href={p.href} title={p.full}>
              <Button small variant="ghost" disabled={dead(p.id)} onClick={() => void act(p.id, "co_trial_off", p.joined ? "waiting" : "ask")}>Not a free trial</Button>
            </Row>
          ))}
        </>
      )}
      {!!paid.length && (
        <details style={{ marginTop: 14 }}>
          <summary className="dim" style={{ fontSize: 13, cursor: "pointer" }}>Paid, no way in ({paid.length})</summary>
          <div style={{ marginTop: 6 }}>
            {paid.map((p) => (
              <Row key={p.id} id={p.id} name={p.name} label={p.label} href={p.href} title={p.full}>
                <Trial_ p={p} />
                {(p.paidByHand || moved[p.id] === "paid") && <Button small variant="ghost" disabled={dead(p.id)} onClick={() => void act(p.id, "co_undo", "ask")}>Not paid</Button>}
              </Row>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

/**
 * No video could be made (2 Nov 2026, Adam: "flagged or put in another tab … so that I know why and I can handle them
 * later"). The reason, then three ways out: cut from a video he picks, send the words without one, or take them off the board.
 */
function NoVideo({ people, reload }: { people: NoVid[]; reload: () => Promise<void> }) {
  const [link, setLink] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const act = async (p: NoVid, body: Record<string, unknown>, done: string) => {
    setBusy(p.id);
    try {
      const r = await fetch("/api/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: p.id, ...body }) });
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      setNote(r.ok ? `${p.name}: ${done}` : `${p.name}: ${j.error ?? "could not save"}`);
      if (r.ok) await reload();
    } finally { setBusy(null); }
  };
  return (
    <div className="stack" style={{ gap: 10 }}>
      {note && <div style={{ fontSize: 13, display: "flex", gap: 6, alignItems: "center" }}><Check size={13} style={{ flex: "none" }} /> {note}</div>}
      {people.map((p) => (
        <div key={p.id} className="stack" style={{ gap: 8, borderTop: "1px solid var(--line)", paddingTop: 10 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
            <Link href={`/people/${p.id}`} style={{ fontWeight: 700 }} title="Their page">{p.name}</Link>
            {p.company && <span className="dim" style={{ fontSize: 13 }}>{p.company}</span>}
          </div>
          <div style={{ fontSize: 14 }}>{p.why}</div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <input className="input" style={{ flex: "1 1 260px", fontSize: 13 }} placeholder="YouTube link to cut the clip from" value={link[p.id] ?? ""} onChange={(e) => setLink((x) => ({ ...x, [p.id]: e.target.value }))} />
            <Button small variant="primary" disabled={busy === p.id || !link[p.id]?.trim()} onClick={() => void act(p, { action: "use_video", video: link[p.id] }, "the Mac is cutting the clip from that video.")}>Make the clip</Button>
            <Button small variant="ghost" disabled={busy === p.id} onClick={() => void act(p, { action: "no_video_ok" }, "back on the list, without a video.")}>Send without a video</Button>
            <Button small variant="ghost" disabled={busy === p.id} onClick={() => void act(p, { action: "remove" }, "removed from the board.")}>Remove</Button>
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * LinkedIn is not a send channel until they accept (Adam, 30 Oct): "as soon as we have one person in the CRM, we need
 * to send a LinkedIn connection to them." Connect with no note; tick Accepted when they do, and LinkedIn joins their
 * rotation from the next touch.
 */
function LinkedIn({ connect, connectsToday, invited, contact, profile, profiles, reload }: { connect: Li[]; connectsToday: number; invited: Li[]; contact: Li[]; profile?: string; profiles: Record<string, string>; reload: () => Promise<void> }) {
  const [state, setState] = useState<Record<string, string>>({});
  const [paste, setPaste] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const saveContact = async (c: Li, text: string) => {
    const r = await fetch("/api/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: c.id, action: "contact", text }) });
    const j = (await r.json().catch(() => ({}))) as { saved?: string[]; unread?: boolean; error?: string };
    // the row only leaves once it is really on the card: a failed or unreadable paste stays in its box
    if (!r.ok || j.unread) { setState((x) => ({ ...x, [c.id]: `retry:${j.unread ? "Nothing I could read in that. Paste an email, a website or a number." : j.error ?? "Could not save. Try again."}` })); return; }
    setState((x) => ({ ...x, [c.id]: `contact:${c.name} (${j.saved?.length ? j.saved.join(", ") : text.trim() ? "already on the card" : "nothing there"})` }));
  };
  const act = async (c: Li, action: "invited" | "uninvite") => {
    setMsg(null);
    const r = await fetch("/api/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: c.id, action }) }).catch(() => null);
    // it stays on the list until it's really saved, or he'd think the connect was counted
    if (!r?.ok) { const j = (await r?.json().catch(() => ({})) ?? {}) as { error?: string }; setMsg(`${c.name}: that didn't save${j.error ? ` (${j.error})` : ""}. Press Connect again.`); return; }
    setState((x) => ({ ...x, [c.id]: action }));
    await reload();   // the person shows up under Invited / Accepted at once
  };
  // his LinkedIn has been restricted 6 times: 15 a day, and the rest come up tomorrow (4 Nov 2026)
  const waitingToConnect = connect.filter((c) => state[c.id] !== "invited");
  const toConnect = waitingToConnect.slice(0, Math.max(0, 15 - connectsToday));
  const toRead = contact.filter((c) => !state[c.id]?.startsWith("contact:"));
  if (!connect.length && !invited.length && !contact.length) return <Nothing />;
  const days = (at?: string) => (at ? Math.max(0, Math.floor((Date.now() - new Date(at).getTime()) / 86_400_000)) : 0);
  return (
    <div>
      <div style={{ fontSize: 13 }}>
        {connectsToday} of 15 connects sent today{waitingToConnect.length > toConnect.length ? `. ${waitingToConnect.length - toConnect.length} more come up tomorrow` : ""}.
        {!toConnect.length && !!waitingToConnect.length && " That's today's 15."}
      </div>
      {msg && <div style={{ fontSize: 13, color: "var(--bad)", marginTop: 6 }}>{msg}</div>}
      {toConnect.length > 0 && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 10 }}>
          {toConnect.map((c) => (
            <Button key={c.id} small onClick={() => { void openIn(c.href, profile); void act(c, "invited"); }} title={c.company ?? undefined}>
              Connect · {c.name} <ArrowUpRight size={12} />
            </Button>
          ))}
        </div>
      )}
      {toRead.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <div className="label-sm" style={{ marginBottom: 6 }}>Accepted: open their contact info, paste anything new</div>
          <div className="stack" style={{ gap: 6 }}>
            {toRead.map((c) => (
              <div key={c.id} className="stack" style={{ gap: 4 }}>
                <div style={{ display: "flex", gap: 6, alignItems: "flex-start", flexWrap: "wrap" }}>
                  <Button small onClick={() => void openIn(c.href, profile)}>Contact info · {c.name} <ArrowUpRight size={12} /></Button>
                  <textarea className="input" rows={2} style={{ flex: "1 1 240px", fontSize: 13 }} placeholder="paste anything: email, website, number, Instagram or Facebook link" value={paste[c.id] ?? ""}
                    onChange={(e) => setPaste((x) => ({ ...x, [c.id]: e.target.value }))} />
                  <Button small variant="primary" disabled={!paste[c.id]?.trim()} onClick={() => void saveContact(c, paste[c.id] ?? "")}>Save</Button>
                  <Button small variant="ghost" onClick={() => void saveContact(c, "")}>Nothing there</Button>
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  {c.card ? <Have have={c.card} profiles={profiles} /> : !!c.have?.length && <div className="dim" style={{ fontSize: 12 }}>On the card: {c.have.join(" · ")}</div>}
                  <Link className="chip" href={`/people/${c.id}`} target="_blank" style={{ fontSize: 13 }}>Open their card <ArrowUpRight size={11} /></Link>
                </div>
                {state[c.id]?.startsWith("retry:") && <div style={{ fontSize: 12 }}>{state[c.id].slice(6)}</div>}
              </div>
            ))}
          </div>
        </div>
      )}
      {/* who accepted comes from the screenshots below now (3 Nov 2026), so no ticking here: this only keeps the list of who he has invited */}
      {invited.length > 0 && (
        <details style={{ marginTop: 12, fontSize: 13 }}>
          <summary className="dim" style={{ cursor: "pointer" }}>{invited.length} invited, not accepted yet</summary>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
            {invited.map((c) => (
              <a key={c.id} className="chip" href={c.href} target="_blank" rel="noreferrer">{c.name} <span className="dim">{days(c.at)}d</span></a>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

/**
 * Contact info before the clip (30 Oct 2026). Adam: "we need all of their information, contact information, before
 * creating the value … if you're insecure about anything, flag that to me at the top of Send today so I can fix it
 * manually." Held = the clip waits for this. Paste anything (emails, numbers, profile links) and it is sorted into the
 * right fields; an unsure account is one tap; "Nothing more to find" lets the clip be made anyway.
 */
function ContactNeeded({ needs, reload, profiles }: { needs: Need[]; reload: () => Promise<void>; profiles: Record<string, string> }) {
  const [text, setText] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<Record<string, string>>({});
  const [showAll, setShowAll] = useState(false);
  // every press says what happened at the top of the panel, then the list reloads (31 Oct 2026, Adam: "when I add
  // information and click save, or if I click nothing more to find, nothing is basically happening")
  const [note, setNote] = useState<string | null>(null);
  const FIELD: Record<string, string> = { email: "email", emails: "email", instagram_handle: "Instagram", linkedin_url: "LinkedIn", facebook_url: "Facebook", whatsapp: "WhatsApp", phone: "phone", x_handle: "X", tiktok_handle: "TikTok", youtube_url: "YouTube", website: "site", links: "link" };
  const act = async (id: string, body: Record<string, unknown>) => {
    const who = needs.find((n) => n.id === id)?.name ?? "";
    setBusy(id);
    try {
      const r = await fetch("/api/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, ...body }) });
      const j = (await r.json().catch(() => ({}))) as { saved?: string[]; hold?: string[]; flag?: string[]; queued?: boolean; error?: string };
      if (!r.ok) { setMsg((m) => ({ ...m, [id]: j.error ?? "Could not save" })); return; }
      const saved = [...new Set((j.saved ?? []).map((k) => FIELD[k] ?? k))];
      const line = body.action === "remove" ? `${who}: removed from the board.`
        : body.action === "go" ? `${who}: off the list${j.queued ? ", the clip is on its way" : ""}.`
        : body.action === "fill" && !saved.length ? `${who}: nothing I could read in that. Paste an email, a profile link or a number.`
        : [`${who}: ${saved.length ? `saved ${saved.join(", ")}` : "done"}`, j.queued ? "the clip is on its way" : null,
          j.hold?.length ? `still missing ${j.hold.join(", ")}` : j.flag?.length ? `still no ${j.flag.join(", ")}` : "nothing missing any more"].filter(Boolean).join(" · ") + ".";
      setNote(line);
      setMsg((m) => ({ ...m, [id]: line }));
      if (body.action === "fill" && saved.length) setText((t) => ({ ...t, [id]: "" }));
      await reload();
    } finally { setBusy(null); }
  };
  const held = needs.filter((n) => n.held || n.hold.length);
  // no email anywhere after the hunt: his to try by hand (2 Nov 2026, Adam: "flag it to me and I'll try manually if you absolutely can't find anything")
  const noEmail = needs.filter((n) => !n.held && !n.hold.length && !n.have.email.length);
  const flagged = needs.filter((n) => !n.held && !n.hold.length && n.have.email.length);
  const shown = showAll ? [...held, ...noEmail, ...flagged] : [...held, ...noEmail];
  return (
    <div>
      {(held.length + noEmail.length > 0 || showAll) && (
        <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
          <span style={{ fontSize: 13 }}>{[
            held.filter((n) => n.held).length ? `${held.filter((n) => n.held).length} waiting before their clip` : null,
            held.filter((n) => !n.held).length + noEmail.length ? `${held.filter((n) => !n.held).length + noEmail.length} to look at` : null,
          ].filter(Boolean).join(" · ") || "Nobody waiting"}</span>
          <span style={{ flex: 1 }} />
          {flagged.length > 0 && <Button small variant="ghost" onClick={() => setShowAll((x) => !x)}>{showAll ? "Only the ones waiting" : `Show all (${flagged.length} more)`}</Button>}
        </div>
      )}
      {note && <div style={{ marginTop: 8, fontSize: 13, display: "flex", gap: 6, alignItems: "center" }}><Check size={13} style={{ flex: "none" }} /> {note}</div>}
      <div className="stack" style={{ gap: 12, marginTop: 10 }}>
        {shown.map((n) => (
          <div key={n.id} style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }} className="stack">
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <Link href={`/people/${n.id}`} style={{ fontWeight: 700 }} title="Their page">{n.name}</Link>{n.company && <span className="dim" style={{ fontSize: 13 }}>{n.company}</span>}
              {n.hold.filter((h) => !h.startsWith("is this them")).map((h) => <Chip key={h} tone="bad">{h}</Chip>)}
            </div>
            {/* 4 Nov 2026, Adam: "It's hard to see what's for me, what's missing, what we need … just open it in the same Chrome." What's missing comes first;
                every link here opens in this Chrome. Only the send buttons go to the Personal Brand one. */}
            {n.look.length > 0 && (
              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", fontSize: 13 }} title={n.tried.length ? `Already searched: ${n.tried.join(", ")}` : undefined}>
                <b style={{ fontSize: 12, minWidth: 64 }}>Missing:</b>
                {n.look.map((l) => <a key={l.label} className="chip" href={l.href} target="_blank" rel="noreferrer">{l.label} <ArrowUpRight size={11} /></a>)}
              </div>
            )}
            {n.unsure.filter(canAsk).map((u) => {
              const href = unsureLink(u.channel, u.value);
              return (
                <div key={u.channel + u.value} style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
                  <span>Is this them? <b>{u.channel}</b> {href ? <a href={href} target="_blank" rel="noreferrer">{u.value} <ArrowUpRight size={11} /></a> : u.value}</span>
                  {u.why && <span className="dim" style={{ fontSize: 12 }}>({u.why})</span>}
                  <Button small disabled={busy === n.id} onClick={() => void act(n.id, { action: "confirm", channel: u.channel, value: u.value, yes: true })}><Check size={12} /> Yes, theirs</Button>
                  <Button small variant="ghost" disabled={busy === n.id} onClick={() => void act(n.id, { action: "confirm", channel: u.channel, value: u.value, yes: false })}>No</Button>
                </div>
              );
            })}
            {n.guessed.length > 0 && (
              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
                <span className="dim">Likely email{n.smtp ? ` (${n.smtp})` : ""}:</span>
                {n.guessed.map((g) => <button key={g} type="button" className="chip" onClick={() => setText((t) => ({ ...t, [n.id]: `${t[n.id] ? `${t[n.id]} ` : ""}${g}` }))}>{g} · use</button>)}
              </div>
            )}
            <Have have={n.have} profiles={{}} />
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "flex-start" }}>
              <textarea className="input" rows={2} style={{ flex: "1 1 320px", fontSize: 13 }} placeholder="Paste anything you found: emails, a phone number, profile links…"
                value={text[n.id] ?? ""} onChange={(e) => setText((t) => ({ ...t, [n.id]: e.target.value }))} />
              <Button variant="primary" small disabled={busy === n.id || !text[n.id]?.trim()} onClick={() => void act(n.id, { action: "fill", text: text[n.id] })}>Save</Button>
              <Button small variant="ghost" disabled={busy === n.id} onClick={() => void act(n.id, { action: "go" })} title="Nothing more to find: make the clip with what there is">Nothing more to find</Button>
              <Button small variant="ghost" disabled={busy === n.id} onClick={() => void act(n.id, { action: "remove" })} title="Not worth chasing: off the board, the sourcer will not bring them back">Remove</Button>
            </div>
            {msg[n.id] && <div className="dim" style={{ fontSize: 12 }}>{msg[n.id]}</div>}
          </div>
        ))}
        {!shown.length && (
          <Nothing>
            {flagged.length > 0 && <span className="dim" style={{ fontSize: 13 }}>{flagged.length} {flagged.length === 1 ? "person misses" : "people miss"} a platform, and that can wait. <button type="button" onClick={() => setShowAll(true)} style={{ all: "unset", cursor: "pointer", textDecoration: "underline" }}>Show them</button></span>}
          </Nothing>
        )}
      </div>
    </div>
  );
}

/**
 * What is already on their card, every one a link (31 Oct 2026, Adam: "start on Instagram, find their link in the bio,
 * probably to the website, look there"). Instagram first: that is where the hunt starts.
 */
export function Have({ have, profiles }: { have: Need["have"]; profiles: Record<string, string> }) {
  const links = [
    have.instagram ? { label: `Instagram @${have.instagram}`, href: `https://www.instagram.com/${have.instagram}/`, profile: profiles.instagram } : null,
    // their own community (Skool…): Adam, 31 Oct: "School is probably the best one, honestly"
    have.community ? { label: `${have.community.label} community`, href: have.community.url } : null,
    have.website ? { label: have.website.replace(/^https?:\/\/(www\.)?/, "").replace(/\/+$/, ""), href: have.website } : null,
    have.youtube ? { label: "YouTube", href: have.youtube } : null,
    have.tiktok ? { label: "TikTok", href: `https://www.tiktok.com/@${have.tiktok}` } : null,
    have.linkedin ? { label: "LinkedIn", href: have.linkedin, profile: profiles.linkedin } : null,
    have.facebook ? { label: "Facebook", href: have.facebook, profile: profiles.facebook } : null,
    have.x ? { label: `X @${have.x}`, href: `https://x.com/${have.x}`, profile: profiles.x } : null,
    have.whatsapp ? { label: `WhatsApp ${have.whatsapp}`, href: `https://wa.me/${have.whatsapp.replace(/\D/g, "")}` } : null,
  ].filter((l): l is { label: string; href: string; profile?: string } => !!l);
  return (
    <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
      <span className="dim" style={{ fontSize: 12, minWidth: 64 }}>Have:</span>
      {have.email.map((e) => <span key={e} className="chip">{e}</span>)}
      {links.map((l) => (
        <a key={l.href} className="chip" href={l.href} target="_blank" rel="noreferrer"
          onClick={l.profile ? (e) => { e.preventDefault(); void openIn(l.href, l.profile); } : undefined}>
          {l.label} <ArrowUpRight size={11} />
        </a>
      ))}
      {!links.length && !have.email.length && <span className="dim" style={{ fontSize: 12 }}>nothing yet</span>}
    </div>
  );
}
