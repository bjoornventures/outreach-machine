"use client";

// /processes/[slug] — one process: the overview first, the detail of one step below (30 Oct 2026). Adam: "an overview of
// the entire process and then go into the details of the steps … add a step between three and four … see where we can
// automate everything and where the review steps are … the knowledge base … SOPs, how everything's done."
//
// The flow shows every step with who does it (Mac = automated, you, or both) and a mark on the review steps; a + between
// two steps adds one there. Click a step to open it underneath. The knowledge pages that belong to the process sit at
// the bottom, read from the vault on the Mac.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ChevronDown, ChevronUp, Eye, Plus, X } from "lucide-react";
import { PageHead, Button, Chip, Input, Textarea } from "@/components/hub";
import { StepEditor } from "@/components/processes/StepEditor";
import { COLUMN } from "@/lib/process-meta";
import type { Process, ProcessStep } from "@/lib/processes";

type Counts = { making: number; ready: number; sent: number; replied: number } | null;
const LOCAL = "http://127.0.0.1:3007";

const tone = (who: string) => (who === "Mac" ? { bg: "var(--bg)", fg: "var(--text)" } : who === "You" ? { bg: "var(--ember)", fg: "#fff" } : { bg: "var(--gold-soft, var(--bg))", fg: "var(--text)" });

export default function ProcessDetail({ slug }: { slug: string }) {
  const [p, setP] = useState<Process | null>(null);
  const [steps, setSteps] = useState<ProcessStep[]>([]);
  const [counts, setCounts] = useState<Counts>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editHead, setEditHead] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/processes/${slug}`);
    const d = await res.json();
    if (!res.ok) { setErr(d.error ?? "Could not load"); return; }
    setP(d.process); setSteps(d.steps); setCounts(d.counts);
  }, [slug]);
  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);

  async function add(after: string | null) {
    const title = window.prompt("Name of the new step");
    if (!title?.trim()) return;
    const res = await fetch(`/api/processes/${slug}/steps`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ after, title }) });
    const d = await res.json();
    if (!res.ok) { setErr(d.error ?? "Could not add"); return; }
    await load(); setOpen(d.step.id);
  }
  async function move(id: string, dir: "up" | "down") {
    await fetch(`/api/process-steps/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ move: dir }) });
    await load();
  }
  async function remove(id: string) {
    const res = await fetch(`/api/process-steps/${id}`, { method: "DELETE" });
    const d = await res.json();
    if (!res.ok) { setErr(d.error ?? "Could not remove"); return; }
    setOpen(null); await load();
  }

  if (!p) return <PageHead title="Process" subtitle={err ?? "Loading…"} />;
  const mac = steps.filter((s) => s.who === "Mac").length, review = steps.filter((s) => s.review).length;
  const sel = steps.find((s) => s.id === open) ?? null;

  return (
    <>
      <PageHead title={p.title} subtitle={`${steps.length} steps · ${mac} automated · ${steps.length - mac} with you · ${review} review steps`}
        actions={<><Link className="btn" href="/processes"><ArrowLeft size={13} /> Processes</Link><Button onClick={() => setEditHead((x) => !x)}>Rename</Button></>} />
      {err && <div className="banner error" onClick={() => setErr(null)}>{err}</div>}
      {editHead ? <HeadEditor p={p} onSaved={(np) => { setP(np); setEditHead(false); }} /> : p.summary && <p className="dim" style={{ marginTop: -6, maxWidth: 820 }}>{p.summary}</p>}

      {/* the overview: the whole flow at a glance */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "stretch", margin: "10px 0 18px" }}>
        <AddDot onClick={() => void add(null)} title="Add a step at the start" />
        {steps.map((s, i) => {
          const t = tone(s.who);
          const n = s.key && COLUMN[s.key] && counts ? counts[COLUMN[s.key]] : null;
          return (
            <div key={s.id} style={{ display: "flex", alignItems: "stretch", gap: 6 }}>
              <button type="button" onClick={() => setOpen((o) => (o === s.id ? null : s.id))}
                style={{ all: "unset", cursor: "pointer", minWidth: 130, maxWidth: 170, padding: "8px 10px", borderRadius: 10, boxSizing: "border-box",
                  border: `1px solid ${open === s.id ? "var(--ember)" : "var(--line-2)"}`, background: open === s.id ? "var(--panel-2, var(--bg))" : "var(--panel, transparent)" }}>
                <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 4 }}>
                  <span style={{ width: 20, height: 20, borderRadius: 20, display: "grid", placeItems: "center", fontSize: 11, fontWeight: 700, background: t.bg, color: t.fg, border: "1px solid var(--line-2)" }}>{i + 1}</span>
                  <span className="dim" style={{ fontSize: 11 }}>{s.who === "Mac" ? "Mac" : s.who}</span>
                  {s.review && <Eye size={12} style={{ color: "var(--gold)" }} aria-label="review step" />}
                </div>
                <div style={{ fontSize: 13, fontWeight: 600, lineHeight: 1.25 }}>{s.title}</div>
                {n != null && <div className="dim" style={{ fontSize: 11, marginTop: 3 }}>{n} here now</div>}
              </button>
              <AddDot onClick={() => void add(s.id)} title={`Add a step after ${s.title}`} />
            </div>
          );
        })}
      </div>
      <div className="dim" style={{ fontSize: 12, marginTop: -8, marginBottom: 14, display: "flex", gap: 14, flexWrap: "wrap" }}>
        <span><Chip tone="dim">Mac</Chip> automated</span><span><Chip tone="gold">You</Chip> needs you</span><span><Eye size={12} style={{ verticalAlign: -2, color: "var(--gold)" }} /> review step</span><span>+ adds a step there</span>
      </div>

      {sel && (
        <div className="card" style={{ padding: 16, maxWidth: 900, marginBottom: 18 }}>
          <div style={{ display: "flex", gap: 6, marginBottom: 10, alignItems: "center" }}>
            <b className="dim" style={{ fontSize: 12 }}>Step {steps.indexOf(sel) + 1} of {steps.length}{sel.key ? " · runs the machine" : ""}</b>
            <span style={{ flex: 1 }} />
            <Button small variant="ghost" onClick={() => void move(sel.id, "up")} disabled={steps.indexOf(sel) === 0} title="Earlier"><ChevronUp size={14} /></Button>
            <Button small variant="ghost" onClick={() => void move(sel.id, "down")} disabled={steps.indexOf(sel) === steps.length - 1} title="Later"><ChevronDown size={14} /></Button>
            <Button small variant="ghost" onClick={() => setOpen(null)} title="Close"><X size={14} /></Button>
          </div>
          <StepEditor key={sel.id + sel.updated_at} step={sel} onSaved={(ns) => setSteps((xs) => xs.map((x) => (x.id === ns.id ? ns : x)))} onDelete={() => void remove(sel.id)} />
        </div>
      )}

      <Knowledge p={p} onSaved={setP} />
    </>
  );
}

function AddDot({ onClick, title }: { onClick: () => void; title: string }) {
  return (
    <button type="button" onClick={onClick} title={title}
      style={{ all: "unset", cursor: "pointer", alignSelf: "center", width: 22, height: 22, borderRadius: 22, display: "grid", placeItems: "center", border: "1px dashed var(--line-2)", color: "var(--faint)" }}>
      <Plus size={12} />
    </button>
  );
}

function HeadEditor({ p, onSaved }: { p: Process; onSaved: (p: Process) => void }) {
  const [title, setTitle] = useState(p.title), [summary, setSummary] = useState(p.summary);
  async function save() {
    const res = await fetch(`/api/processes/${p.slug}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ title, summary }) });
    const d = await res.json(); if (res.ok) onSaved(d.process);
  }
  return (
    <div className="stack" style={{ gap: 6, maxWidth: 820, marginBottom: 12 }}>
      <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Name" />
      <Textarea value={summary} onChange={(e) => setSummary(e.target.value)} rows={2} placeholder="What this process turns into what" />
      <div><Button variant="primary" small onClick={() => void save()}>Save</Button></div>
    </div>
  );
}

/** The SOP and knowledge pages for this process: the vault's Knowledge Base, read through the Mac. */
function Knowledge({ p, onSaved }: { p: Process; onSaved: (p: Process) => void }) {
  const [all, setAll] = useState<{ path: string; title: string }[] | null>(null);
  const [doc, setDoc] = useState<{ path: string; content: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => { fetch(`${LOCAL}/api/local/kb`).then((r) => r.json()).then((j) => setAll(j.pages ?? [])).catch(() => setAll([])); }, []);
  const titleOf = (path: string) => path.split("/").pop()!.replace(/\.md$/, "").replace(/_/g, " ");
  const owner = (path: string) => (path.startsWith("Alessandro/") ? "Alessandro" : "Yours");
  async function save(knowledge: string[]) {
    const res = await fetch(`/api/processes/${p.slug}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ knowledge }) });
    const d = await res.json(); if (res.ok) onSaved(d.process);
  }
  async function openDoc(path: string) {
    setNote(null);
    try { const r = await fetch(`${LOCAL}/api/local/kb?path=${encodeURIComponent(path)}`); const j = await r.json(); if (r.ok) setDoc(j); else setNote(j.error ?? "Could not open"); }
    catch { setNote("The knowledge pages live in the vault on your Mac: open this on the Mac (the hub there, or here while the Mac is on)."); }
  }
  return (
    <div className="card" style={{ padding: 16, maxWidth: 900 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "baseline", marginBottom: 8 }}>
        <b>Knowledge + SOPs</b><span className="dim" style={{ fontSize: 13 }}>the lessons and rules behind this process, from your Knowledge Base and Alessandro&apos;s</span>
        <span style={{ flex: 1 }} /><Button small onClick={() => setAdding((x) => !x)}><Plus size={13} /> Add a page</Button>
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {p.knowledge.map((k) => (
          <span key={k} className="chip" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
            <button type="button" onClick={() => void openDoc(k)} style={{ all: "unset", cursor: "pointer" }}><span className="dim">{owner(k)} · </span>{titleOf(k)}</button>
            <button type="button" onClick={() => void save(p.knowledge.filter((x) => x !== k))} style={{ all: "unset", cursor: "pointer", color: "var(--faint)" }} title="Remove from this process"><X size={11} /></button>
          </span>
        ))}
        {!p.knowledge.length && <span className="dim" style={{ fontSize: 13 }}>No pages yet.</span>}
      </div>
      {adding && (
        <div style={{ marginTop: 10, display: "flex", gap: 6, flexWrap: "wrap" }}>
          {all === null ? <span className="dim">Loading…</span> : !all.length ? <span className="dim" style={{ fontSize: 13 }}>The Knowledge Base is read from the Mac, which is not reachable from here.</span> :
            all.filter((x) => !p.knowledge.includes(x.path)).map((x) => (
              <button key={x.path} type="button" className="chip" onClick={() => void save([...p.knowledge, x.path])}>+ {owner(x.path)} · {x.title}</button>
            ))}
        </div>
      )}
      {note && <div className="banner info" style={{ marginTop: 10 }}>{note}</div>}
      {doc && (
        <div className="stack" style={{ marginTop: 12, gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center" }}><b>{titleOf(doc.path)}</b><span style={{ flex: 1 }} /><Button small variant="ghost" onClick={() => setDoc(null)}><X size={14} /> Close</Button></div>
          <div style={{ whiteSpace: "pre-wrap", fontSize: 13, lineHeight: 1.55, maxHeight: 560, overflow: "auto", border: "1px solid var(--line)", borderRadius: 10, padding: 14, background: "var(--bg)" }}>{doc.content}</div>
        </div>
      )}
    </div>
  );
}
