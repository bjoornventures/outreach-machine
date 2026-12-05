"use client";

import { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import { useDash } from "@/components/DashContext";

/**
 * Global add-to-do modal. Two doors, because a to-do arrives two different ways.
 *
 * ── WRITE ONE ────────────────────────────────────────────────────────────────
 * Typed by hand. Unchanged, still the default, still what "+ Add" opens on.
 *
 * ── PASTE ANYTHING ───────────────────────────────────────────────────────────
 * Adam's own objection to Alessandro, 2026-09-06 [02:11:20]: "the to-do list, are those only from
 * calls? Because I've been trying to do it for my outreach, but there's always something new from
 * somewhere else. So I don't really use it... if I met that guy in person, or if I just did it on
 * email." Alessandro's answer [02:12:25]: "you need a filter to figure out what's a to-do —
 * whenever somebody commits to an action in a written or verbal way", and then the two of them
 * enumerate the channels: email, in-person (voice memo), Fathom, WhatsApp export.
 *
 * Fathom was the only one wired. `POST /api/todos/ingest` — the same commitment filter, over any
 * blob of text — existed with NO WAY TO REACH IT from the app, which is the same as not existing.
 * This is that door: paste a WhatsApp export, an email thread, or a voice-memo transcript, and the
 * commitments come out tagged by owner.
 */
export default function QuickTodo() {
  const { quickTodoOpen, closeQuickTodo, quickTodoPreset, accounts, reload } = useDash();
  const [mode, setMode] = useState<"one" | "paste">("one");
  const [text, setText] = useState("");
  /** What the paste door produced, so the modal can say what it did instead of just closing. */
  const [result, setResult] = useState<string | null>(null);
  const [accountId, setAccountId] = useState<string>("");
  const [due, setDue] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset each time it opens; default the client to the preset (active client).
  useEffect(() => {
    if (quickTodoOpen) {
      setMode("one");
      setText("");
      setDue("");
      setError(null);
      setResult(null);
      setAccountId(quickTodoPreset ?? "");
    }
  }, [quickTodoOpen, quickTodoPreset]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") closeQuickTodo(); }
    if (quickTodoOpen) document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [quickTodoOpen, closeQuickTodo]);

  if (!quickTodoOpen) return null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setSaving(true);
    setError(null);

    if (mode === "paste") {
      try {
        const res = await fetch("/api/todos/ingest", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text, account_id: accountId || null }),
        });
        const d = (await res.json().catch(() => ({}))) as { error?: string; created?: number; todos?: unknown[] };
        if (res.status === 202) { setError("Reading pasted text runs on your Mac. Add it as a plain to-do here, or paste it on the Mac."); return; }
        if (!res.ok) { setError(d.error ?? `Couldn't read that (${res.status})`); return; }
        const n = d.created ?? d.todos?.length ?? 0;
        // Report rather than close. Extraction is a judgement call, and "it found nothing" is a
        // result Adam needs to see — a modal that shuts either way teaches him not to trust it.
        setResult(n === 0
          ? "No commitments found in that. Nothing was added."
          : `${n} to-do${n === 1 ? "" : "s"} added.`);
        if (n > 0) { setText(""); await reload(); }
      } catch {
        setError("Couldn't read that — network error. Try again.");
      } finally { setSaving(false); }
      return;
    }

    try {
      // Check the response — a failed insert (e.g. the preset client was deleted → FK error) used to
      // close the modal and silently drop the to-do. Surface it and keep the modal open instead.
      const res = await fetch("/api/todos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, account_id: accountId || null, due_on: due || null }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setError((d as { error?: string }).error ?? `Couldn't save (${res.status})`);
        return;
      }
      await reload();
      closeQuickTodo();
    } catch {
      setError("Couldn't save — network error. Try again.");
    } finally {
      setSaving(false);
    }
  }

  const input = "w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none";

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/60 p-6 pt-28" onClick={closeQuickTodo}>
      <div className="w-full max-w-md rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-5 fade-in" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-1">
            {/* Two doors, side by side. "Write one" stays first and stays the default: the manual
                add is the one Adam reaches for most, and hiding it behind a mode switch would be
                a regression dressed up as a feature. */}
            {(["one", "paste"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => { setMode(m); setError(null); setResult(null); }}
                className={`rounded-md px-2.5 py-1 text-xs transition-colors cursor-pointer ${
                  mode === m ? "bg-[var(--blue)]/15 font-medium text-[#5BC8F0]" : "text-[#8A8A96] hover:text-[var(--text)]"
                }`}
              >
                {m === "one" ? "Write one" : "Paste anything"}
              </button>
            ))}
          </div>
          <button onClick={closeQuickTodo} className="text-[var(--faint)] hover:text-[var(--text)] cursor-pointer"><X size={16} /></button>
        </div>
        <form onSubmit={submit} className="space-y-3">
          {mode === "one" ? (
            <input
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="What needs doing?"
              className={input}
            />
          ) : (
            <>
              <textarea
                autoFocus
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={8}
                placeholder="Paste a WhatsApp export, an email thread, or a voice-memo transcript…"
                className={`${input} resize-y font-mono text-[12px] leading-relaxed`}
              />
              <p className="text-[11px] text-[var(--dim)]">
                Every commitment anyone made in here becomes a to-do, tagged with who owes it.
                Nothing else is kept.
              </p>
            </>
          )}
          <div className={mode === "paste" ? "grid grid-cols-1 gap-2" : "grid grid-cols-2 gap-2"}>
            <label className="block text-[11px] text-[var(--dim)]">Client
              <select value={accountId} onChange={(e) => setAccountId(e.target.value)} className={`${input} mt-1 cursor-pointer`}>
                <option value="">General (no client)</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.name}{a.kind === "prospect" ? " · prospect" : ""}</option>
                ))}
              </select>
            </label>
            {/* No due date on the paste door — the extractor reads dates out of the text itself,
                and one date applied to every commitment in a WhatsApp export would be wrong. */}
            {mode === "one" && (
              <label className="block text-[11px] text-[var(--dim)]">Due date (optional)
                <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className={`${input} mt-1`} />
              </label>
            )}
          </div>
          {error && <p className="text-[11px] text-red-400">{error}</p>}
          {result && <p className="text-[11px] text-[#34D399]">{result}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={closeQuickTodo} className="rounded-md border border-[var(--line)] px-3 py-2 text-xs text-[var(--dim)] hover:text-[var(--text)] cursor-pointer">Cancel</button>
            <button type="submit" disabled={saving || !text.trim()} className="inline-flex items-center gap-1.5 rounded-full bg-[var(--blue)] px-3 py-2 text-xs font-medium text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] disabled:opacity-50 cursor-pointer">
              <Plus size={13} />
              {saving
                ? (mode === "paste" ? "Reading…" : "Adding…")
                : (mode === "paste" ? "Pull out the to-dos" : "Add to-do")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
