"use client";

import { useCallback, useEffect, useState } from "react";
import { Plus, RefreshCw, Sparkles, Trash2, Wand2 } from "lucide-react";
import { HappinessDots, FathomLink } from "@/components/tracking-ui";
import { MetricChart, METRIC_LABELS, type SeriesPoint } from "@/components/MetricChart";
import { fmtMeetingDate } from "@/lib/tracking-types";
import type { Account, Asset, DataSource, KbEntry, Meeting, Todo } from "@/lib/tracking-types";

/* ────────────────────────── Meetings tab ────────────────────────── */

export function MeetingsTab({ accountId }: { accountId: string }) {
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/meetings?account_id=${accountId}`);
    if (res.ok) setMeetings((await res.json()) as Meeting[]);
  }, [accountId]);

  useEffect(() => { void load(); }, [load]);

  async function process(id: string) {
    setBusyId(id);
    setErr(null);
    try {
      // Durable SSE endpoint — we just await the stream end, then reload.
      const start = await fetch(`/api/meetings/${id}/process`, { method: "POST" });
      // The hosted hub answers 202: processing needs the Mac. Nothing will change here, so don't poll.
      if (start.status === 202) { setErr("This runs on your Mac. The hourly worker processes attached meetings."); return; }
      if (!start.ok) { setErr(`Couldn't start processing (${start.status}). Try again.`); return; }
      await start.body?.getReader().read();
      // Poll briefly until processed lands (work continues server-side).
      let done = false;
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        const res = await fetch(`/api/meetings?account_id=${accountId}`);
        if (res.ok) {
          const rows = (await res.json()) as Meeting[];
          setMeetings(rows);
          const row = rows.find((m) => m.id === id);
          if (row?.status === "processed") { done = true; break; }
        }
      }
      // Never flipped to processed → the extraction failed server-side. Surface it, don't reset silently.
      if (!done) setErr("Processing didn't finish — the transcript may be too short or the job failed. Try again.");
    } finally {
      setBusyId(null);
    }
  }

  if (!meetings.length) {
    return <p className="mt-8 text-sm text-[var(--faint)]">No meetings linked yet. Attach them from the Meetings inbox.</p>;
  }

  return (
    <div className="mt-6 space-y-3">
      {err && <p className="text-[11px] text-[#EF4444]">{err}</p>}
      {meetings.map((m) => (
        <div key={m.id} className="rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1">
              <FathomLink meeting={m} />
              <div className="mt-0.5 text-[11px] text-[var(--dim)]">{fmtMeetingDate(m.meeting_date)}</div>
            </div>
            <HappinessDots value={m.happiness} />
            <button
              onClick={() => void process(m.id)}
              disabled={busyId !== null}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--line)] px-2.5 py-1.5 text-[11px] text-[var(--muted)] hover:border-[#34D399] hover:text-[var(--text)] disabled:opacity-50 cursor-pointer"
            >
              <Sparkles size={11} className={busyId === m.id ? "animate-pulse" : ""} />
              {busyId === m.id ? "Processing…" : m.status === "processed" ? "Re-process" : "Process"}
            </button>
          </div>
          {m.summary && <p className="mt-3 border-t border-[var(--panel-2)] pt-3 text-xs leading-relaxed text-[var(--muted)]">{m.summary}</p>}
        </div>
      ))}
    </div>
  );
}

/* ────────────────────────── To-dos tab ────────────────────────── */

export function TodosTab({ accountId }: { accountId: string }) {
  const [todos, setTodos] = useState<Todo[]>([]);
  const [text, setText] = useState("");
  const [due, setDue] = useState("");
  const [working, setWorking] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/accounts/${accountId}/todos`);
    if (res.ok) setTodos((await res.json()) as Todo[]);
  }, [accountId]);

  useEffect(() => { void load(); }, [load]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim() || working) return; // `working` guard blocks a double-Enter creating duplicate rows
    setWorking(true);
    try {
      const res = await fetch(`/api/accounts/${accountId}/todos`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, due_on: due || null }),
      });
      if (!res.ok) return; // keep the typed text so it isn't lost on a failed insert
      setText("");
      setDue("");
      await load();
    } finally {
      setWorking(false);
    }
  }

  async function toggle(t: Todo) {
    await fetch(`/api/todos/${t.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ done: !t.done }),
    });
    await load();
  }

  async function remove(id: string) {
    await fetch(`/api/todos/${id}`, { method: "DELETE" });
    await load();
  }

  const overdue = (t: Todo) => !t.done && t.due_on && t.due_on < new Date().toISOString().slice(0, 10);

  return (
    <div className="mt-6 max-w-2xl">
      <form onSubmit={add} className="flex items-center gap-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Add a to-do…"
          className="flex-1 rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[#34D399] focus:outline-none"
        />
        <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className="rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-2 py-2 text-xs text-[var(--text)] focus:border-[#34D399] focus:outline-none" />
        <button type="submit" disabled={working || !text.trim()} className="inline-flex items-center gap-1 rounded-md bg-[#34D399] px-3 py-2 text-xs font-medium text-[var(--ink-on-blue)] hover:bg-[#10B981] disabled:opacity-50 cursor-pointer">
          <Plus size={12} /> Add
        </button>
      </form>
      <div className="mt-4 space-y-1.5">
        {todos.length === 0 && <p className="text-xs text-[var(--faint)]">Nothing to do — process a meeting or add one.</p>}
        {todos.map((t) => (
          <div key={t.id} className={`flex items-center gap-3 rounded-lg border px-3 py-2 ${t.done ? "border-[var(--panel-2)] opacity-50" : "border-[var(--line)] bg-[var(--panel-2)]"}`}>
            <input type="checkbox" checked={t.done} onChange={() => void toggle(t)} className="h-4 w-4 accent-[#34D399] cursor-pointer" />
            <span className={`flex-1 text-sm ${t.done ? "line-through text-[var(--dim)]" : "text-[var(--text)]"}`}>{t.text}</span>
            {t.source === "meeting" && <span className="rounded bg-[var(--panel-2)] px-1.5 py-0.5 text-[10px] text-[var(--dim)]">from call</span>}
            {t.due_on && (
              <span className={`text-[11px] tabular-nums ${overdue(t) ? "text-[#EF4444]" : "text-[var(--dim)]"}`}>{t.due_on}</span>
            )}
            <button onClick={() => void remove(t.id)} className="text-[var(--faint)] hover:text-[#EF4444] cursor-pointer">
              <Trash2 size={12} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ────────────────────────── Reach section (Overview) ────────────────────────── */

interface ConnectorMeta {
  type: string;
  label: string;
  metrics: string[];
  configFields: { key: string; label: string; placeholder?: string }[];
}

export function ReachSection({ accountId }: { accountId: string }) {
  const [sources, setSources] = useState<DataSource[]>([]);
  const [connectors, setConnectors] = useState<ConnectorMeta[]>([]);
  const [metricRows, setMetricRows] = useState<{ metric: string; value: number; captured_on: string }[]>([]);
  const [syncing, setSyncing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    const [sRes, cRes, mRes] = await Promise.all([
      fetch(`/api/accounts/${accountId}/sources`),
      fetch(`/api/connectors`),
      fetch(`/api/accounts/${accountId}/metrics?days=120`),
    ]);
    if (sRes.ok) setSources((await sRes.json()) as DataSource[]);
    if (cRes.ok) setConnectors((await cRes.json()) as ConnectorMeta[]);
    if (mRes.ok) setMetricRows(await mRes.json());
  }, [accountId]);

  useEffect(() => { void load(); }, [load]);

  async function syncNow(id: string) {
    setSyncing(id);
    try {
      await fetch(`/api/sources/${id}/sync`, { method: "POST" });
      await load();
    } finally {
      setSyncing(null);
    }
  }

  // Collapse to ONE point per (metric, date). Two data sources of the same type (e.g. the same IG
  // handle added twice) emit two rows per day for the same metric, which plotted as a sawtooth with a
  // wrong "latest" value. Keep the last value seen for a date instead of drawing both.
  const byMetricDate = new Map<string, Map<string, number>>();
  for (const r of metricRows) {
    const dates = byMetricDate.get(r.metric) ?? new Map<string, number>();
    dates.set(r.captured_on, Number(r.value));
    byMetricDate.set(r.metric, dates);
  }
  const series = new Map<string, SeriesPoint[]>();
  for (const [metric, dates] of byMetricDate) {
    const pts = [...dates.entries()]
      .map(([date, value]) => ({ date, value }))
      .sort((a, b) => (a.date < b.date ? -1 : 1));
    series.set(metric, pts);
  }

  return (
    <div className="rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-5">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Reach & data sources</h3>
        <button
          onClick={() => setAdding(true)}
          className="inline-flex items-center gap-1 rounded-md border border-[var(--line)] px-2.5 py-1.5 text-[11px] text-[var(--muted)] hover:border-[#34D399] hover:text-[var(--text)] cursor-pointer"
        >
          <Plus size={11} /> Add source
        </button>
      </div>

      {/* Source chips */}
      <div className="mt-3 flex flex-wrap gap-2">
        {sources.length === 0 && <p className="text-xs text-[var(--faint)]">No data sources connected.</p>}
        {sources.map((s) => {
          const meta = connectors.find((c) => c.type === s.type);
          return (
            <div
              key={s.id}
              className={`flex items-center gap-2 rounded-full border px-3 py-1.5 text-[11px] ${
                s.last_error ? "border-[#EF4444]/40 text-[#EF4444]" : "border-[var(--line)] text-[var(--muted)]"
              }`}
              title={s.last_error ?? (s.last_synced_at ? `Synced ${s.last_synced_at.slice(0, 16).replace("T", " ")}` : "Never synced")}
            >
              <span>{meta?.label ?? s.type}</span>
              {Object.values(s.config).filter(Boolean).length > 0 && (
                <span className="text-[var(--faint)]">{Object.values(s.config).filter(Boolean).join(" · ")}</span>
              )}
              <button onClick={() => void syncNow(s.id)} disabled={syncing !== null} className="text-[var(--faint)] hover:text-[#34D399] disabled:opacity-50 cursor-pointer" title="Sync now">
                <RefreshCw size={11} className={syncing === s.id ? "animate-spin" : ""} />
              </button>
            </div>
          );
        })}
      </div>

      {/* Charts */}
      {series.size > 0 && (
        <div className="mt-4 grid gap-3 lg:grid-cols-2">
          {[...series.entries()].map(([metric, pts]) => (
            <MetricChart key={metric} metric={metric} points={pts} />
          ))}
        </div>
      )}

      {adding && (
        <AddSourceModal
          accountId={accountId}
          connectors={connectors}
          existing={sources.map((s) => s.type)}
          onClose={() => setAdding(false)}
          onAdded={() => { setAdding(false); void load(); }}
        />
      )}
    </div>
  );
}

function AddSourceModal({
  accountId, connectors, existing, onClose, onAdded,
}: {
  accountId: string;
  connectors: ConnectorMeta[];
  existing: string[];
  onClose: () => void;
  onAdded: () => void;
}) {
  const [type, setType] = useState(connectors.find((c) => !existing.includes(c.type))?.type ?? connectors[0]?.type ?? "");
  const [config, setConfig] = useState<Record<string, string>>({});
  const [working, setWorking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const meta = connectors.find((c) => c.type === type);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setWorking(true);
    setErr(null);
    try {
      // Check the response — a 400/500 (unknown connector, DB error) used to close the modal as if it
      // had succeeded, leaving no chip and no error. Only close on success; otherwise show why.
      const res = await fetch(`/api/accounts/${accountId}/sources`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type, config }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setErr((d as { error?: string }).error ?? `Couldn't add source (${res.status})`);
        return;
      }
      onAdded();
    } catch {
      setErr("Couldn't add source — network error. Try again.");
    } finally {
      setWorking(false);
    }
  }

  const input = "mt-1 block w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[#34D399] focus:outline-none";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6" onClick={onClose}>
      <div className="w-full max-w-sm rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-6 fade-in" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-base font-semibold">Add data source</h2>
        <form onSubmit={submit} className="mt-4 space-y-3">
          <label className="block text-xs text-[var(--dim)]">Type
            <select value={type} onChange={(e) => { setType(e.target.value); setConfig({}); }} className={`${input} cursor-pointer`}>
              {connectors.map((c) => (
                <option key={c.type} value={c.type}>{c.label}</option>
              ))}
            </select>
          </label>
          {meta?.configFields.map((f) => (
            <label key={f.key} className="block text-xs text-[var(--dim)]">{f.label}
              <input
                value={config[f.key] ?? ""}
                onChange={(e) => setConfig((c) => ({ ...c, [f.key]: e.target.value }))}
                placeholder={f.placeholder}
                className={input}
              />
            </label>
          ))}
          {err && <p className="text-[11px] text-[#EF4444]">{err}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className="rounded-md border border-[var(--line)] px-3 py-2 text-xs text-[var(--dim)] hover:text-[var(--text)] cursor-pointer">Cancel</button>
            <button type="submit" disabled={working || !type} className="rounded-md bg-[#34D399] px-3 py-2 text-xs font-medium text-[var(--ink-on-blue)] hover:bg-[#10B981] disabled:opacity-50 cursor-pointer">
              {working ? "Adding…" : "Add source"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/* ────────────────────────── Knowledge Base tab ────────────────────────── */

interface KbPayload {
  entries: KbEntry[];
  vault_folder: string | null;
  vault_docs: { name: string; content: string }[];
  /** True on the hosted hub, where the vault does not exist. */
  hosted?: boolean;
}

const KB_CATEGORY_LABELS: Record<string, string> = {
  fact: "Facts", goal: "Goals", offer: "Offer", audience: "Audience",
  pain_point: "Pain points", testimonial: "Testimonials", decision: "Decisions",
};

export function KbTab({ accountId }: { accountId: string }) {
  const [data, setData] = useState<KbPayload | null>(null);
  const [openDoc, setOpenDoc] = useState<string | null>(null);
  const [newEntry, setNewEntry] = useState({ category: "fact", content: "" });
  const [working, setWorking] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/accounts/${accountId}/kb`);
    if (res.ok) setData((await res.json()) as KbPayload);
  }, [accountId]);

  useEffect(() => { void load(); }, [load]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!newEntry.content.trim() || working) return; // guard: a double-Enter would insert two identical entries
    setWorking(true);
    try {
      const res = await fetch(`/api/accounts/${accountId}/kb`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(newEntry),
      });
      if (!res.ok) return; // keep the typed content on failure
      setNewEntry({ category: "fact", content: "" });
      await load();
    } finally {
      setWorking(false);
    }
  }

  async function remove(id: string) {
    await fetch(`/api/kb/${id}`, { method: "DELETE" });
    await load();
  }

  if (!data) return <p className="mt-8 text-sm text-[var(--faint)] pulse-soft">Loading…</p>;

  const grouped = new Map<string, KbEntry[]>();
  for (const e of data.entries) {
    const arr = grouped.get(e.category) ?? [];
    arr.push(e);
    grouped.set(e.category, arr);
  }

  return (
    <div className="mt-6 grid gap-6 lg:grid-cols-2">
      {/* Extracted + manual KB entries */}
      <div>
        <h3 className="text-sm font-semibold">Extracted knowledge</h3>
        <form onSubmit={add} className="mt-3 flex items-center gap-2">
          <select
            value={newEntry.category}
            onChange={(e) => setNewEntry((n) => ({ ...n, category: e.target.value }))}
            className="rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-2 py-2 text-xs text-[var(--text)] cursor-pointer focus:outline-none"
          >
            {Object.entries(KB_CATEGORY_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
          <input
            value={newEntry.content}
            onChange={(e) => setNewEntry((n) => ({ ...n, content: e.target.value }))}
            placeholder="Add something worth remembering…"
            className="flex-1 rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-xs text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[#34D399] focus:outline-none"
          />
          <button type="submit" disabled={working || !newEntry.content.trim()} className="rounded-md bg-[#34D399] px-2.5 py-2 text-xs font-medium text-[var(--ink-on-blue)] hover:bg-[#10B981] disabled:opacity-50 cursor-pointer">
            <Plus size={12} />
          </button>
        </form>
        <div className="mt-4 space-y-4">
          {data.entries.length === 0 && <p className="text-xs text-[var(--faint)]">Empty — process a meeting to start filling this.</p>}
          {[...grouped.entries()].map(([cat, entries]) => (
            <div key={cat}>
              <h4 className="text-[11px] uppercase tracking-wider text-[var(--dim)]">{KB_CATEGORY_LABELS[cat] ?? cat}</h4>
              <div className="mt-1.5 space-y-1.5">
                {entries.map((e) => (
                  <div key={e.id} className="group flex items-start gap-2 rounded-lg border border-[var(--panel-2)] bg-[var(--panel-2)] px-3 py-2">
                    <p className="flex-1 text-xs leading-relaxed text-[var(--muted)]">{e.content}</p>
                    <button onClick={() => void remove(e.id)} className="mt-0.5 hidden text-[var(--faint)] hover:text-[#EF4444] group-hover:block cursor-pointer">
                      <Trash2 size={11} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Vault docs (read-only) */}
      <div>
        <h3 className="text-sm font-semibold">
          Vault context{" "}
          {data.vault_folder && <span className="ml-1 text-[11px] font-normal text-[var(--faint)]">{data.vault_folder}/_context</span>}
        </h3>
        {data.vault_docs.length === 0 ? (
          <p className="mt-3 text-xs text-[var(--faint)]">
            {data.hosted
              ? "Brand documents are under Brand → Brand documents. Vault files show on the Mac."
              : "No vault _context folder found for this account."}
          </p>
        ) : (
          <div className="mt-3 space-y-1.5">
            {data.vault_docs.map((d) => (
              <div key={d.name} className="rounded-lg border border-[var(--panel-2)] bg-[var(--panel-2)]">
                <button
                  onClick={() => setOpenDoc(openDoc === d.name ? null : d.name)}
                  className="flex w-full items-center justify-between px-3 py-2 text-left text-xs text-[var(--text)] cursor-pointer"
                >
                  {d.name}
                  <span className="text-[var(--faint)]">{openDoc === d.name ? "−" : "+"}</span>
                </button>
                {openDoc === d.name && (
                  <pre className="max-h-80 overflow-y-auto whitespace-pre-wrap border-t border-[var(--panel-2)] px-3 py-2 text-[11px] leading-relaxed text-[var(--muted)]">
                    {d.content}
                  </pre>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ────────────────────────── Assets tab ────────────────────────── */

const ASSET_TYPES = [
  { type: "landing_page", label: "Landing page" },
  { type: "script", label: "Video script" },
  { type: "offer_doc", label: "Offer doc" },
  { type: "analysis", label: "Account analysis" },
];

export function AssetsTab({ accountId }: { accountId: string }) {
  const [assets, setAssets] = useState<Asset[]>([]);
  const [generating, setGenerating] = useState<string | null>(null);
  const [instructions, setInstructions] = useState("");
  const [preview, setPreview] = useState<Asset | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/accounts/${accountId}/assets`);
    if (res.ok) setAssets((await res.json()) as Asset[]);
  }, [accountId]);

  useEffect(() => { void load(); }, [load]);

  async function generate(type: string) {
    setGenerating(type);
    setErr(null);
    try {
      const start = await fetch(`/api/accounts/${accountId}/assets/generate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type, instructions: instructions || undefined }),
      });
      if (start.status === 202) { setErr("Deliverables are generated on your Mac. Open the hub there and press this."); return; }
      if (!start.ok) { setErr(`Couldn't start generation (${start.status}).`); return; }
      await start.body?.getReader().read();
      // Work continues server-side (durable); poll for the new asset.
      const before = assets.length;
      let appeared = false;
      for (let i = 0; i < 100; i++) {
        await new Promise((r) => setTimeout(r, 5000));
        const res = await fetch(`/api/accounts/${accountId}/assets`);
        if (res.ok) {
          const rows = (await res.json()) as Asset[];
          setAssets(rows);
          if (rows.length > before) { appeared = true; break; }
        }
      }
      // If nothing new landed the durable job errored server-side — say so instead of a silent give-up.
      if (!appeared) setErr("Generation didn't finish — the job may have failed. Try again.");
    } catch {
      setErr("Generation failed — network error. Try again.");
    } finally {
      setGenerating(null);
    }
  }

  async function openPreview(id: string) {
    const res = await fetch(`/api/deliverables/${id}`);
    if (res.ok) setPreview((await res.json()) as Asset);
  }

  async function remove(id: string) {
    await fetch(`/api/deliverables/${id}`, { method: "DELETE" });
    await load();
  }

  return (
    <div className="mt-6">
      <div className="rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-5">
        <h3 className="text-sm font-semibold">Generate value asset</h3>
        <p className="mt-1 text-xs text-[var(--dim)]">
          Built from everything known about this account — KB, calls, metrics, vault context. Build the value <em>before</em> they pay.
        </p>
        <input
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          placeholder="Optional direction (e.g. 'landing page for their new e-book about forex risk')"
          className="mt-3 block w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[#34D399] focus:outline-none"
        />
        <div className="mt-3 flex flex-wrap gap-2">
          {ASSET_TYPES.map((t) => (
            <button
              key={t.type}
              onClick={() => void generate(t.type)}
              disabled={generating !== null}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] px-3 py-2 text-xs text-[var(--text)] hover:border-[#34D399] disabled:opacity-50 cursor-pointer"
            >
              <Wand2 size={12} className={generating === t.type ? "animate-pulse" : ""} />
              {generating === t.type ? "Generating…" : t.label}
            </button>
          ))}
        </div>
        {err && <p className="mt-3 text-[11px] text-[#EF4444]">{err}</p>}
      </div>

      <div className="mt-4 space-y-2">
        {assets.map((a) => (
          <div key={a.id} className="flex items-center gap-3 rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm text-[var(--text)]">{a.title}</div>
              <div className="text-[11px] text-[var(--dim)]">{a.type.replace("_", " ")} · {a.created_at.slice(0, 10)}</div>
            </div>
            <button onClick={() => void openPreview(a.id)} className="rounded-md border border-[var(--line)] px-2.5 py-1.5 text-[11px] text-[var(--muted)] hover:border-[#34D399] hover:text-[var(--text)] cursor-pointer">
              Preview
            </button>
            {a.format === "html" && (
              <a href={`/api/deliverables/${a.id}?raw=1`} target="_blank" rel="noreferrer" className="rounded-md border border-[var(--line)] px-2.5 py-1.5 text-[11px] text-[var(--muted)] hover:border-[#34D399] hover:text-[var(--text)]">
                Open ↗
              </a>
            )}
            <button onClick={() => void remove(a.id)} className="text-[var(--faint)] hover:text-[#EF4444] cursor-pointer">
              <Trash2 size={13} />
            </button>
          </div>
        ))}
      </div>

      {preview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6" onClick={() => setPreview(null)}>
          <div className="flex h-[85vh] w-full max-w-4xl flex-col rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] fade-in" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-[var(--panel-2)] px-4 py-3">
              <span className="text-sm font-medium text-[var(--text)]">{preview.title}</span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => { void navigator.clipboard.writeText(preview.content); }}
                  className="rounded-md border border-[var(--line)] px-2.5 py-1.5 text-[11px] text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
                >
                  Copy
                </button>
                <button onClick={() => setPreview(null)} className="rounded-md border border-[var(--line)] px-2.5 py-1.5 text-[11px] text-[var(--dim)] hover:text-[var(--text)] cursor-pointer">
                  Close
                </button>
              </div>
            </div>
            {preview.format === "html" ? (
              <iframe title={preview.title} src={`/api/deliverables/${preview.id}?raw=1`} className="w-full flex-1 rounded-b-2xl bg-white" sandbox="" />
            ) : (
              <pre className="flex-1 overflow-y-auto whitespace-pre-wrap p-5 text-xs leading-relaxed text-[var(--muted)]">{preview.content}</pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
