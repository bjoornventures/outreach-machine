"use client";

// The questionnaire link on an account's page: mint it, copy it, open it as they see it, and once
// it is in, a quiet "in" badge that jumps to the Questionnaires list. The URL comes from the API,
// which always returns the public hub address: a link copied on the Mac is never 127.0.0.1.

import { useEffect, useState } from "react";
import Link from "next/link";
import { Check, ClipboardList, Copy, ExternalLink, Loader2 } from "lucide-react";

interface State { token: string | null; url?: string | null; submittedAt: string | null }

const BTN = "inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-xs text-[var(--text)] hover:border-[var(--ember)] cursor-pointer disabled:opacity-60";

export default function QuestionnaireLink({ accountId }: { accountId: string }) {
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/accounts/${accountId}/onboarding-link`)
      .then((r) => (r.ok ? (r.json() as Promise<State>) : null))
      .then((s) => { if (s && !cancelled) setState(s); })
      .catch(() => { /* the button simply stays hidden */ });
    return () => { cancelled = true; };
  }, [accountId]);

  const url = state?.token ? (state.url ?? `${window.location.origin}/q/${state.token}`) : null;

  async function copy(u: string) {
    try {
      await navigator.clipboard.writeText(u);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch { /* clipboard blocked: the title still shows the URL */ }
  }

  async function mint() {
    setBusy(true); setError(null);
    try {
      const r = await fetch(`/api/accounts/${accountId}/onboarding-link`, { method: "POST" });
      if (!r.ok) { setError("Could not create the link. Try again."); return; }
      const d = (await r.json()) as { token: string; url?: string };
      const u = d.url ?? `${window.location.origin}/q/${d.token}`;
      setState((s) => ({ token: d.token, url: u, submittedAt: s?.submittedAt ?? null }));
      await copy(u);
    } catch {
      setError("Could not create the link. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!state) return null;

  if (state.submittedAt) {
    const when = new Date(state.submittedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
    return (
      <Link href="/onboarding" className={BTN} title="Open the submission on the Questionnaires page">
        <Check size={13} className="text-[var(--good)]" /> Questionnaire in · {when}
      </Link>
    );
  }

  if (url) {
    return (
      <span className="inline-flex items-center gap-1">
        <button type="button" onClick={() => void copy(url)} className={BTN} title={url}>
          {copied ? <Check size={13} className="text-[var(--good)]" /> : <Copy size={13} />}
          {copied ? "Link copied" : "Copy questionnaire link"}
        </button>
        <a href={url} target="_blank" rel="noreferrer" className={BTN} title="Open the questionnaire as they see it">
          <ExternalLink size={13} />
        </a>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-2">
      <button type="button" onClick={() => void mint()} disabled={busy} className={BTN} title="Create this account's questionnaire link and copy it">
        {busy ? <Loader2 size={13} className="animate-spin" /> : <ClipboardList size={13} />} Questionnaire link
      </button>
      {error && <span className="text-[11px] text-[var(--bad)]">{error}</span>}
    </span>
  );
}
