"use client";

// Shared building blocks for the step-by-step Email section: data hooks, the run button, the
// source/import modals, and the prospect row + its panels. Each stage page (Leads / Outreach /
// Inbox) composes these so the pages stay thin and consistent.

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Loader2, Send, Sparkles, Star, ChevronDown, ChevronRight, ClipboardList, Video, MessageSquare, Upload, Search, LayoutTemplate, Check, ArrowUpDown, AlertTriangle } from "lucide-react";
import type { EmailProspect } from "@/lib/email-types";
import { emailTotalSteps, gapsFor } from "@/lib/email-sequence";

// ── types ────────────────────────────────────────────────────────────────────
export interface Summary {
  funnel: { total: number; generated: number; contacted: number; replied: number; booked: number; bounced: number };
  status: Record<string, number>;
  pending: { toScore: number; toGenerate: number; toSend: number; dueFollowups: number };
  capacity: { remainingToday: number; mailboxes: { id: string; email: string; status: string; cap: number; sent: number; remaining: number }[] };
  budget: { newSent: number; newBudget: number; newLeft: number; totalSent: number; totalBudget: number };
}
// `label` mirrors RunProgress in lib/runs.ts, which has always written one — the type just never
// admitted it, so a caller that wanted to show "Scoring Niklas Björk" had to cast.
// `output` and `error` have always been written by lib/runs.ts finishRun(); the type just never
// admitted them, so every caller that wanted a run's result had to cast.
export interface RunRow {
  id: string;
  status: string;
  progress?: { done: number; total: number; label?: string; detail?: Record<string, number> };
  output?: string | null;
  error?: string | null;
}
export type EmailMode = "score" | "generate" | "send";

// ── styles ───────────────────────────────────────────────────────────────────
export const STATUS_STYLE: Record<string, string> = {
  sourced: "text-[var(--dim)] bg-[var(--panel-2)]", generated: "text-[var(--ember)] bg-[var(--blue)]/10", queued: "text-[var(--ember)] bg-[var(--blue)]/10",
  contacted: "text-[#F59E0B] bg-[#F59E0B]/10", replied: "text-[#34D399] bg-[#34D399]/10", booked: "text-[#34D399] bg-[#34D399]/15",
  bounced: "text-[#EF4444] bg-[#EF4444]/10", unsubscribed: "text-[#EF4444] bg-[#EF4444]/10", disqualified: "text-[var(--faint)] bg-[var(--panel-2)]", completed: "text-[var(--faint)] bg-[var(--panel-2)]",
};
export const TIER_STYLE: Record<string, string> = { A: "text-[#34D399] bg-[#34D399]/15", B: "text-[var(--ember)] bg-[var(--blue)]/10", C: "text-[var(--faint)] bg-[var(--panel-2)]" };

// ── data hooks ───────────────────────────────────────────────────────────────
export function useSummary() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const reload = useCallback(async () => {
    const r = await fetch("/api/email/summary");
    if (r.ok) setSummary(await r.json());
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  return { summary, reload };
}

/** Runs polling + trigger. Polls every 4s while any tracked run is active. */
export function useRuns(onTick?: () => void) {
  const [runs, setRuns] = useState<Record<string, RunRow>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const reload = useCallback(async () => {
    const r = await fetch("/api/email/run");
    if (r.ok) { const d = await r.json(); setRuns(d.runs ?? {}); }
  }, []);
  useEffect(() => { void reload(); }, [reload]);

  const anyRunning = Object.values(runs).some((r) => r?.status === "running");
  useEffect(() => {
    if (anyRunning && !timer.current) {
      timer.current = setInterval(() => { void reload(); onTick?.(); }, 4000);
    } else if (!anyRunning && timer.current) {
      clearInterval(timer.current); timer.current = null; onTick?.();
    }
    return () => { if (timer.current && !anyRunning) { clearInterval(timer.current); timer.current = null; } };
  }, [anyRunning, reload, onTick]);

  const runMode = useCallback(async (mode: EmailMode) => {
    setBusy(mode);
    try { await fetch("/api/email/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode }) }); await reload(); }
    finally { setBusy(null); }
  }, [reload]);

  return { runs, busy, runMode, anyRunning };
}

// ── run button ───────────────────────────────────────────────────────────────
// The runner's raw counters are for machines. Reasons ("new_budget_reached") are sentences, not
// counts — printing them as "1 new_budget_reached" is how a working run reads as a broken one.
const DETAIL_REASON: Record<string, string> = {
  new_budget_reached: "today's new-email quota is done",
  budget_reached: "daily send budget reached",
  blocked: "mailbox caps full",
  nothing_ready: "nothing written and due",
  skipped_buffer_full: "enough copy written already",
};

export function describeDetail(detail: Record<string, number>): string {
  return Object.entries(detail)
    .filter(([, v]) => v > 0)
    .map(([k, v]) => DETAIL_REASON[k] ?? `${v} ${k.replace(/_/g, " ")}`)
    .join(", ");
}

export function RunButton({ label, run, busy, disabled, onClick, accent }: { label: string; run?: RunRow; busy: boolean; disabled?: boolean; onClick: () => void; accent?: boolean }) {
  const running = run?.status === "running";
  const p = run?.progress;
  const cls = accent ? "bg-[var(--blue)] text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)]" : "border border-[var(--line)] text-[var(--text)] hover:border-[var(--ember)]";
  return (
    <div>
      <button onClick={onClick} disabled={busy || running || disabled} className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium disabled:opacity-40 cursor-pointer ${cls}`}>
        {(busy || running) && <Loader2 size={12} className="animate-spin" />} {label}
      </button>
      {running && p && <div className="mt-2 text-[11px] text-[var(--dim)]">{p.done}{p.total ? ` / ${p.total}` : ""} done{p.detail ? ` · ${describeDetail(p.detail)}` : ""}</div>}
      {run?.status === "error" && <div className="mt-2 text-[11px] text-[#EF4444]">Run failed. Retry.</div>}
    </div>
  );
}

export function StageHeader({ n, total, title, sub }: { n: number; total: number; title: string; sub: string }) {
  return (
    <div>
      <div className="flex items-center gap-2 text-[11px] text-[var(--faint)]">
        {Array.from({ length: total }).map((_, i) => <span key={i} className={`h-1 w-6 rounded-full ${i < n ? "bg-[var(--blue)]" : "bg-[var(--line)]"}`} />)}
        <span className="ml-1">Step {n} of {total}</span>
      </div>
      <h1 className="mt-2 text-lg font-semibold tracking-tight">{title}</h1>
      <p className="mt-0.5 text-xs text-[var(--dim)]">{sub}</p>
    </div>
  );
}

// ── prospect table + row ─────────────────────────────────────────────────────
export interface RowShow { copy?: boolean; callprep?: boolean; nurture?: boolean; recording?: boolean; score?: boolean; concept?: boolean }

// ── table sorting + filtering ────────────────────────────────────────────────
type SortKey = "score" | "name" | "company" | "status" | "step";
type SortDir = "asc" | "desc";

const TIER_RANK: Record<string, number> = { A: 3, B: 2, C: 1 };

/** Comparator per column. Score sorts by tier first, then the numeric score inside the tier. */
function compareProspects(a: EmailProspect, b: EmailProspect, key: SortKey): number {
  switch (key) {
    case "score": {
      const t = (TIER_RANK[b.tier ?? ""] ?? 0) - (TIER_RANK[a.tier ?? ""] ?? 0);
      if (t !== 0) return t;
      return (b.score ?? -1) - (a.score ?? -1);
    }
    case "name": return (a.full_name || a.email || "").localeCompare(b.full_name || b.email || "", "sv");
    case "company": return (a.company || "").localeCompare(b.company || "", "sv");
    case "status": return (a.status || "").localeCompare(b.status || "");
    case "step": return (b.step ?? 0) - (a.step ?? 0);
  }
}

function SortHead({ label, col, sort, dir, onSort, className }: { label: string; col: SortKey; sort: SortKey; dir: SortDir; onSort: (c: SortKey) => void; className?: string }) {
  const active = sort === col;
  return (
    <th className={`px-3 py-2 font-medium ${className ?? ""}`}>
      <button onClick={() => onSort(col)} className={`inline-flex items-center gap-1 cursor-pointer hover:text-[var(--text)] ${active ? "text-[var(--text)]" : ""}`}>
        {label}
        {active ? <ArrowUpDown size={10} className={dir === "asc" ? "rotate-180" : ""} /> : <ArrowUpDown size={10} className="opacity-25" />}
      </button>
    </th>
  );
}

function FilterChip({ label, active, onClick, count }: { label: string; active: boolean; onClick: () => void; count?: number }) {
  return (
    <button
      onClick={onClick}
      className={`rounded-md px-2.5 py-1 text-[11px] cursor-pointer border transition-colors ${active ? "border-[var(--ember)] bg-[var(--blue)]/10 text-[var(--ember)]" : "border-[var(--line)] text-[var(--dim)] hover:border-[var(--line)] hover:text-[var(--text)]"}`}
    >
      {label}{count !== undefined ? <span className="ml-1 tabular-nums opacity-60">{count}</span> : null}
    </button>
  );
}

export function ProspectTable({ statuses, show, empty, columns }: { statuses: string[]; show: RowShow; empty: string; columns?: ("tier" | "step")[] }) {
  const [rows, setRows] = useState<EmailProspect[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const cols = columns ?? ["tier", "step"];

  // Sorting + filtering. Default = best leads first, disqualified hidden — an unsorted 600-row
  // list with dead leads mixed in is unusable for picking who to email today.
  const [sort, setSort] = useState<SortKey>("score");
  const [dir, setDir] = useState<SortDir>("desc");
  const [tierFilter, setTierFilter] = useState<string | null>(null);
  const [showDisqualified, setShowDisqualified] = useState(false);
  const [starredOnly, setStarredOnly] = useState(false);
  const [q, setQ] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const p = new URLSearchParams({ limit: "500", sort: "score" });
      if (statuses.length) p.set("status", statuses.join(","));
      const r = await fetch(`/api/email/prospects?${p}`);
      if (r.ok) { const d = await r.json(); setRows(d.prospects ?? []); }
    } finally { setLoading(false); }
  }, [statuses.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [load]);

  function onSort(col: SortKey) {
    if (col === sort) { setDir(dir === "desc" ? "asc" : "desc"); return; }
    setSort(col);
    setDir(col === "name" || col === "company" ? "asc" : "desc");
  }

  const hasDisqualified = rows.some((r) => r.status === "disqualified");
  const tierCounts = rows.reduce<Record<string, number>>((acc, r) => {
    if (r.status !== "disqualified" && r.tier) acc[r.tier] = (acc[r.tier] ?? 0) + 1;
    return acc;
  }, {});

  const needle = q.trim().toLowerCase();
  const visible = rows
    .filter((r) => (showDisqualified ? true : r.status !== "disqualified"))
    .filter((r) => (tierFilter ? r.tier === tierFilter : true))
    .filter((r) => (starredOnly ? r.is_important : true))
    .filter((r) => !needle || [r.full_name, r.email, r.company, r.title].some((f) => f?.toLowerCase().includes(needle)))
    .sort((a, b) => { const c = compareProspects(a, b, sort); return dir === "desc" ? c : -c; });

  if (loading) return <div className="mt-8 text-center text-sm text-[var(--faint)] pulse-soft">Loading…</div>;
  if (!rows.length) return <div className="mt-6 rounded-[14px] border border-dashed border-[var(--line)] p-8 text-center text-sm text-[var(--dim)]">{empty}</div>;

  return (
    <>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <FilterChip label="All" active={!tierFilter} onClick={() => setTierFilter(null)} />
        {(["A", "B", "C"] as const).filter((t) => tierCounts[t]).map((t) => (
          <FilterChip key={t} label={`Tier ${t}`} active={tierFilter === t} onClick={() => setTierFilter(tierFilter === t ? null : t)} count={tierCounts[t]} />
        ))}
        <span className="mx-1 h-4 w-px bg-[var(--line)]" />
        <FilterChip label="★ Starred" active={starredOnly} onClick={() => setStarredOnly(!starredOnly)} />
        {hasDisqualified && <FilterChip label="Show disqualified" active={showDisqualified} onClick={() => setShowDisqualified(!showDisqualified)} />}
        <div className="ml-auto flex items-center gap-1.5 rounded-md border border-[var(--line)] px-2 py-1">
          <Search size={11} className="text-[var(--faint)]" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search name, company, email…"
            className="w-52 bg-transparent text-[11px] text-[var(--text)] placeholder-[var(--faint)] outline-none"
          />
        </div>
      </div>

      <div className="mt-1 text-[11px] text-[var(--faint)]">
        Showing <span className="tabular-nums text-[var(--dim)]">{visible.length}</span> of <span className="tabular-nums text-[var(--dim)]">{rows.length}</span>
      </div>

      <div className="mt-2 overflow-hidden rounded-[14px] border border-[var(--line)]">
        <table className="w-full text-left text-xs">
          <thead className="bg-[var(--panel-2)] text-[var(--faint)]">
            <tr>
              <th className="px-3 py-2 font-medium"> </th>
              <SortHead label="Name" col="name" sort={sort} dir={dir} onSort={onSort} />
              <SortHead label="Company" col="company" sort={sort} dir={dir} onSort={onSort} />
              {cols.includes("tier") && <SortHead label="Tier" col="score" sort={sort} dir={dir} onSort={onSort} />}
              <SortHead label="Status" col="status" sort={sort} dir={dir} onSort={onSort} />
              {cols.includes("step") && <SortHead label="Step" col="step" sort={sort} dir={dir} onSort={onSort} />}
              <th className="px-3 py-2 font-medium text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((p) => (
              <ProspectRow key={p.id} p={p} cols={cols} show={show} open={expanded === p.id} onToggle={() => setExpanded(expanded === p.id ? null : p.id)} onChange={load} />
            ))}
          </tbody>
        </table>
        {!visible.length && <div className="border-t border-[var(--panel-2)] p-6 text-center text-[11px] text-[var(--faint)]">No leads match these filters.</div>}
      </div>
    </>
  );
}

function ProspectRow({ p, cols, show, open, onToggle, onChange }: { p: EmailProspect; cols: string[]; show: RowShow; open: boolean; onToggle: () => void; onChange: () => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  async function act(action: string, extra: Record<string, unknown> = {}) {
    setBusy(action);
    try { await fetch(`/api/email/prospects/${p.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, ...extra }) }); await onChange(); }
    finally { setBusy(null); }
  }
  async function toggleStar() {
    await fetch(`/api/email/prospects/${p.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ is_important: !p.is_important }) });
    await onChange();
  }
  const nCols = 3 + cols.length + 1;

  return (
    <>
      <tr className="border-t border-[var(--panel-2)] hover:bg-[#101010]">
        <td className="px-3 py-2 align-top"><button onClick={onToggle} className="text-[var(--faint)] hover:text-[var(--text)] cursor-pointer">{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</button></td>
        <td className="px-3 py-2 align-top">
          <div className="flex items-center gap-1.5">
            <button onClick={() => void toggleStar()} className="cursor-pointer"><Star size={11} className={p.is_important ? "fill-[#F59E0B] text-[#F59E0B]" : "text-[var(--faint)] hover:text-[var(--dim)]"} /></button>
            <span className="text-[var(--text)]">{p.full_name || p.email}</span>
          </div>
          <div className="text-[10px] text-[var(--faint)]">{p.email}{p.title ? ` · ${p.title}` : ""}</div>
        </td>
        <td className="px-3 py-2 align-top text-[var(--dim)]">{p.company || "—"}</td>
        {cols.includes("tier") && <td className="px-3 py-2 align-top">{p.tier ? <span className={`rounded px-1.5 py-0.5 text-[10px] ${TIER_STYLE[p.tier]}`}>{p.tier} {p.score ?? ""}</span> : <span className="text-[var(--faint)]">—</span>}</td>}
        <td className="px-3 py-2 align-top"><span className={`rounded px-1.5 py-0.5 text-[10px] ${STATUS_STYLE[p.status] ?? "text-[var(--dim)] bg-[var(--panel-2)]"}`}>{p.status}</span></td>
        {/* Total comes from the cadence itself, never a literal — this said /4 for weeks after the
            sequence dropped to three emails, so a finished prospect read as one touch short. */}
        {cols.includes("step") && <td className="px-3 py-2 align-top tabular-nums text-[var(--dim)]">{p.step}/{emailTotalSteps(gapsFor(p.segment))}</td>}
        <td className="px-3 py-2 align-top">
          <div className="flex flex-wrap items-center justify-end gap-1">
            {p.status === "sourced" && !p.score && <Act label="Score" busy={busy === "score"} onClick={() => act("score")} />}
            {p.status === "sourced" && !!p.score && <Act label="Generate" icon={Sparkles} busy={busy === "regenerate"} onClick={() => act("regenerate")} />}
            {p.status === "generated" && <Act label="Regen" busy={busy === "regenerate"} onClick={() => act("regenerate")} />}
            {(p.status === "contacted" || p.status === "replied") && <Act label="Booked" busy={busy === "booked"} onClick={() => act("booked")} accent />}
            {p.status !== "booked" && p.status !== "bounced" && p.status !== "unsubscribed" && <Act label="No" busy={busy === "no"} onClick={() => act("no")} />}
          </div>
        </td>
      </tr>
      {open && (
        <tr className="border-t border-[var(--panel-2)] bg-[#0C0C0C]">
          <td />
          <td colSpan={nCols - 1} className="px-3 py-3 space-y-3">
            {show.score !== false && p.score_reason && <div className="text-[11px] text-[var(--dim)]"><span className="text-[var(--faint)]">Score:</span> {p.tier} ({p.score}) — {p.score_reason}</div>}
            {show.nurture && p.status === "replied" && <NurturePanel p={p} busy={busy} act={act} />}
            {show.callprep && (p.status === "booked" || p.status === "replied") && <CallPrepPanel p={p} busy={busy} act={act} />}
            {show.recording && p.status === "booked" && <RecordingPanel p={p} busy={busy} act={act} onChange={onChange} />}
            {show.concept && p.status === "booked" && <ConceptPanel p={p} />}
            {show.copy && <CopyPreview p={p} />}
          </td>
        </tr>
      )}
    </>
  );
}

function NurturePanel({ p, busy, act }: { p: EmailProspect; busy: string | null; act: (a: string, e?: Record<string, unknown>) => Promise<void> }) {
  const [text, setText] = useState(p.nurture_draft ?? "");
  useEffect(() => { setText(p.nurture_draft ?? ""); }, [p.nurture_draft]);
  return (
    <div className="rounded-lg border border-[#34D399]/25 bg-[#34D399]/5 p-3">
      <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium text-[#9be7c4]"><MessageSquare size={12} /> Responded — chase until booked ({p.nurture_step} nudges sent)</div>
      {p.last_reply_snippet && <div className="mb-2 text-[11px] text-[#9be7c4]">Reply: “{p.last_reply_snippet}”</div>}
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder="Draft a nudge, or click Draft to have AI write one…" className="block w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-[11px] text-[var(--text)] focus:border-[#34D399] focus:outline-none" />
      <div className="mt-2 flex gap-2">
        <Act label="Draft nudge" busy={busy === "nurture_draft"} onClick={() => act("nurture_draft")} />
        <Act label="Send nudge" icon={Send} accent busy={busy === "nurture_send"} onClick={() => act("nurture_send", { text })} />
      </div>
    </div>
  );
}

function CallPrepPanel({ p, busy, act }: { p: EmailProspect; busy: string | null; act: (a: string, e?: Record<string, unknown>) => Promise<void> }) {
  const cp = p.call_prep;
  return (
    <div className="rounded-lg border border-[var(--line)] bg-[var(--panel-2)] p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--text)]">
          <ClipboardList size={12} className="text-[var(--ember)]" /> Call prep
          {p.booked_at_time && <span className="ml-1 text-[10px] font-normal text-[#34D399]">· {new Date(p.booked_at_time).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>}
        </span>
        <Act label={cp ? "Regenerate" : "Generate prep"} busy={busy === "callprep"} onClick={() => act("callprep")} />
      </div>
      {!cp ? <p className="text-[11px] text-[var(--faint)]">No prep yet — generate tailored interview + discovery questions for this founder.</p> : (
        <div className="space-y-2 text-[11px] leading-relaxed">
          {cp.accent_color && <p className="flex items-center gap-1.5 text-[var(--dim)]"><span className="text-[var(--faint)]">Brand accent:</span> <span className="inline-block h-3 w-3 rounded-sm border border-[var(--faint)]" style={{ backgroundColor: cp.accent_color }} /> <code className="text-[#aaa]">{cp.accent_color}</code> <span className="text-[var(--faint)]">→ tints interview captions</span></p>}
          {cp.research_notes && <p className="text-[#aaa]"><span className="text-[var(--faint)]">Notes: </span>{cp.research_notes}</p>}
          {cp.ice_breakers?.length > 0 && <QList title="Openers" items={cp.ice_breakers} />}
          {cp.interview_questions?.length > 0 && <QList title="Interview" items={cp.interview_questions} />}
          {cp.discovery_questions?.length > 0 && <QList title="Discovery" items={cp.discovery_questions} />}
          {cp.anchor_question && <p className="text-[#F59E0B]"><span className="text-[var(--faint)]">Anchor (~75% in): </span>{cp.anchor_question}</p>}
        </div>
      )}
    </div>
  );
}
function QList({ title, items }: { title: string; items: string[] }) {
  return <div><div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">{title}</div><ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-[#aaa]">{items.map((q, i) => <li key={i}>{q}</li>)}</ul></div>;
}

function RecordingPanel({ p, busy, act, onChange }: { p: EmailProspect; busy: string | null; act: (a: string, e?: Record<string, unknown>) => Promise<void>; onChange: () => Promise<void> }) {
  const [url, setUrl] = useState(p.recording_url ?? "");
  const [processing, setProcessing] = useState(false);
  const inProgress = ["downloading", "analyzing"].includes(p.recording_status ?? "");
  async function process() {
    setProcessing(true);
    try { await fetch(`/api/email/process/${p.id}`, { method: "POST" }); await onChange(); }
    finally { setProcessing(false); }
  }
  const clipNote = p.clips?.[0]?.note;
  return (
    <div className="rounded-lg border border-[var(--line)] bg-[var(--panel-2)] p-3">
      <div className="mb-2 inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--text)]"><Video size={12} className="text-[var(--ember)]" /> Recording {p.recording_status ? <span className={`text-[10px] ${p.recording_status === "ready_to_edit" ? "text-[#34D399]" : "text-[var(--faint)]"}`}>· {p.recording_status}</span> : null}</div>
      <div className="flex gap-2">
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Riverside download / Drive link" className="flex-1 rounded-md border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-[11px] text-[var(--text)] focus:border-[var(--ember)] focus:outline-none" />
        <Act label="Save link" busy={busy === "set_recording"} onClick={() => act("set_recording", { url })} />
        {p.recording_url && <Act label={processing || inProgress ? "Processing…" : "Process"} icon={Video} accent busy={processing || inProgress} onClick={() => void process()} />}
      </div>
      {clipNote && <p className="mt-1.5 text-[10px] text-[#7bbf9a]">{clipNote}</p>}
      <p className="mt-1.5 text-[10px] text-[var(--faint)]">Process = download + silence map + stage for <span className="text-[var(--ember)]">/video-editing</span>. Big files run in the background — refresh for status.</p>
    </div>
  );
}

function ConceptPanel({ p }: { p: EmailProspect }) {
  const [status, setStatus] = useState<{ exists: boolean; dir: string; slug: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ dir: string; previewCmd: string; hadTranscript: boolean; transcriptTitle: string | null; clipCount: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { void fetch(`/api/email/concept/${p.id}`).then((r) => r.ok ? r.json() : null).then((d) => d && setStatus(d)).catch(() => {}); }, [p.id]);

  async function generate() {
    setBusy(true); setError(null); setResult(null);
    try {
      const r = await fetch(`/api/email/concept/${p.id}`, { method: "POST" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error ?? "failed");
      setResult(d); setStatus({ exists: true, dir: d.dir, slug: p.id });
    } catch (e) { setError(e instanceof Error ? e.message : "failed"); } finally { setBusy(false); }
  }

  return (
    <div className="rounded-lg border border-[var(--line)] bg-[var(--panel-2)] p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--text)]">
          <LayoutTemplate size={12} className="text-[var(--ember)]" /> Concept page {status?.exists && <span className="inline-flex items-center gap-0.5 text-[10px] text-[#34D399]"><Check size={10} /> built</span>}
        </span>
        <Act label={busy ? "Generating…" : status?.exists ? "Regenerate" : "Generate concept"} busy={busy} onClick={() => void generate()} accent={!status?.exists} />
      </div>
      <p className="text-[10px] leading-relaxed text-[var(--faint)]">
        Auto-writes a personalized close page (à la the Abelify page) from this prospect&apos;s <b className="text-[var(--dim)]">Call-1 transcript</b> + their scraped accent + your Studio clips — for the second call. ~1–2 min (reads the Fathom recording).
      </p>
      {result && (
        <div className="mt-2 space-y-1.5 rounded-md border border-[#34D399]/25 bg-[#34D399]/5 p-2.5 text-[10px] text-[#9be7c4]">
          <div>Built <code className="text-[#7bbf9a]">{result.dir.split("/").pop()}</code> · {result.hadTranscript ? `transcript: "${result.transcriptTitle}"` : "⚠ no Call-1 transcript found (wrote generic copy — check the meeting synced)"} · {result.clipCount} clip{result.clipCount === 1 ? "" : "s"} wired</div>
          <div className="text-[#7bbf9a]">Preview: <code className="select-all text-[#aee9cb]">{result.previewCmd}</code> → localhost:4320</div>
          {result.clipCount === 0 && <div className="text-[#c99a4a]">Drop the finished clips in <code>{result.dir.split("/").pop()}/public/reels/</code> as clip-1.mp4 …</div>}
        </div>
      )}
      {error && <div className="mt-2 rounded border border-[#EF4444]/40 bg-[#EF4444]/10 px-2.5 py-1.5 text-[10px] text-[#EF4444]">{error}</div>}
    </div>
  );
}

function CopyPreview({ p }: { p: EmailProspect }) {
  if (!p.generated?.steps?.length) return <p className="text-[11px] text-[var(--faint)]">No copy generated yet.</p>;
  // Must match EMAIL_GAPS in lib/email-sequence.ts — cumulative offsets from day 0.
  const labels = ["Hook (day 0)", "Second angle (day 3)", "Close (day 7)"];
  return (
    <div>
      {p.generated.value_snippet && <div className="mb-2 text-[11px] text-[var(--dim)]"><span className="text-[var(--faint)]">Hook:</span> {p.generated.value_snippet}</div>}
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        {p.generated.steps.map((s, i) => (
          <div key={i} className={`rounded-lg border p-3 ${p.step > i ? "border-[#34D399]/30 bg-[#34D399]/5" : "border-[var(--line)] bg-[var(--panel-2)]"}`}>
            <div className="mb-1 flex items-center justify-between"><span className="text-[10px] uppercase tracking-wide text-[var(--faint)]">{labels[i] ?? `Step ${i + 1}`}</span>{p.step > i && <span className="text-[9px] text-[#34D399]">sent</span>}</div>
            <div className="text-[11px] font-medium text-[var(--text)]">{s.subject}</div>
            <pre className="mt-1 whitespace-pre-wrap font-sans text-[11px] leading-relaxed text-[#aaa]">{s.body}</pre>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Act({ label, icon: Icon, busy, onClick, accent }: { label: string; icon?: typeof Send; busy: boolean; onClick: () => void; accent?: boolean }) {
  return (
    <button onClick={onClick} disabled={busy} className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[10px] disabled:opacity-40 cursor-pointer ${accent ? "bg-[#34D399]/15 text-[#34D399] hover:bg-[#34D399]/25" : "border border-[var(--line)] text-[var(--dim)] hover:text-[var(--text)] hover:border-[var(--ember)]"}`}>
      {busy ? <Loader2 size={10} className="animate-spin" /> : Icon ? <Icon size={10} /> : null} {label}
    </button>
  );
}

// ── source / import modals ───────────────────────────────────────────────────
export const SECTORS = [
  { key: "finance", label: "Finance & capital" }, { key: "luxury", label: "Luxury & lifestyle" },
  { key: "professional_services", label: "Professional services" }, { key: "real_estate", label: "Real estate" },
  { key: "premium_trades", label: "Premium trades" },
];
export const GEOS = ["Sweden", "United Kingdom", "Ireland", "United States", "United Arab Emirates", "Singapore"];
export const META_COUNTRIES = ["SE", "GB", "IE", "US", "AE", "SG"];

function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6" onClick={onClose}>
      <div className="w-full max-w-lg rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-6 fade-in" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-base font-semibold">{title}</h2>
        <div className="mt-4">{children}</div>
      </div>
    </div>
  );
}

export function ImportModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [csv, setCsv] = useState(""); const [onlyVerified, setOnlyVerified] = useState(true);
  const [saving, setSaving] = useState(false); const [result, setResult] = useState<Record<string, number> | null>(null); const [error, setError] = useState<string | null>(null);
  async function submit() {
    setSaving(true); setError(null); setResult(null);
    try {
      const r = await fetch("/api/email/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ csv, onlyVerified }) });
      const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error ?? "Import failed");
      setResult({ inserted: d.inserted, duplicates: d.duplicates, suppressed: d.suppressed, invalid: d.invalid, unverified: d.parsed?.unverified ?? 0 });
    } catch (e) { setError(e instanceof Error ? e.message : "Import failed"); } finally { setSaving(false); }
  }
  async function onFile(e: React.ChangeEvent<HTMLInputElement>) { const f = e.target.files?.[0]; if (f) setCsv(await f.text()); }
  return (
    <Modal onClose={onClose} title="Import prospects (CSV)">
      <p className="text-xs text-[var(--dim)]">Paste your Apollo export (or any CSV with an Email column), or choose a file. Headers auto-detected.</p>
      <input type="file" accept=".csv,text/csv" onChange={onFile} className="mt-3 block w-full text-xs text-[var(--dim)] file:mr-3 file:rounded-md file:border-0 file:bg-[var(--panel-2)] file:px-3 file:py-1.5 file:text-xs file:text-[var(--text)]" />
      <textarea value={csv} onChange={(e) => setCsv(e.target.value)} rows={6} placeholder="First Name,Last Name,Title,Company,Email,…" className="mt-3 block w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-3 py-2 font-mono text-[11px] text-[var(--text)] focus:border-[var(--ember)] focus:outline-none" />
      <label className="mt-3 flex items-center gap-2 text-xs text-[var(--dim)] cursor-pointer"><input type="checkbox" checked={onlyVerified} onChange={(e) => setOnlyVerified(e.target.checked)} /> Only import verified emails (recommended)</label>
      {result && <div className="mt-3 rounded-lg border border-[#34D399]/30 bg-[#34D399]/5 px-3 py-2 text-[11px] text-[#34D399]">Imported {result.inserted} · {result.duplicates} dupes · {result.suppressed} suppressed · {result.invalid} invalid{result.unverified ? ` · ${result.unverified} unverified skipped` : ""}</div>}
      {error && <div className="mt-3 rounded border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-[11px] text-[#EF4444]">{error}</div>}
      <div className="mt-4 flex justify-end gap-2">
        {result ? <button onClick={onDone} className="rounded-full bg-[var(--blue)] px-3 py-2 text-xs font-medium text-[var(--ink-on-blue)] cursor-pointer">Done</button>
          : <button onClick={() => void submit()} disabled={saving || !csv.trim()} className="rounded-full bg-[var(--blue)] px-3 py-2 text-xs font-medium text-[var(--ink-on-blue)] disabled:opacity-50 cursor-pointer">{saving ? "Importing…" : "Import"}</button>}
      </div>
    </Modal>
  );
}

export function SourceModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [mode, setMode] = useState<"gmaps" | "meta" | "linkedin" | "apollo">("gmaps");
  const [sectors, setSectors] = useState<string[]>(["finance"]); const [geos, setGeos] = useState<string[]>(["Sweden"]);
  const [country, setCountry] = useState("SE"); const [perRun, setPerRun] = useState("3"); const [maxItems, setMaxItems] = useState("15"); const [apolloUrl, setApolloUrl] = useState("");
  const [saving, setSaving] = useState(false); const [result, setResult] = useState<{ inserted: number; duplicates: number; withEmail: number; rawCount: number; searches?: string[] } | null>(null); const [error, setError] = useState<string | null>(null);
  const toggle = (arr: string[], set: (v: string[]) => void, v: string) => set(arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  const chip = (active: boolean) => `rounded-full px-2.5 py-1 text-[11px] cursor-pointer ${active ? "bg-[var(--blue)] text-[var(--ink-on-blue)] font-medium" : "border border-[var(--line)] text-[var(--dim)] hover:text-[var(--text)]"}`;
  const num = "mt-1 block w-24 rounded-md border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text)] focus:border-[var(--ember)] focus:outline-none";
  async function submit() {
    setSaving(true); setError(null); setResult(null);
    const payload = mode === "gmaps" ? { mode, sectors, perRun: Number(perRun) || 3, maxItems: Number(maxItems) || 15 }
      : mode === "meta" ? { mode: "meta_ads", sectors, countryCode: country, perRun: Number(perRun) || 3, maxItems: Number(maxItems) || 40 }
      : mode === "linkedin" ? { mode, sectors, geos, perRun: Number(perRun) || 2, maxItems: 25 }
      : { mode: "apollo", apolloUrl, maxItems: 50 };
    try {
      const r = await fetch("/api/email/source", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error ?? "Source failed");
      setResult({ inserted: d.inserted, duplicates: d.duplicates, withEmail: d.withEmail, rawCount: d.rawCount, searches: d.searches });
    } catch (e) { setError(e instanceof Error ? e.message : "Source failed"); } finally { setSaving(false); }
  }
  return (
    <Modal onClose={onClose} title="Find new leads (Apify)">
      <div className="flex flex-wrap gap-1.5">
        {([["gmaps", "Google Maps"], ["meta", "Meta Ads"], ["linkedin", "LinkedIn + email"], ["apollo", "Apollo URL"]] as const).map(([m, l]) => (
          <button key={m} onClick={() => { setMode(m); setResult(null); }} className={chip(mode === m)}>{l}</button>
        ))}
      </div>
      {(mode === "gmaps" || mode === "meta" || mode === "linkedin") && (
        <div className="mt-4">
          <p className="text-xs text-[var(--dim)]">{mode === "gmaps" ? "Local businesses + emails from Google Maps. Rotates through cities." : mode === "meta" ? "Businesses actively running ads (budget signal) → their emails. Ad count boosts score." : "Your exact LinkedIn ICP → find their emails."} <span className="text-[#c99a4a]">Costs Apify credits.</span></p>
          <div className="mt-3 text-[10px] uppercase tracking-wide text-[var(--faint)]">Sectors</div>
          <div className="mt-1.5 flex flex-wrap gap-1.5">{SECTORS.map((s) => <button key={s.key} onClick={() => toggle(sectors, setSectors, s.key)} className={chip(sectors.includes(s.key))}>{s.label}</button>)}</div>
          {mode === "linkedin" && <><div className="mt-3 text-[10px] uppercase tracking-wide text-[var(--faint)]">Geographies</div><div className="mt-1.5 flex flex-wrap gap-1.5">{GEOS.map((g) => <button key={g} onClick={() => toggle(geos, setGeos, g)} className={chip(geos.includes(g))}>{g}</button>)}</div></>}
          <div className="mt-3 flex flex-wrap items-end gap-4">
            {mode === "meta" && <label className="block text-xs text-[var(--dim)]">Country<select value={country} onChange={(e) => setCountry(e.target.value)} className={`${num} cursor-pointer`}>{META_COUNTRIES.map((c) => <option key={c} value={c} className="bg-[var(--panel-2)]">{c}</option>)}</select></label>}
            <label className="block text-xs text-[var(--dim)]">Searches / run<input type="number" min="1" max="12" value={perRun} onChange={(e) => setPerRun(e.target.value)} className={num} /></label>
            {mode !== "linkedin" && <label className="block text-xs text-[var(--dim)]">{mode === "meta" ? "Ads / keyword" : "Places / search"}<input type="number" min="1" max="200" value={maxItems} onChange={(e) => setMaxItems(e.target.value)} className={num} /></label>}
          </div>
        </div>
      )}
      {mode === "apollo" && <div className="mt-4"><p className="text-xs text-[var(--dim)]">Legacy — paste an Apollo people-search URL.</p><input value={apolloUrl} onChange={(e) => setApolloUrl(e.target.value)} placeholder="https://app.apollo.io/#/people?…" className="mt-3 block w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text)] focus:border-[var(--ember)] focus:outline-none" /></div>}
      {result && <div className="mt-3 rounded-lg border border-[#34D399]/30 bg-[#34D399]/5 px-3 py-2 text-[11px] text-[#34D399]">Pulled {result.rawCount} · {result.withEmail} with email · imported {result.inserted} ({result.duplicates} dupes){result.searches?.length ? <div className="mt-1 text-[10px] text-[#7bbf9a]">{result.searches.slice(0, 6).join(" · ")}</div> : null}</div>}
      {error && <div className="mt-3 rounded border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-[11px] text-[#EF4444]">{error}</div>}
      <div className="mt-4 flex justify-end gap-2">
        {result ? <button onClick={onDone} className="rounded-full bg-[var(--blue)] px-3 py-2 text-xs font-medium text-[var(--ink-on-blue)] cursor-pointer">Done</button>
          : <button onClick={() => void submit()} disabled={saving || (mode === "apollo" && !apolloUrl.trim()) || (mode !== "apollo" && !sectors.length)} className="rounded-full bg-[var(--blue)] px-3 py-2 text-xs font-medium text-[var(--ink-on-blue)] disabled:opacity-50 cursor-pointer">{saving ? "Sourcing…" : "Find leads"}</button>}
      </div>
    </Modal>
  );
}

export { Upload, Search };

// ── one-button email day ─────────────────────────────────────────────────────
// Email only. LinkedIn stays manual — nothing in here can touch it.

export interface NewReplier { id: string; name: string; company: string | null; email: string; snippet: string | null; tier: string | null; intent: string | null }
export interface EmailDayResult {
  at: string;
  replies: { found: number; human: number; bounces: number; scanned: number; people: NewReplier[]; mailboxErrors: string[] };
  bookings: { booked: number; events: number; accountsCreated: number; accountNames: string[] };
  scored: { processed: number };
  generated: { processed: number; skippedBufferFull: boolean };
  sent: { total: number; initials: number; followups: number; failed: number; bounced: number; blocked: boolean; budgetReached: boolean; newBudgetReached: boolean; initialsToday: number; newBudget: number };
  nurture: { drafted: number };
  after: { toSend: number; dueFollowups: number; toGenerate: number; capacityLeft: number };
  errors: string[];
}
interface DayRun { id: string; status: string; progress?: { done: number; total: number; label?: string }; output?: string | null; error?: string | null; completed_at?: string | null }

/** Polls the durable email_day run so a reload mid-run picks it back up. */
import type { AutopilotHealth } from "@/lib/autopilot-health";

export function useEmailDay(onFinish?: () => void) {
  const [run, setRun] = useState<DayRun | null>(null);
  const [autopilot, setAutopilot] = useState<AutopilotHealth | null>(null);
  const [starting, setStarting] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const finished = useRef<string | null>(null);

  const reload = useCallback(async () => {
    const r = await fetch("/api/email/day");
    if (r.ok) { const d = await r.json(); setRun(d.run ?? null); setAutopilot(d.autopilot ?? null); }
  }, []);
  useEffect(() => { void reload(); }, [reload]);

  const running = run?.status === "running";
  useEffect(() => {
    if (running && !timer.current) timer.current = setInterval(() => void reload(), 3000);
    if (!running && timer.current) { clearInterval(timer.current); timer.current = null; }
    // Refresh the page's numbers once per completed run, not on every poll.
    if (!running && run?.id && run.status === "done" && finished.current !== run.id) {
      finished.current = run.id; onFinish?.();
    }
    return () => { if (timer.current && !running) { clearInterval(timer.current); timer.current = null; } };
  }, [running, run?.id, run?.status, reload, onFinish]);

  const start = useCallback(async () => {
    setStarting(true);
    try {
      await fetch("/api/email/day", { method: "POST" });
      await reload();
    } catch {
      // The POST returns immediately now, so a throw here is a dead server, not a long run.
    } finally {
      // Never leave the button spinning on a network error — the run row drives `running` from here.
      setStarting(false);
    }
  }, [reload]);

  let result: EmailDayResult | null = null;
  if (run?.status === "done" && run.output) { try { result = JSON.parse(run.output) as EmailDayResult; } catch {} }

  // Only surface an error while it IS the latest state. A failed run whose successor is already
  // running left a red "Run failed" banner sitting under a spinning button.
  const error = run?.status === "error" && !starting ? (run.error ?? "run failed") : null;

  return { run, result, running, starting, error, start, reload, autopilot };
}

/**
 * The schedule's heartbeat. Worth the pixels: the autopilot failed on every fire for ten days and
 * nothing on screen changed, because the only thing that ever wrote to the UI was the button.
 *
 * Each state says what to DO about it. "Armed, hasn't fired yet" is deliberately NOT an alarm — a
 * freshly installed agent is healthy, and crying wolf there teaches you to ignore the real amber.
 */
export function AutopilotBadge({ health }: { health: AutopilotHealth | null }) {
  if (!health) return null;
  const t = (iso: string | null) =>
    iso ? new Date(iso).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" }) : "";

  if (health.state === "not_installed") {
    return <Badge tone="amber" icon><span>Autopilot not installed — run <code className="text-[10px]">scripts/install-email-cron.sh</code></span></Badge>;
  }
  if (health.state === "failing") {
    return <Badge tone="red" icon><span>Autopilot failing (exit {health.lastExit}) — re-run <code className="text-[10px]">scripts/install-email-cron.sh</code></span></Badge>;
  }
  if (health.state === "stale") {
    return <Badge tone="amber" icon><span>Autopilot last ran {health.lastTickAt ? new Date(health.lastTickAt).toLocaleString("sv-SE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—"} — check it</span></Badge>;
  }
  if (health.state === "never") {
    return <Badge tone="dim"><span>Autopilot armed · first run {t(health.nextTickAt)}</span></Badge>;
  }
  return <Badge tone="green"><span>Autopilot ran {t(health.lastTickAt)} · next {t(health.nextTickAt)}</span></Badge>;
}

function Badge({ tone, icon, children }: { tone: "green" | "amber" | "red" | "dim"; icon?: boolean; children: React.ReactNode }) {
  const style = {
    green: "text-[#34D399]",
    dim: "text-[var(--dim)]",
    amber: "rounded-md border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-2 py-1 text-[#F59E0B]",
    red: "rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 px-2 py-1 text-[#EF4444]",
  }[tone];
  return (
    <span className={`inline-flex items-center gap-1.5 text-[11px] ${style}`}>
      {icon ? <AlertTriangle size={11} className="shrink-0" />
        : <span className={`h-1.5 w-1.5 rounded-full ${tone === "green" ? "bg-[#34D399]" : "bg-[var(--faint)]"}`} />}
      {children}
    </span>
  );
}

const dayLine = "flex items-baseline gap-2 text-xs";

export function EmailDayPanel({ result, error }: { result: EmailDayResult | null; error?: string | null }) {
  if (error) return <div className="mt-4 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 px-4 py-3 text-xs text-[#EF4444]">Run failed: {error}</div>;
  if (!result) return null;

  // A run row survives until the next run, so this panel can be describing YESTERDAY while the tiles
  // beside it show today — which read as the page contradicting itself ("25/25 sent" over "0/25").
  // Date it whenever it isn't today's.
  const ranAt = result.at ? new Date(result.at) : null;
  const fromToday = !!ranAt && ranAt.toDateString() === new Date().toDateString();

  const { replies, sent, after } = result;
  // Auto-responders are counted but never dressed up as leads — a support-desk receipt is not a reply.
  const human = replies.human ?? replies.people.filter((p) => p.intent !== "auto_reply").length;
  const robots = replies.people.length - human;
  const humans = replies.people.filter((p) => p.intent !== "auto_reply");
  const nothingLeft = after.toSend === 0 && after.dueFollowups === 0;

  return (
    <div className="mt-4 space-y-3">
      {!fromToday && ranAt && (
        <div className="text-[11px] text-[var(--faint)]">
          Last run — {ranAt.toLocaleString("sv-SE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
        </div>
      )}
      {/* Replies first — the only part that needs a human. */}
      <div className={`rounded-[14px] border p-4 ${human ? "border-[#34D399]/40 bg-[#34D399]/5" : "border-[var(--line)] bg-[var(--panel-2)]"}`}>
        <div className={dayLine}>
          <span className={`text-sm font-medium ${human ? "text-[#34D399]" : "text-[var(--text)]"}`}>
            {human ? `${human} new ${human === 1 ? "reply" : "replies"}` : "No new replies"}
          </span>
          <span className="text-[11px] text-[var(--faint)]">
            {replies.scanned} scanned
            {robots ? ` · ${robots} auto-responder${robots === 1 ? "" : "s"}` : ""}
            {replies.bounces ? ` · ${replies.bounces} bounced` : ""}
          </span>
        </div>
        {humans.length > 0 && (
          <div className="mt-3 space-y-2">
            {humans.map((p) => (
              <div key={p.id} className="rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2">
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-medium text-[var(--text)]">{p.name}</span>
                  {p.company && <span className="text-[var(--dim)]">· {p.company}</span>}
                  {p.tier && <span className={`ml-auto rounded px-1.5 py-0.5 text-[10px] ${TIER_STYLE[p.tier] ?? ""}`}>{p.tier}</span>}
                </div>
                {p.snippet && <p className="mt-1 text-[11px] leading-relaxed text-[var(--dim)]">{p.snippet}</p>}
              </div>
            ))}
            {/* /email/inbox was removed; every reply in the app is worked from one page now. */}
            <Link href="/outreach/replies" className="inline-flex items-center gap-1 text-[11px] text-[var(--ember)] hover:underline">Open replies</Link>
          </div>
        )}
        {replies.mailboxErrors.length > 0 && (
          <div className="mt-2 text-[11px] text-[#F59E0B]">Mailbox trouble: {replies.mailboxErrors.join(" · ")}</div>
        )}
      </div>

      {/* What went out. */}
      <div className="rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-4">
        <div className={dayLine}>
          <span className="text-sm font-medium text-[var(--text)]">{sent.total ? `${sent.total} sent` : "Nothing sent"}</span>
          <span className="text-[11px] text-[var(--faint)]">
            {sent.total ? `${sent.initials} new · ${sent.followups} follow-up${sent.followups === 1 ? "" : "s"}` : ""}
            {sent.failed ? ` · ${sent.failed} failed` : ""}
            {sent.bounced ? ` · ${sent.bounced} bounced` : ""}
          </span>
        </div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[var(--dim)]">
          {result.bookings.booked > 0 && <span className="text-[#34D399]">{result.bookings.booked} call booked</span>}
          {result.bookings.accountsCreated > 0 && <Link href="/prospects" className="text-[#34D399] hover:underline">{result.bookings.accountNames.join(", ")} → Prospects</Link>}
          {result.generated.processed > 0 && <span>{result.generated.processed} invites written</span>}
          {result.nurture.drafted > 0 && <span>{result.nurture.drafted} nudge draft{result.nurture.drafted === 1 ? "" : "s"} ready</span>}
          {sent.blocked && <span className="text-[#F59E0B]">Mailbox caps full — resumes tomorrow</span>}
          {sent.budgetReached && <span className="text-[#F59E0B]">Daily send budget reached</span>}
          {sent.newBudgetReached && (
            <span className="text-[#F59E0B]">
              Today&apos;s new emails are done — {sent.initialsToday}/{sent.newBudget} sent. Follow-ups still go out when they come due.
            </span>
          )}
          <span className={nothingLeft ? "text-[var(--faint)]" : "text-[#F59E0B]"}>
            {nothingLeft ? "Nothing else due today" : `Still due: ${after.toSend} to send · ${after.dueFollowups} follow-ups`}
          </span>
        </div>
        {result.errors.length > 0 && (
          <div className="mt-2 text-[11px] text-[#EF4444]">{result.errors.join(" · ")}</div>
        )}
      </div>
    </div>
  );
}
