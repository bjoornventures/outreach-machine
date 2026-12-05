"use client";

// /go (2 Nov 2026). Adam: "a five-year-old boy should be able to send outreach from this one … I'm just gonna press some buttons." One thing on
// the screen, one big button, and the next thing comes up by itself. lib/go-tasks.ts decides the order. Send today stays as the full list.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Check } from "lucide-react";
import { Button, Chip } from "@/components/hub";
import { Have, openIn, startStepsNow, type Item, type Need, type State, type Touch } from "@/components/people/SendView";
import { buildTasks, minutesLeft, sendBlockOpen, type GoTask } from "@/lib/go-tasks";
import type { InboxRead } from "@/lib/who-replied";
import { copyWords } from "@/lib/copy-words";

const NOT_FIT = ["Sells nothing", "Too small", "Too big", "Wrong niche", "A woman", "Agency / B2B", "Bad clip", "Other"];

/** What to do once the chat is open, in one line. */
function tipFor(t: Touch, step: number): string {
  const file = t.file && step === 0 ? "The clip downloads too: drag it into the chat, then paste. " : "";
  if (t.ch === "whatsapp") return `${file}The words are already in it. Press send.`;
  if (t.ch === "linkedin") return `${file}Click Message on their profile, paste (⌘V), press send.`;
  if (t.ch === "x") return "Click Message on their profile, paste (⌘V), press send.";
  if (t.ch === "other") return "Find them in the community, paste (⌘V), press send.";
  return `${file}Paste (⌘V) and press send.`;
}

function download(url: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = "";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

const post = (body: Record<string, unknown>) => fetch("/api/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export default function GoView() {
  const [states, setStates] = useState<State[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [watched, setWatched] = useState<Set<string>>(new Set());
  const [gone, setGone] = useState<Set<string>>(new Set());
  const [sessionSent, setSessionSent] = useState<Record<string, number>>({});
  const [doneCount, setDoneCount] = useState(0);
  const [sendNow, setSendNow] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ text: string; undo?: () => Promise<void> } | null>(null);
  // the replies come first, once a day: this browser remembers, and a private window just asks again
  const repliesKey = `go-replies-${new Date().toISOString().slice(0, 10)}`;
  const [repliesDone, setRepliesDone] = useState(true);
  useEffect(() => {
    const t = setTimeout(() => { try { setRepliesDone(!!localStorage.getItem(repliesKey)); } catch { setRepliesDone(false); } }, 0);
    return () => clearTimeout(t);
  }, [repliesKey]);
  const closeReplies = () => { try { localStorage.setItem(repliesKey, "1"); } catch { /* it asks again next time */ } setRepliesDone(true); };

  const load = useCallback(async () => {
    const rs = await Promise.all(["sv", "en"].map(async (m) => {
      const r = await fetch(`/api/send?market=${m}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((j as { error?: string }).error ?? "Could not load");
      return j as State;
    }));
    setStates(rs);
    setSessionSent({});   // what went out so far is in today's numbers now
  }, []);
  useEffect(() => {
    const t = setTimeout(() => { load().catch((e) => setErr(e instanceof Error ? e.message : "Could not load")); }, 0);
    return () => clearTimeout(t);
  }, [load]);
  useEffect(() => { const t = setTimeout(() => setOpen(sendBlockOpen()), 0); return () => clearTimeout(t); }, []);

  const list = useMemo(() => buildTasks(states ?? [], { done, watched, gone, sendOpen: open || sendNow, sessionSent }), [states, done, watched, gone, open, sendNow, sessionSent]);
  const someoneToHearFrom = (states ?? []).some((s) => s.later > 0 || s.invited.length > 0 || s.today.some((i) => i.step > 0));
  const showReplies = !repliesDone && someoneToHearFrom;
  const cur: GoTask | undefined = showReplies ? undefined : list.tasks[0];
  const total = doneCount + list.tasks.length;
  const profiles = states?.[0]?.profiles ?? {};
  const autoEmail = !!states?.[0]?.autoEmail;

  const finish = useCallback((key: string) => {
    setDone((d) => new Set(d).add(key));
    setDoneCount((n) => n + 1);
  }, []);
  const unfinish = useCallback((key: string) => {
    setDone((d) => { const n = new Set(d); n.delete(key); return n; });
    setDoneCount((n) => Math.max(0, n - 1));
    setToast(null);
  }, []);
  const count = useCallback((ch: string, by: number) => setSessionSent((s) => ({ ...s, [ch]: Math.max(0, (s[ch] ?? 0) + by) })), []);
  const guard = async (f: () => Promise<void>) => {
    setBusy(true);
    try { await f(); } catch (e) { setErr(e instanceof Error ? e.message : "That did not save. Try again."); } finally { setBusy(false); }
  };
  const must = async (res: Response) => {
    if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error((j as { error?: string }).error ?? "That did not save. Try again."); }
  };

  // ── the big buttons ──────────────────────────────────────────────────────────────────────────
  const send = useCallback(async (i: Item, t: Touch, key: string) => {
    // the words on the clipboard before anything else: the click still counts as his
    if (t.body && t.ch !== "whatsapp") { try { await copyWords(t.body); } catch { /* the chat still opens, the words are on the screen */ } }
    if (t.file && i.step === 0 && i.clip?.download) download(i.clip.download);
    if (t.href) await openIn(t.href, profiles[t.profile]);
    await must(await post({ id: i.id, step: i.step, ch: t.ch, action: "sent" }));
    finish(key);
    count(t.ch, 1);
    setToast({
      text: `${i.name}: sent on ${t.channel}`,
      undo: async () => { await must(await post({ id: i.id, step: i.step, ch: t.ch, action: "undo" })); count(t.ch, -1); unfinish(key); },
    });
  }, [profiles, finish, count, unfinish]);
  const connect = useCallback(async (id: string, name: string, href: string, key: string) => {
    await openIn(href, profiles.linkedin);
    await must(await post({ id, action: "invited" }));
    finish(key);
    count("connect", 1);
    setToast({ text: `${name}: invited`, undo: async () => { await must(await post({ id, action: "uninvite" })); count("connect", -1); unfinish(key); } });
  }, [profiles, finish, count, unfinish]);
  const looksGood = useCallback(async (i: Item) => {
    await must(await fetch(`/api/people/${i.id}/value`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "approve" }) }));
    setWatched((w) => new Set(w).add(i.id));
    setDoneCount((n) => n + 1);
    setToast({ text: `${i.name}: good` });
  }, []);

  const big = !cur || busy ? null
    : cur.kind === "watch" ? () => void guard(() => looksGood(cur.i))
    : cur.kind === "send" ? () => void guard(() => send(cur.i, cur.t, cur.key))
    : cur.kind === "connect" ? () => void guard(() => connect(cur.c.id, cur.c.name, cur.c.href, cur.key))
    : null;
  // Enter = the big button, unless he is typing in a box
  const bigRef = useRef<(() => void) | null>(null);
  useEffect(() => { bigRef.current = big; });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key !== "Enter" || e.metaKey || e.ctrlKey || !el || ["INPUT", "TEXTAREA", "BUTTON", "A", "VIDEO"].includes(el.tagName)) return;
      e.preventDefault();
      bigRef.current?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (err && !states) return <div className="go"><div className="banner error">{err}</div></div>;
  if (!states) return <div className="go"><div className="go-card go-done"><p>Getting your list…</p></div></div>;

  return (
    <div className="go">
      <div className="go-top">
        <b style={{ color: "var(--text)" }}>{total ? `${doneCount} of ${total}` : "Go"}</b>
        <div className="go-bar"><div style={{ width: `${total ? (doneCount / total) * 100 : 100}%` }} /></div>
        {list.tasks.length > 0 && <span>about {minutesLeft(list.tasks)} min</span>}
        <label style={{ display: "inline-flex", gap: 6, alignItems: "center" }} title="From your warmed mailbox, only to people you said Looks good to, 9 to 17 on weekdays where they live. A reply stops it.">
          <input type="checkbox" checked={autoEmail} onChange={(e) => void guard(async () => { await must(await post({ action: "auto_email", on: e.target.checked })); await load(); })} /> Emails send by themselves
        </label>
        <Link className="go-link" href="/people/prepare">Full list</Link>
      </div>
      {err && <div className="banner error" onClick={() => setErr(null)} style={{ marginBottom: 12 }}>{err}</div>}
      {showReplies && <Replies profiles={profiles} stopName={states[0]?.lastAccepted?.name ?? null} close={closeReplies} saved={async (text) => { closeReplies(); setToast({ text }); await load(); }} />}
      {!cur && !showReplies && <Finished list={list} states={states} open={open || sendNow} autoEmail={autoEmail} sendNow={() => setSendNow(true)} refresh={() => void guard(async () => { setDone(new Set()); setWatched(new Set()); setDoneCount(0); await load(); })} />}
      {cur?.kind === "watch" && (
        <Watch key={cur.key} i={cur.i} profiles={profiles} busy={busy} good={() => big?.()} reload={load}
          notFit={(why) => void guard(async () => {
            await must(await fetch(`/api/people/${cur.i.id}/value`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "no", plan: { feedback: `Not a fit: ${why}` } }) }));
            setGone((g) => new Set(g).add(cur.i.id));
            setDoneCount((n) => n + 1);
            setToast({ text: `${cur.i.name}: off the board` });
          })} />
      )}
      {cur?.kind === "send" && (
          <div className="go-card" key={cur.key}>
            <h1 className="go-step">Send on {cur.t.channel}</h1>
            <Who name={cur.i.name} company={cur.i.company} extra={cur.i.label} />
            <div className="go-msg">{cur.t.subject ? `${cur.t.subject}\n\n` : ""}{cur.t.body}</div>
            <button type="button" className="go-big" disabled={busy} onClick={() => big?.()}>Copy and open {cur.t.channel}<kbd>Enter</kbd></button>
            <p className="go-tip">{tipFor(cur.t, cur.i.step)}</p>
            <div className="go-low">
              <button type="button" className="go-link" disabled={busy} title="A closed DM, an account that is gone" onClick={() => void guard(async () => {
                await must(await post({ id: cur.i.id, step: cur.i.step, ch: cur.t.ch, action: "skip" }));
                finish(cur.key);
                setToast({ text: `${cur.i.name}: skipped on ${cur.t.channel}`, undo: async () => { await must(await post({ id: cur.i.id, step: cur.i.step, ch: cur.t.ch, action: "undo" })); unfinish(cur.key); } });
              })}>I can&apos;t send on this one</button>
              {cur.t.ch === "instagram" && (
                <label className="dim" style={{ display: "inline-flex", gap: 6, alignItems: "center" }} title="You talked before on your old account, so there is no message request">
                  <input type="checkbox" checked={cur.i.ig_old} disabled={busy} onChange={(e) => void guard(async () => { await must(await post({ id: cur.i.id, action: "ig_old", on: e.target.checked })); await load(); })} /> From my old account
                </label>
              )}
              <Link className="go-link" href={`/people/${cur.i.id}`} target="_blank">Their card</Link>
            </div>
          </div>
      )}
      {cur?.kind === "connect" && (
          <div className="go-card" key={cur.key}>
            <h1 className="go-step">Connect on LinkedIn</h1>
            <Who name={cur.c.name} company={cur.c.company ?? null} />
            <button type="button" className="go-big" disabled={busy} onClick={() => big?.()}>Open LinkedIn<kbd>Enter</kbd></button>
            <p className="go-tip">Click Connect, with no note. That&apos;s it.</p>
          </div>
      )}
      {cur?.kind === "contact" && <Contact key={cur.key} id={cur.c.id} name={cur.c.name} href={cur.c.href} card={cur.c.card} profiles={profiles} profile={profiles.linkedin} done={(text) => { finish(cur.key); setToast({ text: `${cur.c.name}: ${text}` }); }} />}
      {cur?.kind === "ask" && <Ask key={cur.key} id={cur.p.id} name={cur.p.name} company={cur.p.company} reply={cur.p.reply} ask={cur.p.ask} saved={async () => { await load(); }} skip={() => finish(cur.key)} />}
      {cur?.kind === "loom" && <Loom key={cur.key} id={cur.p.id} name={cur.p.name} company={cur.p.company} ready={cur.p.ready} saved={async () => { await load(); }} skip={() => finish(cur.key)} />}
      {cur?.kind === "page" && (
        <div className="go-card" key={cur.key}>
          <h1 className="go-step">Send them their page</h1>
          <Who name={cur.p.name} company={cur.p.company} />
          {cur.p.sendHref
            ? <a className="go-big" href={cur.p.sendHref} target="_blank" rel="noreferrer" onClick={() => void guard(async () => { await must(await post({ id: cur.p.id, action: "page_sent" })); finish(cur.key); await load(); })}>Send on WhatsApp</a>
            : <button type="button" className="go-big" disabled={busy || !cur.p.pageUrl} onClick={() => void guard(async () => { await navigator.clipboard.writeText(cur.p.pageUrl!); await must(await post({ id: cur.p.id, action: "page_sent" })); finish(cur.key); setToast({ text: `${cur.p.name}: link copied. Send it where you talk.` }); await load(); })}>Copy the link</button>}
          <div className="go-low">{cur.p.pageUrl && <a className="go-link" href={cur.p.pageUrl} target="_blank" rel="noreferrer">See the page first</a>}</div>
        </div>
      )}
      {cur?.kind === "checkin" && (
        <div className="go-card" key={cur.key}>
          <h1 className="go-step">Check in on WhatsApp</h1>
          <Who name={cur.p.name} company={cur.p.company} extra="Once a week" />
          <div className="go-msg">{cur.p.text}</div>
          {cur.p.href && <a className="go-big" href={cur.p.href} target="_blank" rel="noreferrer" onClick={() => void guard(async () => { await must(await post({ id: cur.p.id, action: "checkin_done" })); finish(cur.key); })}>Open WhatsApp</a>}
        </div>
      )}
      {toast && (
        <div className="go-toast">
          <Check size={14} style={{ color: "var(--good)" }} /> {toast.text}
          {toast.undo && <button type="button" className="go-link" disabled={busy} onClick={() => void guard(toast.undo!)}>Undo</button>}
          <button type="button" className="go-link" onClick={() => setToast(null)} aria-label="Close">×</button>
        </div>
      )}
    </div>
  );
}

/** Open each inbox in the right account: looking is his, reading the screenshot is the Mac's. Nothing here ever logs in to anything. */
const INBOXES = [
  { label: "Instagram requests", href: "https://www.instagram.com/direct/requests/", ch: "instagram" },
  { label: "Instagram inbox", href: "https://www.instagram.com/direct/inbox/", ch: "instagram" },
  { label: "LinkedIn messages", href: "https://www.linkedin.com/messaging/", ch: "linkedin" },
  { label: "New LinkedIn connections", href: "https://www.linkedin.com/mynetwork/invite-connect/connections/", ch: "linkedin" },
  { label: "Facebook messages", href: "https://www.facebook.com/messages/", ch: "facebook" },
];

export function Replies({ profiles, stopName, close, saved }: { profiles: Record<string, string>; stopName: string | null; close: () => void; saved: (text: string) => Promise<void> }) {
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [read, setRead] = useState<InboxRead | null>(null);
  const [pick, setPick] = useState<Record<string, "reply" | "no" | "skip">>({});
  const add = (list: FileList | File[] | null | undefined) => {
    const imgs = Array.from(list ?? []).filter((f) => f.type.startsWith("image/"));
    if (imgs.length) { setFiles((f) => [...f, ...imgs]); setRead(null); setNote(null); }
  };
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => add(e.clipboardData?.files);
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);
  const readThem = async () => {
    setBusy(true); setNote(null);
    try {
      const body = new FormData();
      for (const f of files) body.append("images", f);
      const r = await fetch("http://127.0.0.1:3007/api/local/replies", { method: "POST", body });
      const j = (await r.json().catch(() => ({}))) as InboxRead & { error?: string };
      if (!r.ok) { setNote(j.error ?? "Could not read them. Try again."); return; }
      setRead(j);
      setPick(Object.fromEntries(j.replied.map((x) => [x.id, x.intent === "no" ? "no" : "reply"])));
    } catch { setNote("Screenshots are read on your Mac, and it isn't answering. Is the worker running?"); }
    finally { setBusy(false); }
  };
  const saveAll = async () => {
    if (!read) return;
    setBusy(true); setNote(null);
    try {
      let n = 0;
      for (const x of read.replied) {
        const p = pick[x.id];
        if (p === "skip") continue;
        const r = await post(p === "no" ? { id: x.id, action: "said_no", said: x.said } : { id: x.id, action: "replied", channel: x.platform, said: x.said });
        if (!r.ok) throw new Error(`Could not save ${x.name}. Try again.`);
        n++;
      }
      for (const a of read.accepted) {
        const r = await post({ id: a.id, action: "accepted" });
        if (!r.ok) throw new Error(`Could not save ${a.name}. Try again.`);
        n++;
      }
      await saved(n ? `${n} saved` : "Nothing new");
    } catch (e) { setNote(e instanceof Error ? e.message : "Could not save. Try again."); }
    finally { setBusy(false); }
  };
  return (
    <div className="go-card">
      <h1 className="go-step">Who replied?</h1>
      {!read && (
        <>
          <p className="go-tip">Open each inbox, take a screenshot (⌘⇧4), paste it here (⌘V). The Mac reads them for you.{stopName ? <> On your connections, stop at <b>{stopName}</b>.</> : null}</p>
          <div className="go-why">{INBOXES.map((b) => <button key={b.label} type="button" className="chip" onClick={() => void openIn(b.href, profiles[b.ch])}>{b.label} <ArrowUpRight size={11} /></button>)}</div>
          <div className="go-drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); add(e.dataTransfer.files); }}>
            {files.length ? `${files.length} screenshot${files.length > 1 ? "s" : ""} here. Add more, or press the button.` : "Paste or drop your screenshots here"}
          </div>
          <button type="button" className="go-big" disabled={busy || !files.length} onClick={() => void readThem()}>{busy ? "Reading them, about a minute…" : "Read them"}</button>
        </>
      )}
      {read && (
        <>
          {!read.replied.length && !read.accepted.length && <p className="go-tip">Nobody new in those screenshots.</p>}
          <div className="stack" style={{ gap: 10, marginTop: 14 }}>
            {read.replied.map((x) => (
              <div key={x.id} className="go-msg" style={{ marginTop: 0 }}>
                <b>{x.name}</b>{x.platform && <span className="dim"> · {x.platform}</span>}
                <div style={{ margin: "4px 0 8px" }}>{x.said}</div>
                <div className="go-why" style={{ marginTop: 0 }}>
                  {([["reply", "They answered"], ["no", "They said no"], ["skip", "Not them, ignore"]] as const).map(([v, label]) => (
                    <button key={v} type="button" className="chip" style={pick[x.id] === v ? { background: "var(--ember)", color: "#fff" } : undefined} onClick={() => setPick((c) => ({ ...c, [x.id]: v }))}>{label}</button>
                  ))}
                </div>
              </div>
            ))}
          </div>
          {read.accepted.length > 0 && <p className="go-tip">Accepted on LinkedIn: {read.accepted.map((a) => a.name).join(", ")}</p>}
          <button type="button" className="go-big" disabled={busy} onClick={() => void saveAll()}>{read.replied.length || read.accepted.length ? "Save these" : "Next"}</button>
        </>
      )}
      <div className="go-low">
        <button type="button" className="go-link" onClick={close}>Nothing new: next</button>
        {read && <button type="button" className="go-link" onClick={() => { setRead(null); setFiles([]); }}>Start over</button>}
      </div>
      {note && <p className="go-tip">{note}</p>}
    </div>
  );
}

function Who({ name, company, extra }: { name: string; company: string | null; extra?: string }) {
  return <p className="go-who"><b>{name}</b>{company && <span> · {company}</span>}{extra && <span> · {extra}</span>}</p>;
}

function Watch({ i, profiles, busy, good, notFit, reload }: { i: Item; profiles: Record<string, string>; busy: boolean; good: () => void; notFit: (why: string) => void; reload: () => Promise<void> }) {
  const [no, setNo] = useState(false);
  const [fix, setFix] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  // the next clip starts by itself; a browser that says no just leaves the play button
  useEffect(() => { video.current?.play().catch(() => {}); }, []);
  const lang = async (l: "sv" | "en") => {
    if (l === i.lang) return;
    await post({ id: i.id, action: "language", lang: l });
    await reload();
  };
  return (
    <div className="go-card">
      <div className={i.clip?.url ? "go-watch" : undefined}>
        {i.clip?.url && <video ref={video} src={i.clip.url} poster={i.clip.poster ?? undefined} controls playsInline preload="auto" />}
        <div>
          {i.newPerson && <Chip tone="good">New</Chip>}
          <h1 className="go-step" style={i.newPerson ? { marginTop: 8 } : undefined}>Is this clip good?</h1>
          <Who name={i.name} company={i.company} />
          {i.sells && <p className="go-tip">They sell: {i.sells}</p>}
          {i.clip_note && <div className="banner gold" style={{ margin: "12px 0 0", fontSize: 14 }}>{i.clip_note}</div>}
          <button type="button" className="go-big" disabled={busy} onClick={good}>Looks good<kbd>Enter</kbd></button>
          {!no
            ? <div className="go-low"><button type="button" className="go-link" onClick={() => setNo(true)}>Not a fit</button></div>
            : <div className="go-why">{NOT_FIT.map((why) => <button key={why} type="button" className="chip" disabled={busy} onClick={() => notFit(why)}>{why}</button>)}</div>}
          <div style={{ marginTop: 18 }}><Have have={i.have} profiles={profiles} /></div>
          <details style={{ marginTop: 14, fontSize: 14 }}>
            <summary className="dim" style={{ cursor: "pointer" }}>More: the message, the language, tell the Mac something</summary>
            <div className="go-msg" style={{ maxHeight: 180 }}>{(i.touches.find((t) => !t.done) ?? i.touches[0])?.body}</div>
            <div className="go-low">
              <span className="dim">Language</span>
              {(["sv", "en"] as const).map((l) => <button key={l} type="button" className="chip" style={i.lang === l ? { background: "var(--ember)", color: "#fff" } : undefined} disabled={busy} onClick={() => void lang(l)}>{l.toUpperCase()}</button>)}
              {i.source && <a className="go-link" href={i.source} target="_blank" rel="noreferrer">Source video</a>}
              <Link className="go-link" href={`/people/${i.id}`} target="_blank">Their card</Link>
            </div>
            <div className="go-field">
              <input className="input" placeholder="Something wrong in their leaks or card? Tell the Mac" value={fix} onChange={(e) => setFix(e.target.value)} />
              <Button disabled={!fix.trim()} onClick={() => void post({ id: i.id, action: "paste_context", text: fix }).then((r) => { setNote(r.ok ? "Saved. The Mac rewrites it within about 15 minutes." : "Could not save."); if (r.ok) setFix(""); })}>Send</Button>
            </div>
            {note && <p className="go-tip">{note}</p>}
          </details>
        </div>
      </div>
    </div>
  );
}

function Contact({ id, name, href, card, profiles, profile, done }: { id: string; name: string; href: string; card?: Need["have"]; profiles: Record<string, string>; profile?: string; done: (text: string) => void }) {
  const [text, setText] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const save = async (t: string) => {
    const r = await post({ id, action: "contact", text: t });
    const j = (await r.json().catch(() => ({}))) as { saved?: string[]; unread?: boolean; error?: string };
    if (!r.ok || j.unread) { setNote(j.unread ? "Nothing I could read in that. Paste an email, a website or a number." : j.error ?? "Could not save. Try again."); return; }
    done(j.saved?.length ? `saved ${j.saved.join(", ")}` : t ? "already on the card" : "nothing there");
  };
  return (
    <div className="go-card">
      <h1 className="go-step">They accepted: get their contact info</h1>
      <Who name={name} company={null} />
      <button type="button" className="go-big" onClick={() => void openIn(href, profile)}>Open their contact info <ArrowUpRight size={18} style={{ verticalAlign: "-2px" }} /></button>
      <p className="go-tip">Paste anything new here: email, website, number, Instagram or Facebook link.</p>
      <div className="go-field">
        <textarea className="input" rows={3} placeholder="Email, website, number, Instagram or Facebook link" value={text} onChange={(e) => setText(e.target.value)} />
        <Button variant="primary" disabled={!text.trim()} onClick={() => void save(text)}>Save</Button>
      </div>
      <div className="go-low"><button type="button" className="go-link" onClick={() => void save("")}>Nothing there</button></div>
      {card && <div style={{ marginTop: 14 }}><Have have={card} profiles={profiles} /></div>}
      <div className="go-low"><Link className="go-link" href={`/people/${id}`} target="_blank">Open their card</Link></div>
      {note && <p className="go-tip">{note}</p>}
    </div>
  );
}

function Ask({ id, name, company, reply, ask, saved, skip }: { id: string; name: string; company: string | null; reply: string | null; ask: string | null; saved: () => Promise<void>; skip: () => void }) {
  const [wa, setWa] = useState("");
  const [copied, setCopied] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  return (
    <div className="go-card">
      <Chip tone="good">They said yes</Chip>
      <h1 className="go-step" style={{ marginTop: 10 }}>Ask for their WhatsApp</h1>
      <Who name={name} company={company} />
      {reply && <div className="go-msg">{reply}</div>}
      <button type="button" className="go-big" disabled={!ask} onClick={() => { if (ask) void navigator.clipboard.writeText(ask).then(() => setCopied(true)); }}>{copied ? "Copied. Send it where they said yes" : "Copy the question"}</button>
      {ask && <p className="go-tip">{ask}</p>}
      <div className="go-field">
        <input className="input" placeholder="Their WhatsApp number, when you have it" value={wa} onChange={(e) => setWa(e.target.value)} />
        <Button variant="primary" disabled={!wa.trim()} onClick={() => void post({ id, action: "fill", text: wa }).then(async (r) => { if (r.ok) await saved(); else setNote("Could not save. Try again."); })}>Save</Button>
      </div>
      <div className="go-low"><button type="button" className="go-link" onClick={skip}>They&apos;re staying on this platform: next</button></div>
      {note && <p className="go-tip">{note}</p>}
    </div>
  );
}

function Loom({ id, name, company, ready, saved, skip }: { id: string; name: string; company: string | null; ready: boolean; saved: () => Promise<void>; skip: () => void }) {
  const [link, setLink] = useState("");
  const [note, setNote] = useState<string | null>(null);
  return (
    <div className="go-card">
      <h1 className="go-step">Record their Loom</h1>
      <Who name={name} company={company} />
      <a className="go-big" href={`/loom/${id}`} target="_blank" rel="noreferrer">{ready ? "Open the Loom card" : "Open the Loom card (still being written)"}</a>
      <p className="go-tip">Copy the notes into Loom's speaker notes, under 5 minutes. Then paste the link here.</p>
      <div className="go-field">
        <input className="input" placeholder="The Loom link" value={link} onChange={(e) => setLink(e.target.value)} />
        <Button variant="primary" disabled={!link.trim()} onClick={() => void fetch(`/api/people/${id}/value`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "loom", loom_id: link }) }).then(async (r) => { if (r.ok) { startStepsNow(); await saved(); } else setNote("Could not save. Try again."); })}>Put it on the page</Button>
      </div>
      <div className="go-low"><button type="button" className="go-link" onClick={skip}>Send the page without a Loom</button></div>
      {note && <p className="go-tip">{note}</p>}
    </div>
  );
}

function Finished({ list, states, open, autoEmail, sendNow, refresh }: { list: ReturnType<typeof buildTasks>; states: State[]; open: boolean; autoEmail: boolean; sendNow: () => void; refresh: () => void }) {
  const [sv, en] = [states[0]?.noVideo?.length ?? 0, states[1]?.noVideo?.length ?? 0];
  const needs = states.reduce((n, s) => n + (s.needs ?? []).filter((x) => x.held || x.hold.length || !x.have.email.length).length, 0);
  return (
    <div className="go-card go-done">
      <h2>{open ? "All done." : "Done for now."}</h2>
      {!open && list.sendLater > 0 && <p>{list.sendLater} messages go out at 16:00 Bali, when they&apos;re up.</p>}
      {open && <p>Nothing more to send today. New ones come up tomorrow.</p>}
      {list.overLimit.instagram > 0 && <p>{list.overLimit.instagram} Instagram messages wait for tomorrow: that&apos;s today&apos;s 50.</p>}
      {list.overLimit.connects > 0 && <p>{list.overLimit.connects} LinkedIn connects wait for tomorrow: that&apos;s today&apos;s 15.</p>}
      {list.emails > 0 && <p>{autoEmail ? `${list.emails} emails go by themselves.` : `${list.emails} emails are waiting: tick "Emails send by themselves" at the top.`}</p>}
      {!open && list.sendLater > 0 && <button type="button" className="go-big" style={{ maxWidth: 420, margin: "24px auto 0" }} onClick={sendNow}>Send them now anyway</button>}
      <div className="go-low" style={{ justifyContent: "center", marginTop: 22 }}>
        <button type="button" className="go-link" onClick={refresh}>Check for more</button>
        {sv > 0 && <Link className="go-link" href="/people/prepare?tab=novideo">{sv} Swedish without a video</Link>}
        {en > 0 && <Link className="go-link" href="/english/prepare?tab=novideo">{en} English without a video</Link>}
        {needs > 0 && <Link className="go-link" href="/people/prepare">{needs} with no email found</Link>}
      </div>
    </div>
  );
}
