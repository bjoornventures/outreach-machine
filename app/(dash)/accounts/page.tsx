"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Search, Bell } from "lucide-react";
import { StatusPill, TierBadge, StatTile, timeAgo } from "@/components/tracking-ui";
import { formatMoney } from "@/lib/money";
import type { AccountListRow } from "@/lib/tracking-types";

type AccountRow = AccountListRow & { mrr: number; currency: string; deal_count: number; open_todos: number; overdue_todos: number };

/** Red-alert bell (things that need doing) — overdue = red, open = amber. */
function AlertBell({ open, overdue }: { open: number; overdue: number }) {
  if (open === 0) return <span className="text-[var(--faint)]">—</span>;
  const color = overdue > 0 ? "#EF4444" : "#F59E0B";
  return (
    <span
      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium tabular-nums"
      style={{ color, background: `${color}1A` }}
      title={overdue > 0 ? `${overdue} overdue · ${open} open` : `${open} open to-do${open > 1 ? "s" : ""}`}
    >
      <Bell size={11} className={overdue > 0 ? "" : ""} />
      {overdue > 0 ? overdue : open}
    </span>
  );
}

// Clients only. Prospects live in the CRM; the two were one list once and nobody could tell who paid.
// Adam's own brand (`internal`) is listed with them since 29 Oct 2026 ("my personal brand is gonna be a
// client … so that I can see myself as a client in there"); the tiles still count paying clients only.
const FILTERS = [
  { key: "all", label: "All clients" },
  { key: "internal", label: "Own brand" },
] as const;

export default function AccountsPage() {
  const router = useRouter();
  const [rows, setRows] = useState<AccountRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["key"]>("all");
  const [query, setQuery] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [loadError, setLoadError] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const res = await fetch("/api/accounts");
      // A failed load must NOT fall through to "No clients yet" — that empty state invites seeding
      // duplicates over a live database. Flag the error and show a retry instead.
      if (res.ok) setRows((await res.json()) as AccountRow[]);
      else setLoadError(true);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // Everyone this page lists before the search box narrows it. "No clients yet" is only true when
  // this is empty; a search that finds nobody says "No match" instead.
  const inFilter = useMemo(
    () => (filter === "internal" ? rows.filter((a) => a.status === "internal") : rows.filter((a) => a.kind === "client")),
    [rows, filter],
  );

  const filtered = useMemo(() => {
    let r = inFilter;
    if (query.trim()) {
      const q = query.toLowerCase();
      r = r.filter((a) =>
        a.name.toLowerCase().includes(q) || (a.company ?? "").toLowerCase().includes(q)
      );
    }
    // Surface the ones that need action: overdue first, then open to-dos, then potential.
    return [...r].sort((x, y) =>
      y.overdue_todos - x.overdue_todos ||
      y.open_todos - x.open_todos ||
      (y.potential_score ?? 0) - (x.potential_score ?? 0)
    );
  }, [inFilter, query]);

  const tiles = useMemo(() => {
    const weekAgo = Date.now() - 7 * 86400000;
    const real = rows.filter((a) => a.status !== "internal" && a.kind === "client");
    return {
      clients: real.filter((a) => a.kind === "client" && a.status === "active").length,
      inactive: real.filter((a) => ["paused", "churned", "lost", "not_a_fit"].includes(a.status)).length,
      newThisWeek: real.filter((a) => new Date(a.created_at).getTime() > weekAgo).length,
    };
  }, [rows]);

  return (
    <div className="fade-in">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="page-title">Clients</h1>
          <p className="page-sub">Everyone who pays you. People you are still talking to are in the CRM.</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowAdd(true)}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#34D399] px-3 py-2 text-xs font-medium text-[var(--ink-on-blue)] transition-colors hover:bg-[#10B981] cursor-pointer"
          >
            <Plus size={13} />
            Add client
          </button>
        </div>
      </div>

      {/* Overview tiles (Alessandro's Leads / Active / Inactive / New this week) */}
      <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <StatTile label="Active clients" value={String(tiles.clients)} />
        <StatTile label="Inactive" value={String(tiles.inactive)} hint="paused / churned / lost" />
        <StatTile label="New this week" value={String(tiles.newThisWeek)} />
      </div>

      <div className="mt-6 flex items-center gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            onClick={() => setFilter(f.key)}
            className={`rounded-full border px-3 py-1 text-xs transition-colors cursor-pointer ${
              filter === f.key
                ? "border-[#34D399] bg-[#34D399]/10 text-[#34D399]"
                : "border-[var(--line)] text-[var(--dim)] hover:text-[var(--text)]"
            }`}
          >
            {f.label}
          </button>
        ))}
        <div className="relative ml-auto">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--faint)]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search…"
            className="w-56 rounded-md border border-[var(--line)] bg-[var(--panel-2)] py-1.5 pl-8 pr-3 text-xs text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[#34D399] focus:outline-none"
          />
        </div>
      </div>

      {loading ? (
        <div className="mt-12 text-center text-sm text-[var(--faint)] pulse-soft">Loading…</div>
      ) : loadError ? (
        <div className="mt-12 rounded-[14px] border border-dashed border-[#EF4444]/40 p-12 text-center">
          <p className="text-sm text-[#EF4444]">Couldn&apos;t load your clients. This is a connection problem, not an empty list. Try again.</p>
          <button onClick={() => void load()} className="mt-4 rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-xs text-[var(--text)] hover:border-[#34D399] cursor-pointer">Retry</button>
        </div>
      ) : inFilter.length === 0 ? (
        <div className="mt-12 rounded-[14px] border border-dashed border-[var(--line)] p-12 text-center">
          <p className="text-sm text-[var(--dim)]">{filter === "internal" ? "No own brand here yet." : "No clients yet. Press Add client to add your first one."}</p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="mt-12 rounded-[14px] border border-dashed border-[var(--line)] p-12 text-center">
          <p className="text-sm text-[var(--dim)]">No match.</p>
        </div>
      ) : (
        <div className="mt-4 overflow-hidden rounded-[14px] border border-[var(--line)]">
          <table className="w-full text-left text-sm">
            <thead className="bg-[var(--panel-2)] text-[11px] uppercase tracking-wider text-[var(--dim)]">
              <tr>
                <th className="px-4 py-3 font-medium">Name</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Potential</th>
                <th className="px-4 py-3 text-center font-medium">Alerts</th>
                <th className="px-4 py-3 text-right font-medium">MRR</th>
                <th className="px-4 py-3 text-right font-medium">Last touch</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((a) => (
                <tr
                  key={a.id}
                  onClick={() => router.push(`/accounts/${a.id}`)}
                  className="cursor-pointer border-t border-[var(--panel-2)] transition-colors hover:bg-[var(--panel-2)]"
                >
                  <td className="px-4 py-3">
                    <div className="font-medium text-[var(--text)]">{a.name}</div>
                    {a.company && <div className="text-xs text-[var(--dim)]">{a.company}</div>}
                  </td>
                  <td className="px-4 py-3"><StatusPill status={a.status} /></td>
                  <td className="px-4 py-3"><TierBadge tier={a.potential_tier} score={a.potential_score} /></td>
                  <td className="px-4 py-3 text-center"><AlertBell open={a.open_todos} overdue={a.overdue_todos} /></td>
                  <td className="px-4 py-3 text-right tabular-nums text-[var(--text)]">
                    {a.mrr > 0 ? formatMoney(a.mrr, a.currency) : <span className="text-[var(--faint)]">—</span>}
                  </td>
                  <td className="px-4 py-3 text-right text-xs text-[var(--dim)]">{timeAgo(a.last_touch_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showAdd && (
        <AddAccountModal
          onClose={() => setShowAdd(false)}
          // Straight to their page: that is where the portal link, the questionnaire and the plan are.
          onAdded={(id) => { setShowAdd(false); if (id) router.push(`/accounts/${id}`); else void load(); }}
        />
      )}
    </div>
  );
}

// This page is for clients, so "Add client" always makes a client. Prospects are added in the CRM.
function AddAccountModal({ onClose, onAdded }: { onClose: () => void; onAdded: (id: string | null) => void }) {
  const [form, setForm] = useState({
    name: "", company: "", kind: "client", email: "", linkedin_url: "",
    website: "", instagram_handle: "", telegram_channel: "", notes: "",
  });
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setWorking(true);
    setError(null);
    try {
      const res = await fetch("/api/accounts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(form),
      });
      const d = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!res.ok) throw new Error(d.error ?? `Could not add the client (${res.status}).`);
      onAdded(d.id ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not add the client.");
    } finally {
      setWorking(false);
    }
  }

  const input = "mt-1 block w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[#34D399] focus:outline-none";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6" onClick={onClose}>
      <div
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-6 fade-in"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-base font-semibold">Add client</h2>
        <form onSubmit={submit} className="mt-4 space-y-3">
          <label className="block text-xs text-[var(--dim)]">Name *
            <input required value={form.name} onChange={set("name")} className={input} />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs text-[var(--dim)]">Company
              <input value={form.company} onChange={set("company")} className={input} />
            </label>
            <label className="block text-xs text-[var(--dim)]">Email
              <input type="email" value={form.email} onChange={set("email")} className={input} />
            </label>
          </div>
          <label className="block text-xs text-[var(--dim)]">LinkedIn URL
            <input value={form.linkedin_url} onChange={set("linkedin_url")} className={input} />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs text-[var(--dim)]">Website
              <input value={form.website} onChange={set("website")} className={input} />
            </label>
            <label className="block text-xs text-[var(--dim)]">Instagram handle
              <input value={form.instagram_handle} onChange={set("instagram_handle")} placeholder="without @" className={input} />
            </label>
          </div>
          <label className="block text-xs text-[var(--dim)]">Telegram channel
            <input value={form.telegram_channel} onChange={set("telegram_channel")} placeholder="t.me/…" className={input} />
          </label>
          <label className="block text-xs text-[var(--dim)]">Notes
            <textarea value={form.notes} onChange={set("notes")} rows={2} className={input} />
          </label>
          {error && (
            <div className="rounded border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-[11px] text-[#EF4444]">{error}</div>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className="rounded-md border border-[var(--line)] px-3 py-2 text-xs text-[var(--dim)] hover:text-[var(--text)] cursor-pointer">
              Cancel
            </button>
            <button
              type="submit"
              disabled={working || !form.name}
              className="rounded-md bg-[#34D399] px-3 py-2 text-xs font-medium text-[var(--ink-on-blue)] hover:bg-[#10B981] disabled:opacity-50 cursor-pointer"
            >
              {working ? "Adding…" : "Add client"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
