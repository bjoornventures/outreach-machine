"use client";

// A client's API keys, on their account page.
//
// This is the screen for Alessandro's rule — "Never on the computer. In the database, encrypted
// variables" — and the reason it is a screen at all rather than only a CLI is that the moment a
// client hands over a key is a moment Adam is already looking at their account, not a terminal.
//
// It shows NAMES and never values. Values go in and are never displayed again; reading one back is
// a deliberate act at a terminal (`scripts/client-secrets.mts get`). A panel that could reveal a
// client's Stripe key would make every screenshare of this dashboard a liability.

import { useCallback, useEffect, useState } from "react";
import { KeyRound, Plus, Trash2 } from "lucide-react";

type Secret = { id: string; key_name: string; note: string | null; created_at: string; rotated_at: string | null };

export default function SecretsPanel({ accountId }: { accountId: string }) {
  const [secrets, setSecrets] = useState<Secret[] | null>(null);
  const [configured, setConfigured] = useState(true);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ key_name: "", value: "", note: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/accounts/${accountId}/secrets`);
    if (!res.ok) return;
    const j = (await res.json()) as { configured: boolean; secrets: Secret[] };
    setConfigured(j.configured);
    setSecrets(j.secrets);
  }, [accountId]);
  useEffect(() => { void load(); }, [load]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.key_name.trim() || !draft.value || busy) return;
    setBusy(true); setErr(null);
    try {
      const res = await fetch(`/api/accounts/${accountId}/secrets`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(draft),
      });
      if (!res.ok) { setErr(((await res.json()) as { error?: string }).error ?? "Could not save."); return; }
      setSecrets(((await res.json()) as { secrets: Secret[] }).secrets);
      // Clear the value immediately — it should not sit in a React state tree any longer than the
      // request needs it to.
      setDraft({ key_name: "", value: "", note: "" });
      setAdding(false);
    } finally { setBusy(false); }
  }

  async function remove(name: string) {
    const res = await fetch(`/api/accounts/${accountId}/secrets?key_name=${encodeURIComponent(name)}`, { method: "DELETE" });
    if (res.ok) setSecrets(((await res.json()) as { secrets: Secret[] }).secrets);
  }

  if (!secrets) return null;

  return (
    <div className="mt-8">
      <div className="mb-2 flex items-center justify-between">
        <p className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-[var(--faint)]">
          <KeyRound size={11} /> Their API keys
        </p>
        <button onClick={() => setAdding((v) => !v)}
          className="flex items-center gap-1 rounded border border-[var(--line)] px-2 py-1 text-xs text-[#AAA] hover:border-[var(--faint)]">
          <Plus size={12} /> Add
        </button>
      </div>

      {!configured && (
        <p className="rounded border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-2 py-1.5 text-xs text-[#F59E0B]">
          SECRETS_MASTER_KEY is not set — this server cannot encrypt or decrypt. Run{" "}
          <code>npx tsx scripts/secrets.mts status</code>.
        </p>
      )}

      {adding && configured && (
        <form onSubmit={save} className="mb-3 space-y-2 rounded border border-[var(--line)] bg-[#111] p-3">
          <input value={draft.key_name} onChange={(e) => setDraft({ ...draft, key_name: e.target.value })}
            placeholder="STRIPE_API_KEY" spellCheck={false}
            className="w-full rounded border border-[var(--line)] bg-[var(--panel-2)] px-2 py-1.5 font-mono text-xs text-[var(--muted)] outline-none focus:border-[var(--faint)]" />
          {/* type=password so a shoulder or a screenshare does not read it while it is being pasted */}
          <input value={draft.value} onChange={(e) => setDraft({ ...draft, value: e.target.value })}
            type="password" placeholder="the key itself — stored encrypted, never shown again" autoComplete="off"
            className="w-full rounded border border-[var(--line)] bg-[var(--panel-2)] px-2 py-1.5 font-mono text-xs text-[var(--muted)] outline-none focus:border-[var(--faint)]" />
          <input value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })}
            placeholder="what it's for (optional)"
            className="w-full rounded border border-[var(--line)] bg-[var(--panel-2)] px-2 py-1.5 text-xs text-[var(--muted)] outline-none focus:border-[var(--faint)]" />
          <div className="flex items-center gap-2">
            <button type="submit" disabled={busy || !draft.key_name.trim() || !draft.value}
              className="rounded border border-[var(--ember)]/40 px-2 py-1 text-xs text-[var(--ember)] hover:bg-[var(--blue)]/10 disabled:border-[var(--line)] disabled:text-[var(--faint)]">
              {busy ? "Encrypting…" : "Store encrypted"}
            </button>
            <span className="text-[10px] text-[var(--faint)]">Encrypted with pgcrypto. The key to decrypt is in the Keychain, not the database.</span>
          </div>
          {err && <p className="text-xs text-[#F87171]">{err}</p>}
        </form>
      )}

      {!secrets.length && <p className="text-xs text-[var(--faint)]">No keys from this client.</p>}
      {secrets.map((s) => (
        <div key={s.id} className="group flex items-center gap-2 border-b border-[#1A1A1A] py-1.5 text-xs last:border-0">
          <span className="font-mono text-[var(--muted)]">{s.key_name}</span>
          <span className="text-[10px] text-[var(--faint)]">
            added {s.created_at.slice(0, 10)}{s.rotated_at ? ` · rotated ${s.rotated_at.slice(0, 10)}` : ""}
            {s.note ? ` · ${s.note}` : ""}
          </span>
          <span className="flex-1" />
          <button onClick={() => void remove(s.key_name)} title="Delete"
            className="text-[var(--faint)] opacity-0 transition group-hover:opacity-100 hover:text-[#F87171]">
            <Trash2 size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}
