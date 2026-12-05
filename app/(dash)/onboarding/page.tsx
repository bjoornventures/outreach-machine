"use client";

// Every questionnaire that came in, newest first, with where it stands in plain words and one link
// to that person's page. Everything else (making the brand assets, converting, the Blueprint) is
// done from the path strip on the person page, so this page is just the list (7 Nov 2026).

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { fetchArray } from "@/lib/fetch-json";
import { Users, Loader2, Check, ArrowRight } from "lucide-react";

interface Submission {
  id: string;
  client_name: string;
  client_email: string;
  business_name: string;
  status: string;
  created_at: string;
  updated_at?: string;
  drive_folder_url: string | null;
  /** The account this submission belongs to, and that account's person page. */
  account_id: string | null;
  person_id: string | null;
}

/** Same window as the assets route: "generating" older than this is a run that died. */
const GENERATE_STALE_MS = 20 * 60 * 1000;

function statusInWords(s: Submission): { text: string; tone: string } {
  const amber = "text-[#F59E0B] bg-[#F59E0B]/10 border-[#F59E0B]/20";
  const blue = "text-[var(--ember)] bg-[var(--blue)]/10 border-[var(--ember)]/20";
  const green = "text-[#22C55E] bg-[#22C55E]/10 border-[#22C55E]/20";
  switch (s.status) {
    case "submitted": return { text: "Answers in. Brand assets not made yet", tone: amber };
    case "generating": {
      const age = s.updated_at ? Date.now() - Date.parse(s.updated_at) : 0;
      return age > GENERATE_STALE_MS
        ? { text: "Brand assets stopped halfway. Make them again from their page", tone: amber }
        : { text: "Making the brand assets now", tone: blue };
    }
    case "assets_generated": return { text: "Brand assets ready", tone: green };
    case "converted": return { text: "Client", tone: green };
    case "complete": return { text: "Done", tone: green };
    default: return { text: s.status.replace(/_/g, " "), tone: amber };
  }
}

function SubmissionRow({ sub, onChanged }: { sub: Submission; onChanged: () => Promise<void> }) {
  const [converting, setConverting] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const status = statusInWords(sub);
  const page = sub.person_id ? `/people/${sub.person_id}` : sub.account_id ? `/accounts/${sub.account_id}` : null;

  // Only for a submission with no account at all (older ones): this makes the client and their
  // page. It moves their brand folder in the vault, so it runs on the Mac.
  async function makeClient() {
    if (!confirm(`Make "${sub.client_name}" a client? This makes their client page and moves their brand folder into Business/Clients.`)) return;
    setConverting(true); setNote(null);
    try {
      const res = await fetch("/api/onboarding/convert", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ submission_id: sub.id }),
      });
      if (res.status === 202) { setNote("This runs on your Mac. Open the hub on the Mac and press it there."); return; }
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) { setNote(d.error ?? "Could not make them a client. Try again."); return; }
      await onChanged();
    } finally { setConverting(false); }
  }

  return (
    <div className="rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)] px-4 py-3">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs font-medium text-[var(--text)]">{sub.client_name}</p>
            {sub.business_name && <span className="text-[10px] text-[var(--faint)]">{sub.business_name}</span>}
            <span className={`rounded-full border px-2 py-0.5 text-[10px] ${status.tone}`}>{status.text}</span>
          </div>
          <p className="mt-0.5 text-[10px] text-[var(--faint)]">
            {sub.client_email ? `${sub.client_email} · ` : ""}sent {new Date(sub.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
          </p>
        </div>
        {page ? (
          <Link href={page}
            className="flex flex-shrink-0 items-center gap-1 rounded-md border border-[var(--line)] px-2.5 py-1 text-[11px] text-[var(--text)] hover:border-[var(--ember)] hover:text-[var(--ember)]">
            Open their page <ArrowRight size={11} />
          </Link>
        ) : (
          <button onClick={() => void makeClient()} disabled={converting}
            className="flex flex-shrink-0 items-center gap-1.5 rounded-md border border-[#22C55E]/20 bg-[#22C55E]/10 px-2.5 py-1 text-[11px] text-[#22C55E] hover:bg-[#22C55E]/20 disabled:opacity-50">
            {converting ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />}
            {converting ? "Working…" : "Make them a client"}
          </button>
        )}
      </div>
      {note && <p className="mt-2 text-[11px] text-[var(--ember-ink)]">{note}</p>}
    </div>
  );
}

export default function OnboardingPage() {
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [loading, setLoading] = useState(false);
  const [dbError, setDbError] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setDbError(false);
    try {
      setSubmissions(await fetchArray<Submission>("/api/onboarding"));
    } catch { setDbError(true); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    // Deferred a tick so the state writes happen in a callback, not in the effect body itself.
    const t = setTimeout(() => { void load(); }, 0);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <div className="fade-in space-y-4">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight text-[var(--text)]">
          <Users size={18} className="text-[var(--ember)]" /> Questionnaires
        </h1>
        <p className="mt-1 text-[11px] text-[var(--faint)]">
          {submissions.length} questionnaire{submissions.length !== 1 ? "s" : ""} sent back. Open their page to make the brand assets and everything after.
        </p>
      </div>

      {dbError && (
        <div className="rounded-[14px] border border-[#F59E0B]/20 bg-[#F59E0B]/5 p-4">
          <p className="text-xs font-medium text-[#F59E0B]">Could not load the questionnaires</p>
          <p className="mt-1 text-[11px] text-[var(--faint)]">The hub database did not answer. Reload the page.</p>
        </div>
      )}

      {loading ? (
        <div className="flex h-24 items-center justify-center"><Loader2 size={16} className="animate-spin text-[var(--faint)]" /></div>
      ) : submissions.length === 0 && !dbError ? (
        <div className="rounded-[14px] border border-dashed border-[var(--panel-2)] p-8 text-center">
          <p className="text-sm text-[var(--faint)]">No questionnaires back yet. Send the link from a person&apos;s page.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {submissions.map((s) => <SubmissionRow key={s.id} sub={s} onChanged={load} />)}
        </div>
      )}
    </div>
  );
}
