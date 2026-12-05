"use client";

// /people/pipeline — the Dream 100 as a board you DRAG (29 Oct 2026). Adam: "one is where I haven't
// done anything. One is where I create value for them. So that I can just drag them in there, the ones
// I want to create value for today … if you just do that automatically, that would probably be even
// better, but I want to see it visually so I know what's happening. Then once I've sent the message or
// had a conversation … they go into the CRM."
//
//   Not started     on the Dream 100, nothing made (value_plan queued, no queued_at)
//   Create value    dropped here = the Mac makes it (clip, leaks, message); within ~5 min, cards update live
//   Ready to send   watch it, copy the message, tick the channels it went out on
//   Sent            waiting for a reply (a "sent on" tick moves the card here by itself)
//   Replied         they answered: the card is in the CRM now
//
// Cards move forward by drag; a card opens the person in the drawer (value first). Add person is here: someone
// added by hand goes straight to Create value (3 Nov 2026, Adam: "the only thing I would do in the Dream 100 tab is add a new person").

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Search, Check, Loader2 } from "lucide-react";
import { Button, PageHead, Input } from "@/components/hub";
import { PersonDrawer, sendable } from "@/components/people/PersonDrawer";
import { QuickAddDrawer } from "@/components/people/QuickAddDrawer";
import { timeAgo } from "@/components/tracking-ui";
import type { PersonRow } from "@/lib/people";
import { REPLIED } from "@/lib/crm";
import { pointersFailed, type Pointers, type ValuePlan } from "@/lib/value-plan";

type Col = "todo" | "making" | "ready" | "sent" | "replied";
// Where replies land that Gmail cannot see: one tap each in the morning, then drag who answered.
const INBOXES = [
  { label: "Instagram", href: "https://www.instagram.com/direct/inbox/" },
  { label: "LinkedIn", href: "https://www.linkedin.com/messaging/" },
  { label: "Facebook", href: "https://www.facebook.com/messages/" },
  { label: "WhatsApp", href: "https://web.whatsapp.com/" },
];
const COLS: { key: Col; label: string; hint: string }[] = [
  { key: "todo", label: "Not started", hint: "Drag to Create value when you want their clip made" },
  { key: "making", label: "Create value", hint: "The Mac finds every channel, makes the clip, leaks and messages, one at a time" },
  { key: "ready", label: "Ready to send", hint: "Comes up on Send today" },
  { key: "sent", label: "Sent", hint: "Answers go in their conversation" },
  { key: "replied", label: "Replied", hint: "Record the Loom. They join the CRM when they book a call" },
];
const ORDER: Col[] = COLS.map((c) => c.key);

const colOf = (p: ValuePlan): Col | null =>
  p.status === "queued" ? (p.queued_at ? "making" : "todo")
  : p.status === "preparing" || p.status === "failed" ? "making"
  : p.status === "ready" || p.status === "approved" ? "ready"
  : p.status === "sent" ? "sent"
  : REPLIED.includes(p.status) ? "replied"
  : null;   // skipped / no: parked

/** Nothing to watch and nothing sent: not ready to send, whatever the status says (3 Nov 2026). The reason and the ways out are on Prepare, step 4 No video. */
const noVideo = (r: PersonRow) => {
  const v = r.value_plan;
  return ["ready", "approved"].includes(v.status) && !v.asset_url && !v.no_video_ok_at && !Object.keys(v.sent_on ?? {}).some((k) => k !== "linkedin");
};

/** A "no" on a pointer parks the card unless value is already out the door. */
const isParked = (r: PersonRow) => !colOf(r.value_plan) || (pointersFailed(r.pointers) && ["todo", "making"].includes(colOf(r.value_plan)!));

function Dots({ p }: { p: Pointers }) {
  const dot = (v: Pointers["face"], label: string) => (
    <span key={label} title={`${label}: ${v ?? "not checked"}`} style={{
      display: "inline-block", width: 7, height: 7, borderRadius: 7, marginRight: 3,
      background: v === "yes" ? "var(--good)" : v === "no" ? "var(--bad)" : "transparent",
      border: `1px solid ${v === "yes" ? "var(--good)" : v === "no" ? "var(--bad)" : "var(--line-2)"}`,
    }} />
  );
  return <span style={{ whiteSpace: "nowrap" }}>{dot(p.face, "Face")}{dot(p.buyer, "Buyer")}{dot(p.money, "Money")}</span>;
}

/** The one line under the name: what is happening to this card right now. */
function cardLine(r: PersonRow): { text: string; tone: string; spin?: boolean } | null {
  const v = r.value_plan;
  if (pointersFailed(r.pointers)) return { text: "a pointer is a no", tone: "var(--bad)" };
  if (v.status === "queued" && v.contact_needed) return { text: `needs contact info: ${v.contact_needed.missing[0] ?? ""}`, tone: "var(--gold)" };
  if (v.status === "queued" && v.queued_at) return { text: `waiting for the Mac · ${timeAgo(v.queued_at)}`, tone: "var(--faint)", spin: true };
  if (v.status === "preparing") return { text: "making the clip and message…", tone: "var(--gold)", spin: true };
  if (v.status === "failed") return { text: `failed: ${(v.error ?? "").slice(0, 60)}`, tone: "var(--bad)" };
  if (v.status === "ready") return { text: v.kind === "clip" && !v.asset_url ? "no clip yet: review" : "watch it, then send", tone: "var(--gold)" };
  if (v.status === "approved") return { text: "send it", tone: "var(--ember-ink)" };
  if (v.status === "sent" && v.sent_at) return { text: `sent ${timeAgo(v.sent_at)}`, tone: "var(--faint)" };
  if (v.status === "loom_owed" || v.status === "yes") return { text: "record the Loom", tone: "var(--gold)" };
  if (v.status === "page_live") return { text: "page sent", tone: "var(--faint)" };
  if (v.status === "booked") return { text: "call booked", tone: "var(--good)" };
  return null;
}

function SentOn({ r }: { r: PersonRow }) {
  const sent = r.value_plan.sent_on ?? {};
  const on = sendable(r).filter((c) => sent[c.key]);
  if (!on.length) return null;
  return <div style={{ fontSize: 11.5, color: "var(--good)", marginTop: 4 }}><Check size={11} style={{ verticalAlign: -1 }} /> {on.map((c) => c.label).join(" · ")}</div>;
}

export default function PipelineView({ market = "sv" }: { market?: "sv" | "en" }) {
  const [rows, setRows] = useState<PersonRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [walk, setWalk] = useState<string[]>([]);   // frozen on open: a tick moves the card, not the drawer
  const [over, setOver] = useState<Col | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const dragId = useRef<string | null>(null);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    const res = await fetch(`/api/people?relationship=all&dream100=1&market=${market}&limit=500`);
    const d = await res.json();
    if (res.ok) setRows(d.rows as PersonRow[]);
    setLoading(false);
  }, [market]);
  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);

  const needle = q.trim().toLowerCase();
  const shown = useMemo(() => rows.filter((r) => !needle || [r.full_name, r.company, r.instagram_handle, r.value_plan.hook].some((x) => (x ?? "").toLowerCase().includes(needle))), [rows, needle]);
  const byCol = useCallback((c: Col) => shown.filter((r) => colOf(r.value_plan) === c && !isParked(r) && !noVideo(r))
    .sort((a, b) => (b.value_plan.prepared_at ?? b.created_at).localeCompare(a.value_plan.prepared_at ?? a.created_at)), [shown]);
  const parked = shown.filter(isParked);
  const withoutVideo = shown.filter((r) => noVideo(r) && !isParked(r));

  // Live while anything is being made: the card goes waiting → making → Ready on its own.
  const making = rows.some((r) => colOf(r.value_plan) === "making" && r.value_plan.status !== "failed");
  useEffect(() => {
    if (!making) return;
    const t = setInterval(() => void load(true), 15_000);
    return () => clearInterval(t);
  }, [making, load]);

  async function move(id: string, to: Col) {
    const r = rows.find((x) => x.id === id);
    if (!r) return;
    const from = colOf(r.value_plan);
    if (!from || from === to) return;
    if (ORDER.indexOf(to) < ORDER.indexOf(from)) { setNote("Cards only move forward. Open the card to change anything."); return; }
    if (to === "ready") { setNote("A card lands in Ready by itself when the Mac has made the value."); return; }
    // a drag says nothing about WHICH channel it went out on, and Send today would offer the first message again
    // (31 Oct 2026 review): the channel tick is the send
    if (to === "sent" && r.value_plan.cadence?.steps?.length) {
      setNote(`Send ${r.full_name}'s first message from Send today, or open the card and tick the channel it went out on. That is what moves it to Sent and plans the follow-ups.`);
      go(id);
      return;
    }
    setNote(null);
    const call = to === "making"
      ? fetch(`/api/people/${id}/value`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
      : fetch(`/api/people/${id}/value`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: to === "sent" ? "sent" : "yes" }) });
    // optimistic: the card jumps now, the server confirms on the reload
    const now = new Date().toISOString();
    setRows((rs) => rs.map((x) => x.id !== id ? x : { ...x, value_plan: { ...x.value_plan,
      ...(to === "making" ? { status: "queued", queued_at: now, error: null } : to === "sent" ? { status: "sent", sent_at: now } : { status: "yes", yes_at: now }) } as ValuePlan }));
    const res = await call;
    if (!res.ok) { const d = await res.json().catch(() => ({})); setNote((d as { error?: string }).error ?? "Could not move the card."); }
    if (to === "replied") setNote(`${r.full_name} replied: record the Loom. Once they book a call they are in the CRM.`);
    void load(true);
  }

  const go = (id: string) => {
    const r = rows.find((x) => x.id === id);
    const col = r ? colOf(r.value_plan) : null;
    setWalk((r && noVideo(r) && !isParked(r) ? withoutVideo : col && !isParked(r!) ? byCol(col) : parked).map((x) => x.id));
    setOpen(id);
  };
  const close = useCallback(() => setOpen(null), []);
  const onRow = useCallback((r: PersonRow) => setRows((rs) => rs.map((x) => (x.id === r.id ? r : x))), []);
  const walkRows = walk.map((id) => rows.find((r) => r.id === id)).filter((r): r is PersonRow => !!r);

  const counts = Object.fromEntries(ORDER.map((c) => [c, byCol(c).length])) as Record<Col, number>;

  return (
    <>
      <PageHead title={market === "en" ? "Pipeline · English" : "Pipeline · Swedish"}
        subtitle={loading ? "Loading…" : `${counts.todo} not started · ${counts.making} being made · ${counts.ready} ready to send · ${counts.sent} sent · ${counts.replied} replied`}
        actions={<Button variant="primary" onClick={() => setAdding(true)}>Add person</Button>} />
      {note && <div className="banner info" onClick={() => setNote(null)}>{note}</div>}

      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 14 }}>
        <div style={{ position: "relative", minWidth: 260, flex: "0 1 320px" }}>
          <Search size={14} style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "var(--faint)" }} />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, company…" style={{ paddingLeft: 30 }} />
        </div>
      </div>

      <div className="board" style={{ display: "grid", gridTemplateColumns: "repeat(5, minmax(190px, 1fr))" }}>
        {COLS.map((c) => {
          const list = byCol(c.key);
          return (
            <div key={c.key} className="board-col"
              onDragOver={(e) => { e.preventDefault(); if (over !== c.key) setOver(c.key); }}
              onDragLeave={() => setOver((o) => (o === c.key ? null : o))}
              onDrop={(e) => { e.preventDefault(); setOver(null); const id = dragId.current; dragId.current = null; if (id) void move(id, c.key); }}
              style={over === c.key ? { outline: "2px dashed var(--ember)", outlineOffset: -2 } : undefined}>
              <h3>{c.label} <span className="dim">{list.length}</span></h3>
              <div className="dim" style={{ fontSize: 11.5, margin: "-4px 2px 8px" }}>{c.hint}</div>
              {c.key === "sent" && (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", margin: "0 2px 8px", fontSize: 11.5 }}>
                  {INBOXES.map((b) => <a key={b.label} href={b.href} target="_blank" rel="noreferrer" className="chip" style={{ fontSize: 11.5 }}>{b.label}</a>)}
                </div>
              )}
              {list.map((r) => {
                const line = cardLine(r);
                return (
                  <button key={r.id} type="button" className="card" draggable
                    onDragStart={(e) => { dragId.current = r.id; e.dataTransfer.effectAllowed = "move"; }}
                    onClick={() => go(r.id)} style={{ cursor: "grab" }}>
                    <div className="card-top"><b className="clamp2">{r.full_name}</b><Dots p={r.pointers} /></div>
                    <div className="dim clamp2" style={{ fontSize: 12 }}>{r.company || r.headline || ""}</div>
                    {r.value_plan.poster_url && (c.key === "ready" || c.key === "sent") && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={r.value_plan.poster_url} alt="" style={{ width: "100%", height: 90, objectFit: "cover", objectPosition: "center 22%", borderRadius: 8, marginTop: 6, border: "1px solid var(--line)" }} />
                    )}
                    {line && <div style={{ fontSize: 12, color: line.tone, marginTop: 4 }}>{line.spin && <Loader2 size={11} className="animate-spin" style={{ verticalAlign: -1, marginRight: 3 }} />}{line.text}</div>}
                    <SentOn r={r} />
                  </button>
                );
              })}
              {!list.length && <div className="dim" style={{ padding: "8px 4px", fontSize: 12 }}>Nobody here</div>}
            </div>
          );
        })}
      </div>

      {withoutVideo.length > 0 && (
        <div className="dim" style={{ marginTop: 14, fontSize: 13 }}>
          <Link href={`${market === "en" ? "/english/prepare" : "/people/prepare"}#novideo`}>No video ({withoutVideo.length})</Link>: {withoutVideo.map((r, i) => <span key={r.id}>{i ? ", " : ""}<a href={`/people/${r.id}`} onClick={(e) => { e.preventDefault(); go(r.id); }} title={r.value_plan.no_clip_why ?? undefined}>{r.full_name}</a></span>)}
        </div>
      )}
      {parked.length > 0 && (
        <div className="dim" style={{ marginTop: 14, fontSize: 13 }}>
          Parked ({parked.length}): {parked.map((r, i) => <span key={r.id}>{i ? ", " : ""}<a href={`/people/${r.id}`} onClick={(e) => { e.preventDefault(); go(r.id); }}>{r.full_name}</a></span>)}
        </div>
      )}

      <PersonDrawer rows={walkRows} id={open} mode="pipeline" onClose={close} onPick={setOpen} onRow={onRow} />
      <QuickAddDrawer open={adding} onClose={() => setAdding(false)} defaults={{ dream100: true, relationship: "lead", ...(market === "en" ? { market: "en", language: "en" } : {}) }}
        onCreated={(p) => { setNote(`${p.full_name ?? "They"} added. The Mac is making their clip.`); void fetch(`/api/people/${p.id}/value`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).then(() => load(true)); }} />
    </>
  );
}
