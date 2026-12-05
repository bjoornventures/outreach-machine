"use client";

// Loom follow-ups (14 Nov 2026). Adam: "a very simple system where I can see everything, just go through them one by one, already have a drafted
// message for them, so I can just click one button to open the platform … and just send the follow-up."
// One person on the screen: where it stands, what they last said, the message. One button a platform: it copies the words, opens the chat and
// goes green (on the record as sent). The list of everyone is on top; press a name to go there. Back and Next walk it.

import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { PageHead, Button } from "@/components/hub";
import { openIn } from "@/components/people/SendView";
import { copyWords } from "@/lib/copy-words";

type Card = {
  id: string; contact_id: string; name: string; company: string | null; stands: string | null; they_said: string | null;
  body: string; subject: string | null; email_to: string | null; status: "todo" | "sent" | "skipped"; sent_on: string[]; channels: { ch: string; url: string }[]; page: string | null;
};
const LABEL: Record<string, string> = { email: "Email", instagram: "Instagram", linkedin: "LinkedIn", facebook: "Facebook", whatsapp: "WhatsApp", x: "X", other: "Other" };
const post = (body: object) => fetch("/api/loom-followups", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export default function LoomFollowups() {
  const [cards, setCards] = useState<Card[] | null>(null);
  const [idx, setIdx] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch("/api/loom-followups").catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (!r?.ok) { setErr((j as { error?: string }).error ?? "Could not load"); return; }
    const list = (j as { cards: Card[] }).cards;
    setCards(list);
    setIdx((i) => {
      if (i < list.length && list[i]?.status === "todo") return i;
      const first = list.findIndex((c) => c.status === "todo");
      return first >= 0 ? first : Math.min(i, Math.max(0, list.length - 1));
    });
  }, []);
  useEffect(() => { void load(); }, [load]);

  const card = cards?.[idx] ?? null;
  useEffect(() => { setText(card?.body ?? ""); }, [card?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const update = (id: string, patch: Partial<Card>) => setCards((cs) => cs?.map((c) => (c.id === id ? { ...c, ...patch } : c)) ?? cs);

  async function send(ch: { ch: string; url: string }) {
    if (!card || busy) return;
    await copyWords(text);
    void openIn(ch.url);
    if (card.sent_on.includes(ch.ch)) return; // already green: just open it again
    setBusy(true);
    const r = await post({ id: card.id, action: "sent", channel: ch.ch, body: text }).catch(() => null);
    setBusy(false);
    if (!r?.ok) { setErr("Could not save that it was sent. The words are copied and the chat is open."); return; }
    update(card.id, { status: "sent", sent_on: [...card.sent_on, ch.ch], body: text });
  }
  async function undo() {
    if (!card) return;
    await post({ id: card.id, action: "unsent" });
    update(card.id, { status: "todo", sent_on: [] });
  }
  async function skip() {
    if (!card) return;
    await post({ id: card.id, action: "skip" });
    update(card.id, { status: "skipped" });
    setIdx((i) => Math.min(i + 1, (cards?.length ?? 1) - 1));
  }
  async function saveText() {
    if (!card || text.trim() === card.body.trim()) return;
    await post({ id: card.id, action: "edit", body: text });
    update(card.id, { body: text });
  }

  const left = cards?.filter((c) => c.status === "todo").length ?? 0;
  return (
    <div style={{ maxWidth: 720 }}>
      <PageHead title="Loom follow-ups" subtitle={cards ? (left ? `${left} to send · one at a time` : "All done 🎉") : "Loading…"} />
      {err && <div className="banner error" style={{ marginBottom: 12 }} onClick={() => setErr(null)}>{err}</div>}

      {cards && cards.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 16 }}>
          {cards.map((c, i) => (
            <button key={c.id} type="button" className="chip" onClick={() => setIdx(i)}
              style={{ fontWeight: i === idx ? 700 : 400, outline: i === idx ? "2px solid var(--ember)" : "none", opacity: c.status === "skipped" ? 0.5 : 1,
                color: c.status === "sent" ? "var(--good)" : undefined }}>
              {c.status === "sent" && <Check size={12} />} {c.name}
            </button>
          ))}
        </div>
      )}

      {card && (
        <div className="card" style={{ padding: 20, display: "grid", gap: 14 }}>
          <div>
            <div style={{ fontSize: 22, fontWeight: 700 }}>{card.name}</div>
            {card.company && <div style={{ color: "var(--muted)" }}>{card.company}</div>}
          </div>
          {card.stands && <div style={{ fontSize: 15 }}>{card.stands}</div>}
          {card.they_said && (
            <div style={{ borderLeft: "3px solid var(--line-2)", paddingLeft: 12, color: "var(--muted)", fontStyle: "italic" }}>“{card.they_said}”</div>
          )}
          <div>
            <div style={{ fontSize: 13, color: "var(--muted)", marginBottom: 6 }}>Your message{card.email_to ? ` · to ${card.email_to}` : ""}{card.subject ? ` · subject: ${card.subject}` : ""}</div>
            <textarea value={text} onChange={(e) => setText(e.target.value)} onBlur={() => void saveText()} rows={Math.max(4, text.split("\n").length + 1)}
              style={{ width: "100%", fontSize: 16, lineHeight: 1.5, padding: 12, borderRadius: 10, border: "1px solid var(--line-2)", background: "var(--bg)", color: "inherit", resize: "vertical" }} />
          </div>
          <div style={{ display: "grid", gap: 8 }}>
            {card.channels.length === 0 && <div style={{ color: "var(--muted)" }}>No platform link on the card. Open their card in the CRM.</div>}
            {card.channels.map((ch) => {
              const green = card.sent_on.includes(ch.ch);
              return (
                <button key={ch.ch} type="button" disabled={busy} onClick={() => void send(ch)}
                  style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8, padding: "14px 16px", borderRadius: 12, fontSize: 16, fontWeight: 600, cursor: "pointer",
                    border: `1px solid ${green ? "var(--good)" : "var(--ember)"}`, background: green ? "var(--good-soft)" : "var(--ember)", color: green ? "var(--good)" : "#fff" }}>
                  {green ? <><Check size={16} /> Sent on {LABEL[ch.ch] ?? ch.ch}</> : <>Copy + open {LABEL[ch.ch] ?? ch.ch}</>}
                </button>
              );
            })}
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <Button onClick={() => setIdx((i) => Math.max(0, i - 1))} disabled={idx === 0}><ArrowLeft size={14} /> Back</Button>
            <Button variant="primary" onClick={() => setIdx((i) => Math.min((cards?.length ?? 1) - 1, i + 1))} disabled={idx >= (cards?.length ?? 1) - 1}>Next <ArrowRight size={14} /></Button>
            <span style={{ flex: 1 }} />
            {card.status === "sent" ? <Button variant="ghost" onClick={() => void undo()}>Not sent</Button>
              : card.status === "todo" ? <Button variant="ghost" onClick={() => void skip()}>Skip</Button> : <span style={{ color: "var(--muted)" }}>Skipped</span>}
            <a className="chip" href={`/people/${card.contact_id}`} target="_blank" rel="noreferrer">Their card</a>
          </div>
        </div>
      )}
      {cards && cards.length === 0 && <div className="card" style={{ padding: 20 }}>Nothing to send right now.</div>}
    </div>
  );
}
