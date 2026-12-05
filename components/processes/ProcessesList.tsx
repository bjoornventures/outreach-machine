"use client";

// /processes — every part of the business as a process (30 Oct 2026). Adam: "my entire business in there, all the
// rules, how it's working … so that we can fill it out as we go." One card per process: its steps, how many run on
// the Mac and how many need Adam, and the review steps. A new process starts empty; steps are added inside.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { PageHead, Button } from "@/components/hub";
import type { ProcessCard } from "@/lib/processes";

export default function ProcessesList() {
  const [list, setList] = useState<ProcessCard[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    const res = await fetch("/api/processes");
    const d = await res.json();
    if (!res.ok) { setErr(d.error ?? "Could not load"); return; }
    setList(d.processes);
  }, []);
  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);

  async function create() {
    const title = window.prompt("Name of the new process (e.g. Sales calls, Client delivery)");
    if (!title?.trim()) return;
    const res = await fetch("/api/processes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title }) });
    const d = await res.json();
    if (!res.ok) { setErr(d.error ?? "Could not create"); return; }
    window.location.href = `/processes/${d.process.slug}`;
  }

  return (
    <>
      <PageHead title="Processes" subtitle="How the business runs, step by step: what the Mac does, what you do, the rules and the knowledge behind each."
        actions={<Button variant="primary" onClick={() => void create()}><Plus size={13} /> New process</Button>} />
      {err && <div className="banner error">{err}</div>}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 12, maxWidth: 1100 }}>
        {(list ?? []).map((p) => (
          <Link key={p.id} href={`/processes/${p.slug}`} className="card" style={{ padding: 16, textDecoration: "none", color: "inherit", display: "block" }}>
            <b style={{ fontSize: 16 }}>{p.title}</b>
            {p.summary && <div className="dim" style={{ fontSize: 13, marginTop: 6, lineHeight: 1.45 }}>{p.summary}</div>}
            <div style={{ display: "flex", gap: 10, marginTop: 12, fontSize: 12, flexWrap: "wrap" }} className="dim">
              <span>{p.steps} steps</span><span>{p.mac} automated</span><span>{p.you} with you</span><span>{p.review} review</span>
              {p.knowledge.length > 0 && <span>{p.knowledge.length} knowledge pages</span>}
            </div>
            {p.steps > 0 && (
              <div style={{ display: "flex", height: 5, borderRadius: 5, overflow: "hidden", marginTop: 10, background: "var(--line)" }} title="automated vs with you">
                <div style={{ width: `${(p.mac / p.steps) * 100}%`, background: "var(--good)" }} />
              </div>
            )}
          </Link>
        ))}
      </div>
    </>
  );
}
