"use client";

// The internal side of the client's roadmap.
//
// Kept as its own file rather than another export from components/account-tabs.tsx because it is
// the only tab that writes something a CLIENT reads. That deserves to be obvious from the import,
// and it is why every row carries a visible/hidden control you have to look at.

import { useCallback, useEffect, useState } from "react";
import { Eye, EyeOff, GripVertical, Plus, Trash2 } from "lucide-react";

interface Item {
  id: string;
  title: string;
  detail: string | null;
  phase: string | null;
  status: "planned" | "in_progress" | "done" | "blocked";
  target_date: string | null;
  position: number;
  visible: boolean;
  todo_id: string | null;
}

const STATUS_TONE: Record<Item["status"], string> = {
  planned:     "text-[var(--dim)] border-[var(--faint)]",
  in_progress: "text-[var(--ember)] border-[var(--ember)]/40",
  done:        "text-[#34D399] border-[#34D399]/40",
  blocked:     "text-[#F59E0B] border-[#F59E0B]/40",
};
const STATUSES: Item["status"][] = ["planned", "in_progress", "done", "blocked"];

export default function RoadmapTab({ accountId, portalUrl }: { accountId: string; portalUrl: string | null }) {
  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState("");
  const [phase, setPhase] = useState("");
  const [target, setTarget] = useState("");

  const load = useCallback(async () => {
    const res = await fetch(`/api/accounts/${accountId}/roadmap`);
    if (res.ok) setItems((await res.json()) as Item[]);
    setLoading(false);
  }, [accountId]);

  useEffect(() => { void load(); }, [load]);

  async function add() {
    if (!title.trim()) return;
    await fetch(`/api/accounts/${accountId}/roadmap`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title, phase: phase || null, target_date: target || null }),
    });
    setTitle(""); setPhase(""); setTarget("");
    await load();
  }

  async function patch(id: string, body: Partial<Item>) {
    // Optimistic: the roadmap is edited in bursts and a round-trip per keystroke-adjacent click
    // makes it feel broken. Reconciled by the reload below.
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, ...body } as Item : i)));
    await fetch(`/api/accounts/${accountId}/roadmap/${id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    await load();
  }

  async function remove(id: string) {
    setItems((prev) => prev.filter((i) => i.id !== id));
    await fetch(`/api/accounts/${accountId}/roadmap/${id}`, { method: "DELETE" });
    await load();
  }

  if (loading) return <p className="text-xs text-[var(--faint)] pulse-soft">Loading the roadmap…</p>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-[var(--faint)]">
          What the client sees. Hidden rows stay internal — nothing here is a surprise to them.
        </p>
        {portalUrl && (
          <a href={portalUrl} target="_blank" rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] px-2.5 py-1.5 text-[11px] text-[var(--dim)] hover:border-[var(--ember)] hover:text-[var(--ember)]">
            <Eye size={12} /> Open their view
          </a>
        )}
      </div>

      {/* Add */}
      <div className="flex flex-wrap gap-2 rounded-lg border border-[var(--panel-2)] bg-[var(--panel-2)] p-3">
        <input value={title} onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void add(); }}
          placeholder="What happens next…"
          className="min-w-[220px] flex-1 rounded-md border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-[13px] text-[var(--text)] outline-none focus:border-[var(--ember)] placeholder:text-[var(--faint)]" />
        <input value={phase} onChange={(e) => setPhase(e.target.value)} placeholder="Phase"
          className="w-28 rounded-md border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-[13px] text-[var(--text)] outline-none focus:border-[var(--ember)] placeholder:text-[var(--faint)]" />
        <input type="date" value={target} onChange={(e) => setTarget(e.target.value)}
          className="rounded-md border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-[13px] text-[var(--muted)] outline-none focus:border-[var(--ember)]" />
        <button onClick={() => void add()} disabled={!title.trim()}
          className="inline-flex items-center gap-1.5 rounded-full bg-[var(--blue)] px-3 py-1.5 text-xs font-medium text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] disabled:opacity-40 cursor-pointer">
          <Plus size={13} /> Add
        </button>
      </div>

      {items.length === 0 ? (
        <p className="text-xs text-[var(--faint)]">Nothing on the roadmap yet.</p>
      ) : (
        <div className="space-y-1.5">
          {items.map((i) => (
            <div key={i.id}
              className={`flex items-center gap-3 rounded-lg border bg-[var(--panel-2)] px-3 py-2.5 ${
                i.visible ? "border-[var(--panel-2)]" : "border-dashed border-[#252525] opacity-60"
              }`}>
              <GripVertical size={13} className="shrink-0 text-[var(--faint)]" />
              <input
                defaultValue={i.title}
                onBlur={(e) => { if (e.target.value !== i.title) void patch(i.id, { title: e.target.value }); }}
                className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--text)] outline-none"
              />
              {i.phase && <span className="shrink-0 rounded bg-[#1A1A1A] px-1.5 py-px text-[10px] text-[var(--dim)]">{i.phase}</span>}
              <select value={i.status} onChange={(e) => void patch(i.id, { status: e.target.value as Item["status"] })}
                className={`shrink-0 rounded border bg-[var(--bg)] px-1.5 py-0.5 text-[10px] outline-none cursor-pointer ${STATUS_TONE[i.status]}`}>
                {STATUSES.map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}
              </select>
              <input type="date" defaultValue={i.target_date ?? ""}
                onBlur={(e) => { if ((e.target.value || null) !== i.target_date) void patch(i.id, { target_date: e.target.value || null }); }}
                className="w-[120px] shrink-0 rounded border border-[#232323] bg-[var(--bg)] px-1.5 py-0.5 text-[10px] text-[var(--dim)] outline-none" />
              {/* Visibility is a deliberate, visible control — not inferred from status. The
                  internal plan and the plan the client reads are not the same document. */}
              <button onClick={() => void patch(i.id, { visible: !i.visible })}
                title={i.visible ? "Client can see this" : "Internal only"}
                className={`shrink-0 cursor-pointer ${i.visible ? "text-[#34D399]" : "text-[var(--faint)]"}`}>
                {i.visible ? <Eye size={13} /> : <EyeOff size={13} />}
              </button>
              <button onClick={() => void remove(i.id)} className="shrink-0 text-[#3a3a3a] hover:text-[#EF4444] cursor-pointer">
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
