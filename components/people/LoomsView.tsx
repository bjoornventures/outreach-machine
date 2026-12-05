"use client";

// The Looms tab (4 Nov 2026). Adam: "go into one tab, see everyone who pressed the button, basically all the Looms I need to send so that I can record the Loom,
// put the link in, the value page gets created, I can copy that link and send to them in the same platform." One platform per person, and it never stops
// until they book or say no. Both lists on one page, each person in their own language.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { Button, Chip, PageHead } from "@/components/hub";
import { openIn, startStepsNow } from "@/components/people/SendView";
import { Replies } from "@/components/people/GoView";
import { copyWords } from "@/lib/copy-words";
import CopyNotes from "@/components/people/CopyNotes";

type Send = { ch: string; label: string; href: string | null; body: string; profile: string };
type Base = {
  id: string; name: string; company: string | null; lang: "sv" | "en"; test: boolean; pageUrl: string | null;
  opened: { on: string; at: string }[]; pressed: { at: string; on: string | null; button: string } | null; reply: { on: string; at: string; text: string; from: string | null } | null; handoff: { name: string; who: string } | null;
  /** since: when the Mac was asked (a running job), null when no job is running */
  steps: { status: "writing" | "ready" | "failed" | null; error: string | null; accounts: string[]; since?: string | null };
  videos: number;
  reels: { running: boolean; failed: string | null; since?: string | null };
};
type Record_ = Base & { clipFile: string | null; ready: boolean; notes: string; scenario?: "posting" | "beginner" | null };
type Sendable = Base & { sends: Send[]; others: Send[] };
type Nums = { sent: number; opened: number; pressed: number; replied: number; paged: number; booked: number };
/** How far they got on their value page (lib/looms.ts flow): each step's time, or null */
type Flow = {
  version: { id: string | null; label: string } | null; opened: { on: string | null; at: string }[];
  played: string | null; watched: number | null; cal: string | null; booked: string | null; bookedAfter: number | null;
};
/** again: the platforms the page can still go out on, for a page marked sent that never went (lib/looms.ts) */
type Tracked = Base & { flow: Flow; status: string; pageSentAt: string | null; sent: number; on: string[]; next: string; again?: Send[] };
/** One Loom script version: how many people hit each step (the split test, lib/loom-version.ts) */
type Version = { id: string | null; label: string; now: boolean; sent: number; opened: number; played: number; ended: number; cal: number; booked: number };
type Data = { record: Record_[]; send: Sendable[]; recorded: Tracked[]; numbers: { sv: Nums; en: Nums }; pressedOn: Record<string, number>; profiles: Record<string, string>; versions?: Version[] };

const when = (at: string) => new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Send waits while the Mac cuts the videos or fits the steps to the Loom, but not forever (7 Nov 2026): a job asked for over 30 minutes ago, or steps still
 * "being written" with no job running at all, is stuck, and he can send anyway.
 */
const LONG = 30 * 60_000;
const late = (since: string | null | undefined) => !since || Date.now() - new Date(since).getTime() > LONG;
const stepsWait = (p: Base) => p.steps.status === "writing" && !late(p.steps.since);
const stepsStuck = (p: Base) => p.steps.status === "writing" && late(p.steps.since);
const reelsWait = (p: Base) => p.reels.running && !p.test && !late(p.reels.since);
const reelsStuck = (p: Base) => p.reels.running && !p.test && late(p.reels.since);

function How({ p }: { p: Base }) {
  return (
    <div className="dim" style={{ fontSize: 13, marginTop: 2 }}>
      {p.pressed && <div>Pressed &ldquo;{p.pressed.button}&rdquo;{p.pressed.on ? ` · opened from ${p.pressed.on}` : " · from an old link, so the platform is unknown"} · {when(p.pressed.at)}</div>}
      {!p.pressed && !!p.opened.length && <div>Opened from {p.opened.map((o) => o.on).join(", ")}</div>}
      {p.handoff && <div>Handed over to {p.handoff.who}: the Loom is for {p.handoff.name}</div>}
      {p.reply && <div>{p.reply.from ? `${p.reply.from} wrote back` : "Wrote back"} on {p.reply.on} · {when(p.reply.at)}{p.reply.text ? `: ${p.reply.text}` : ""}</div>}
    </div>
  );
}

function Who({ p }: { p: Base }) {
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
      <Link href={`/people/${p.id}`} target="_blank" style={{ fontWeight: 700, fontSize: 16 }}>{p.name}</Link>
      {p.company && <span className="dim" style={{ fontSize: 13 }}>{p.company}</span>}
      <Chip tone="dim">{p.lang === "en" ? "English" : "Swedish"}</Chip>
      {p.test && <Chip tone="bad">Test</Chip>}
    </div>
  );
}

export default function LoomsView() {
  const [d, setD] = useState<Data | null>(null);
  const [text, setText] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ text: string; id: string; action: string; label?: string; extra?: Record<string, unknown> } | null>(null);
  const [round, setRound] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // he pressed Send anyway on a page the Mac is stuck on
  const [anyway, setAnyway] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    const r = await fetch("/api/looms");
    if (r.ok) setD(await r.json());
    else setErr("Could not load the list. Reload the page.");
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 60_000);
    return () => clearInterval(t);
  }, [load]);
  // the steps take minutes and he is waiting to send: Send opens by itself
  // a stuck job (over 30 minutes) waits for the minute reload, not every 10 seconds
  const writing = !!d?.send.some((p) => stepsWait(p));
  useEffect(() => {
    if (!writing) return;
    const t = setInterval(() => void load(), 10_000);
    return () => clearInterval(t);
  }, [writing, load]);

  const post = async (id: string, body: Record<string, unknown>, url = "/api/send", method = "POST") => {
    setBusy(id); setErr(null);
    try {
      const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(url === "/api/send" ? { id, ...body } : body) });
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) { setErr(j.error ?? "That did not save. Try again."); return false; }
      if (body.action === "loom" || body.action === "steps") startStepsNow();
      await load();
      return true;
    } finally { setBusy(null); }
  };

  /** The words on the clipboard (a real link for Gmail), the chat open in the right Chrome, marked as sent. Not sent takes it back. */
  async function send(p: Base, s: Send, action: string, undoAction: string) {
    if (s.ch !== "whatsapp") { try { await copyWords(s.body); } catch { /* the chat still opens */ } }
    if (s.href) await openIn(s.href, d?.profiles?.[s.profile]);
    if (await post(p.id, { action, ch: s.ch })) {
      const tip = s.ch === "email" ? (/#all\//.test(s.href ?? "") ? "Their thread is open. Press Reply, then ⌘V, then Send." : "Press ⌘V in Gmail, then Send.") : s.ch === "whatsapp" ? "The words are in it. Press send." : "Paste (⌘V) and press send.";
      setUndo({ text: `${p.name} on ${s.label}. ${tip}`, id: p.id, action: undoAction });
    }
  }

  const nothing = d && !d.record.length && !d.send.length && !d.recorded.length;
  const line = (n: Nums) => `${n.sent} sent · ${n.opened} opened · ${n.pressed} pressed · ${n.replied} replied · ${n.paged} pages sent · ${n.booked} booked`;

  return (
    <>
      <PageHead title="Looms" subtitle={d ? `${d.record.length} to record · ${d.send.length} pages to send · ${d.recorded.length} recorded` : "Loading…"}
        actions={<><a className="btn primary" href="/looms/follow-up">Loom follow-ups</a><Button onClick={() => setRound((x) => !x)} title="Screenshots of your inboxes, the Mac reads them">Who replied?</Button></>} />
      {err && <div className="banner error" style={{ maxWidth: 820, marginBottom: 12 }} onClick={() => setErr(null)}>{err}</div>}
      {undo && (
        <div className="banner gold" style={{ maxWidth: 820, marginBottom: 12, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ flex: 1 }}>{undo.text}</span>
          <button type="button" className="chip" onClick={() => { void post(undo.id, { action: undo.action, ...undo.extra }); setUndo(null); }}>{undo.label ?? "Not sent"}</button>
          <button type="button" className="chip" onClick={() => setUndo(null)}>Done</button>
        </div>
      )}
      {round && <div style={{ maxWidth: 820, marginBottom: 14 }}><Replies profiles={d?.profiles ?? {}} stopName={null} close={() => setRound(false)} saved={async (t) => { setRound(false); setNote(t); await load(); }} /></div>}
      {note && <div className="banner info" style={{ maxWidth: 820, marginBottom: 12 }}>{note}</div>}
      {nothing && <div className="banner info" style={{ maxWidth: 820, marginBottom: 12 }}>Nobody is waiting. When someone presses the button on their video page, they show up here. If they write back instead, press Who replied? or put it in their conversation.</div>}

      {!!d?.record.length && (
        <section style={{ maxWidth: 820, marginBottom: 22 }}>
          <h2 style={{ fontSize: 16, margin: "0 0 8px" }}>1. Record the Loom ({d.record.length})</h2>
          <div className="stack" style={{ gap: 10 }}>
            {d.record.map((p) => (
              <div key={p.id} className="card stack" style={{ padding: 14, gap: 8 }}>
                <Who p={p} />
                <How p={p} />
                <Prep p={p} post={post} busy={busy} />
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                  {p.ready && <CopyNotes className="btn small" text={p.notes} />}
                  {p.ready && p.scenario && <span className="muted" style={{ fontSize: 12 }} title="Beginner = the simple 'why social media' part, no YouTube line. Wrong? Tell Claude and the notes get redone.">{p.scenario === "beginner" ? "Beginner" : "Already posting"}</span>}
                  <a className="btn small" href={`/loom/${p.id}`} target="_blank" rel="noreferrer">{p.ready ? "Loom card" : "Loom card (being written)"} <ArrowUpRight size={12} /></a>
                  {p.clipFile && <a className="btn small" href={p.clipFile} title="To send it in the chat, for someone who won't click a link">Download their video</a>}
                  <input className="input" style={{ flex: "1 1 240px", fontSize: 13 }} placeholder="Paste the Loom link" value={text[p.id] ?? ""} onChange={(e) => setText((t) => ({ ...t, [p.id]: e.target.value }))} />
                  <Button small variant="primary" disabled={busy === p.id || !(text[p.id] ?? "").trim()} onClick={() => void post(p.id, { action: "loom", loom_id: text[p.id] }, `/api/people/${p.id}/value`, "PATCH")}>Make the page</Button>
                </div>
                <Low p={p} post={post} busy={busy} />
              </div>
            ))}
          </div>
        </section>
      )}

      {!!d?.send.length && (
        <section style={{ maxWidth: 820, marginBottom: 22 }}>
          <h2 style={{ fontSize: 16, margin: "0 0 8px" }}>2. Send the page ({d.send.length})</h2>
          <div className="stack" style={{ gap: 10 }}>
            {d.send.map((p) => {
              const hold = !anyway[p.id] && (stepsWait(p) || reelsWait(p) || stepsStuck(p) || reelsStuck(p));
              const stuck = !anyway[p.id] && !stepsWait(p) && !reelsWait(p) && (stepsStuck(p) || reelsStuck(p));
              return (
              <div key={p.id} className="card stack" style={{ padding: 14, gap: 8 }}>
                <Who p={p} />
                <How p={p} />
                {stuck && (
                  <div style={{ fontSize: 13, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <span style={{ color: "var(--bad)" }}>The Mac has taken over 30 minutes on {stepsStuck(p) && reelsStuck(p) ? "the steps and the videos" : stepsStuck(p) ? "the steps" : "the videos"}.</span>
                    <button type="button" className="chip" onClick={() => setAnyway((a) => ({ ...a, [p.id]: true }))}>Send anyway</button>
                  </div>
                )}
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                  {p.sends.map((s) => <Button key={s.ch} variant="primary" disabled={busy === p.id || hold} onClick={() => void send(p, s, "page_sent", "page_unsent")}>Send on {s.label}</Button>)}
                  {p.pageUrl && <a className="btn small" href={`${p.pageUrl}?preview=1`} target="_blank" rel="noreferrer">See the page <ArrowUpRight size={12} /></a>}
                  {p.pageUrl && <Button small onClick={() => void navigator.clipboard.writeText(p.pageUrl!)}>Copy the link</Button>}
                </div>
                {!!p.others?.length && (
                  <div className="dim" style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", fontSize: 13 }}>
                    <span>Or send it on</span>
                    {p.others.map((s) => <button key={s.ch} type="button" className="chip" disabled={busy === p.id || hold} onClick={() => void send(p, s, "page_sent", "page_unsent")}>{s.label}</button>)}
                    <span>if they asked for it there. Their follow-ups go there too.</span>
                  </div>
                )}
                <Videos p={p} post={post} busy={busy} />
                <Steps p={p} post={post} busy={busy} />
                <Low p={p} post={post} busy={busy} />
              </div>
              );
            })}
          </div>
        </section>
      )}

      {!!d?.recorded.length && (
        <section style={{ maxWidth: 820, marginBottom: 22 }}>
          <h2 style={{ fontSize: 16, margin: "0 0 2px" }}>Looms you&apos;ve recorded ({d.recorded.length})</h2>
          <div className="dim" style={{ fontSize: 13, marginBottom: 8 }}>Their follow-ups come up on Send today, under step 2. If someone books or tells you to stop, press it here.</div>
          <div className="card" style={{ padding: "2px 14px" }}>
            {d.recorded.map((p, i) => {
              const live = p.status !== "booked" && p.status !== "no", due = /send today$/.test(p.next);
              return (
                <div key={p.id} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 118px 190px 96px auto", gap: 10, alignItems: "center", padding: "9px 0", fontSize: 14, ...(i ? { borderTop: "1px solid var(--line)" } : {}) }}>
                  <Link href={`/people/${p.id}`} target="_blank" style={{ fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{p.name}</Link>
                  <span className="dim" style={{ fontSize: 12 }}>{p.pageSentAt ? `Page sent ${new Date(p.pageSentAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : "Page not sent"}</span>
                  <span style={{ fontSize: 13 }}>{due ? <Link href={p.lang === "en" ? "/english/send" : "/people/send"} style={{ textDecoration: "underline" }}>{p.next}</Link> : p.next}</span>
                  <span>{p.pageUrl && <a className="chip" href={`${p.pageUrl}?preview=1`} target="_blank" rel="noreferrer">See page <ArrowUpRight size={11} /></a>}</span>
                  {live ? <Low p={p} post={post} busy={busy} /> : <span />}
                  {p.pageSentAt && <Trail f={p.flow} />}
                  {/* Send pressed, the message never went (Grant, Saj, 12 Nov 2026). Until they open the page there's no telling, so the platforms stay here. */}
                  {live && !p.flow.opened.length && !!p.again?.length && (
                    <div className="dim" style={{ gridColumn: "1 / -1", display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", fontSize: 12, marginTop: -4 }}>
                      <span>Didn&apos;t go out? Send it on</span>
                      {p.again.map((s) => <button key={s.ch} type="button" className="chip" disabled={busy === p.id} onClick={() => void send(p, s, "page_sent", "page_unsent")}>{s.label}</button>)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {!!d?.versions?.length && <Versions list={d.versions} />}

      {d && (
        <div className="dim" style={{ fontSize: 13, maxWidth: 820, lineHeight: 1.7 }}>
          <div>Swedish: {line(d.numbers.sv)}</div>
          <div>English: {line(d.numbers.en)}</div>
          {!!Object.keys(d.pressedOn).length && <div>Presses by platform: {Object.entries(d.pressedOn).map(([k, n]) => `${k} ${n}`).join(" · ")}</div>}
        </div>
      )}
    </>
  );
}

const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "–");
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * The split test (9 Nov 2026, Alessandro: "it's all about split testing"): one row per Loom script version, everyone whose page went out. Each number is
 * people who hit that step, with the % of the step before. Counted from 9 Nov: opens and plays before that weren't recorded.
 */
function Versions({ list }: { list: Version[] }) {
  const cols = "minmax(170px, 1.5fr) repeat(6, minmax(76px, 1fr))";
  // "Watched to the end" is its own step since 9 Nov (value_plan.loom_watched = 100), between the play and the calendar. The calendar's % stays of the play: it sits right under
  // the Loom, so people reach it without finishing, and against the end it could pass 100%.
  const head = ["Looms sent", "Opened the page", "Played the Loom", "Watched to the end", "Reached the calendar", "Booked"];
  return (
    <section style={{ maxWidth: 920, marginBottom: 18 }}>
      <h2 style={{ fontSize: 16, margin: "0 0 2px" }}>Loom versions</h2>
      <div className="dim" style={{ fontSize: 13, marginBottom: 8 }}>Everyone whose page went out, by the Loom they got. The % is of the step before, except Reached the calendar, which is of Played the Loom (the calendar is right under the Loom, so people reach it without watching to the end). Counted since 9 Nov.</div>
      <div className="card" style={{ padding: "2px 14px", fontSize: 13 }}>
        <div className="dim" style={{ display: "grid", gridTemplateColumns: cols, gap: 10, padding: "8px 0", fontSize: 12 }}>
          <span>Version</span>{head.map((h) => <span key={h}>{h}</span>)}
        </div>
        {list.map((v) => {
          const steps: [number, number][] = [[v.opened, v.sent], [v.played, v.opened], [v.ended, v.played], [v.cal, v.played], [v.booked, v.cal]];
          return (
            <div key={v.id ?? "none"} style={{ display: "grid", gridTemplateColumns: cols, gap: 10, alignItems: "baseline", padding: "9px 0", borderTop: "1px solid var(--line)" }}>
              <span style={{ fontWeight: 700 }}>{v.label}{v.now && <div className="dim" style={{ fontWeight: 400, fontSize: 12 }}>The one you record now</div>}</span>
              <span style={{ fontWeight: 700 }}>{v.sent}</span>
              {steps.map(([n, of], i) => (
                <span key={i}>
                  <b>{n}</b> <span className="dim">{v.sent ? pct(n, of) : ""}</span>
                  {i === 4 && !!v.sent && <div className="dim" style={{ fontSize: 12 }}>{pct(v.booked, v.sent)} of sent</div>}
                </span>
              ))}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** Which steps one person has hit since the page went out: done in green, still to come dimmed. Hover a step for when. */
function Trail({ f }: { f: Flow }) {
  const on = [...new Set(f.opened.map((o) => o.on).filter(Boolean))];
  const steps: { label: string; at: string | null }[] = [
    { label: f.opened.length ? `Opened the page${on.length ? ` on ${on.join(", ")}` : ""}` : "Opened the page", at: f.opened[0]?.at ?? null },
    { label: f.played ? `Played the Loom${f.watched ? (f.watched >= 100 ? ", watched to the end" : `, watched ${f.watched}%`) : ""}` : "Played the Loom", at: f.played },
    { label: "Reached the calendar", at: f.cal },
    { label: f.booked ? `Booked${f.bookedAfter != null ? ` after ${plural(f.bookedAfter, "follow-up")}` : ""}` : "Booked", at: f.booked },
  ];
  return (
    <div style={{ gridColumn: "1 / -1", display: "flex", gap: 14, flexWrap: "wrap", fontSize: 12, marginTop: -4 }}>
      {f.version && <span className="dim">{f.version.label}</span>}
      {steps.map((s) => (
        <span key={s.label} className={s.at ? "good" : "muted"} title={s.at ? when(s.at) : "Not yet"} style={s.at ? undefined : { opacity: 0.6 }}>{s.at ? "✓" : "·"} {s.label}</span>
      ))}
    </div>
  );
}

/** What is ready on their page before the Loom: three videos and the steps, so the Loom is the last piece (5 Nov 2026). */
function Prep({ p, post, busy }: { p: Base; post: (id: string, body: Record<string, unknown>, url?: string, method?: string) => Promise<boolean>; busy: string | null }) {
  const steps = p.steps.accounts.length > 0;
  if (p.videos < 3 && !p.reels.running && !p.test) return <Videos p={p} post={post} busy={busy} />;
  if (p.videos >= 3 && steps) return <div style={{ fontSize: 13, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><span style={{ color: "var(--good)" }}>Page ready: 3 videos, steps for {p.steps.accounts.join(", ")}. All it needs is your Loom.</span>{p.pageUrl && <a className="dim" href={`${p.pageUrl}?preview=1`} target="_blank" rel="noreferrer">See it</a>}</div>;
  return <div className="dim" style={{ fontSize: 13 }}>Page being made: {p.videos} of 3 videos, steps {steps ? "ready" : "not written yet"}. You can record now, the page catches up.</div>;
}

/** Three videos on the page. While the Mac cuts them Send waits; when it could not, the card says why instead of looking finished (Rhys, 6 Nov 2026). */
function Videos({ p, post, busy }: { p: Base; post: (id: string, body: Record<string, unknown>, url?: string, method?: string) => Promise<boolean>; busy: string | null }) {
  if (p.videos >= 3 || p.test) return null;
  if (p.reels.running) return <div className="dim" style={{ fontSize: 13 }}>The Mac is cutting the videos: {p.videos} of 3 so far.{late(p.reels.since) ? "" : " Send opens by itself when they're done."}</div>;
  return <div style={{ fontSize: 13, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><span style={{ color: "var(--bad)" }}>Only {p.videos} of 3 videos{p.reels.failed ? `: ${p.reels.failed}` : "."}</span><button type="button" className="chip" disabled={busy === p.id} onClick={() => void post(p.id, { action: "more_reels" }, `/api/people/${p.id}/value`, "PATCH")}>Try again</button></div>;
}

/** The steps on their page, written from the Loom. The page does not go out while they are being written: they are the point of it. */
function Steps({ p, post, busy }: { p: Base; post: (id: string, body: Record<string, unknown>, url?: string, method?: string) => Promise<boolean>; busy: string | null }) {
  const redo = (label: string) => <button type="button" className="chip" disabled={busy === p.id} onClick={() => void post(p.id, { action: "steps" }, `/api/people/${p.id}/value`, "PATCH")}>{label}</button>;
  if (p.steps.status === "writing") return <div className="dim" style={{ fontSize: 13 }}>The Mac is fitting the steps to your Loom.{late(p.steps.since) ? "" : " Send opens by itself when it's done, usually within 5 minutes."}</div>;
  if (p.steps.status === "failed") return <div style={{ fontSize: 13, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><span style={{ color: "var(--bad)" }}>The steps failed: {p.steps.error}</span>{redo("Try again")}</div>;
  if (p.steps.status === "ready") return <div className="dim" style={{ fontSize: 13, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><span>Steps on the page: {p.steps.accounts.join(", ")}</span>{redo("Redo the steps")}</div>;
  return <div className="dim" style={{ fontSize: 13, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><span>This page has no steps yet.</span>{redo("Write the steps")}</div>;
}

function Low({ p, post, busy }: { p: Base; post: (id: string, body: Record<string, unknown>, url?: string, method?: string) => Promise<boolean>; busy: string | null }) {
  return (
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
      <button type="button" className="chip" disabled={busy === p.id} onClick={() => void post(p.id, { action: "booked" }, `/api/people/${p.id}/value`, "PATCH")}>Booked a call</button>
      <button type="button" className="chip" disabled={busy === p.id} onClick={() => { if (window.confirm(`Take ${p.name} off the list?`)) void post(p.id, { action: "said_no", said: "Not interested" }); }}>Not interested</button>
    </div>
  );
}
