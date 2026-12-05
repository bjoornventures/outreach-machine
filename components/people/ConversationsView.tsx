"use client";

// Conversations (6 Nov 2026). Adam: "I don't know where to go or what to do to get to Mattias's page and paste this … easy for me to search up people,
// get to the right cards, open up their thing and basically get my next step." One place: find anyone (or add someone new), and see who is waiting
// for an answer. Each row opens their card on the They wrote box (components/people/TalkBox.tsx).

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Search, UserPlus } from "lucide-react";
import { PageHead, Button } from "@/components/hub";
import { talkLabel } from "@/lib/talk-shared";

type Row = { id: string; name: string; company: string | null; channel: string; body: string; at: string; who: "them" | "you" };
type Hit = { id: string; full_name: string | null; company: string | null; dream100?: boolean; relationship?: string };

const ago = (at: string) => {
  const m = Math.round((Date.now() - Date.parse(at)) / 60_000);
  return m < 60 ? `${Math.max(1, m)} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
};

/** The same name, whatever the case or spacing. */
const same = (a: string, b: string) => a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();

function List({ rows, empty }: { rows: Row[]; empty: string }) {
  if (!rows.length) return <div className="dim" style={{ fontSize: 14 }}>{empty}</div>;
  return (
    <div className="stack" style={{ gap: 6 }}>
      {rows.map((r) => (
        <Link key={r.id} href={`/people/${r.id}#talk`} className="card" style={{ padding: "10px 14px", display: "block" }}>
          <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
            <b style={{ fontSize: 15 }}>{r.name}</b>
            {r.company && <span className="dim" style={{ fontSize: 13 }}>{r.company}</span>}
            <span style={{ flex: 1 }} />
            <span className="dim" style={{ fontSize: 12 }}>{r.who === "them" ? "They wrote" : "You wrote"} · {talkLabel(r.channel)} · {ago(r.at)}</span>
          </div>
          <div className="dim" style={{ fontSize: 13, marginTop: 4, overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>{r.body}</div>
        </Link>
      ))}
    </div>
  );
}

export default function ConversationsView() {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [lists, setLists] = useState<{ waiting: Row[]; recent: Row[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inp = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/talk").catch(() => null);
    if (!res?.ok) { setErr("Couldn't load the conversations. Reload the page."); return; }
    setLists(await res.json());
  }, []);
  useEffect(() => { const t = setTimeout(() => { void load(); inp.current?.focus(); }, 0); return () => clearTimeout(t); }, [load]);

  useEffect(() => {
    const s = q.trim();
    if (s.length < 2) { const t = setTimeout(() => setHits([]), 0); return () => clearTimeout(t); }
    const t = setTimeout(async () => {
      const res = await fetch(`/api/people?relationship=all&limit=8&q=${encodeURIComponent(s)}`).catch(() => null);
      if (res?.ok) setHits(((await res.json()) as { rows: Hit[] }).rows ?? []);
    }, 200);
    return () => clearTimeout(t);
  }, [q]);

  async function addNew() {
    setBusy(true); setErr(null);
    try {
      const res = await fetch("/api/talk", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "new", name: q }) });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? "Couldn't add them.");
      router.push(`/people/${j.id}#talk`);
    } catch (e) { setErr(e instanceof Error ? e.message : "Couldn't add them."); setBusy(false); }
  }

  return (
    <>
      <PageHead title="Conversations" subtitle="Someone wrote to you? Find them, paste what they wrote, get what to answer." />
      {err && <div className="banner bad" style={{ maxWidth: 760, marginBottom: 12 }}>{err}</div>}
      <div style={{ maxWidth: 760 }}>
        <div style={{ position: "relative", marginBottom: 6 }}>
          <Search size={16} style={{ position: "absolute", left: 12, top: 13, opacity: 0.5 }} />
          <input ref={inp} className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Who wrote? Type a name or a company"
            style={{ width: "100%", fontSize: 16, padding: "11px 12px 11px 36px" }}
            onKeyDown={(e) => { if (e.key === "Enter" && hits[0]) router.push(`/people/${hits[0].id}#talk`); }} />
        </div>
        {q.trim().length >= 2 && (
          <div className="stack" style={{ gap: 4, marginBottom: 18 }}>
            {hits.map((h) => (
              <Link key={h.id} href={`/people/${h.id}#talk`} className="card" style={{ padding: "9px 14px", display: "flex", gap: 8, alignItems: "baseline" }}>
                <b>{h.full_name ?? "Unnamed"}</b>
                {h.company && <span className="dim" style={{ fontSize: 13 }}>{h.company}</span>}
                <span style={{ flex: 1 }} />
                {h.dream100 && <span className="dim" style={{ fontSize: 12 }}>Dream 100</span>}
              </Link>
            ))}
            {/* someone by that exact name is already here: open them, no second card */}
            {!hits.some((h) => same(h.full_name ?? "", q)) && (
              <div style={{ marginTop: 4 }}>
                <Button small disabled={busy} onClick={() => void addNew()}><UserPlus size={13} /> New person: {q.trim()}</Button>
              </div>
            )}
          </div>
        )}

        <div style={{ fontSize: 16, fontWeight: 700, margin: "18px 0 8px" }}>Waiting for your answer{lists?.waiting.length ? ` (${lists.waiting.length})` : ""}</div>
        {!lists ? <div className="dim">Loading…</div> : <List rows={lists.waiting} empty="Nobody is waiting. When someone writes, find them above and paste it." />}

        <div style={{ fontSize: 16, fontWeight: 700, margin: "24px 0 8px" }}>Conversations, last 30 days</div>
        {lists && <List rows={lists.recent} empty="Nothing yet." />}
      </div>
    </>
  );
}
