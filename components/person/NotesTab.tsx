"use client";

// Everything Adam knows about them in his own words: a running note, the conversation log (notes,
// pasted WhatsApp / LinkedIn / Instagram threads, reminders, meetings, emails, newest first) and
// the notes taken on calls. The log lives on the person's contacts row; an account that has none
// yet gets one with a single click.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Loader2, MessageSquarePlus, PhoneCall, Save } from "lucide-react";
import { Composer } from "@/components/people/Composer";
import { Timeline } from "@/components/people/Timeline";
import type { TimelineItem } from "@/lib/person-timeline";
import type { Account } from "@/lib/tracking-types";

export default function NotesTab({ account, patch }: { account: Account; patch: (b: Record<string, unknown>) => Promise<void> }) {
  // Seeded from the row; after a save the row catches up to the draft, so no sync effect is needed.
  const [draft, setDraft] = useState(account.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [contactId, setContactId] = useState<string | null>(account.contact_id ?? null);
  const [timeline, setTimeline] = useState<TimelineItem[] | null>(null);
  const [linking, setLinking] = useState(false);
  const dirty = draft !== (account.notes ?? "");
  const sessions = (account.call_notes ?? []).filter((s) => s.ended_at);

  const loadTimeline = useCallback(() => {
    if (!contactId) return;
    fetch(`/api/people/${contactId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { timeline?: TimelineItem[] } | null) => { if (d) setTimeline(d.timeline ?? []); })
      .catch(() => setTimeline([]));
  }, [contactId]);

  useEffect(() => {
    const t = setTimeout(loadTimeline, 0);
    return () => clearTimeout(t);
  }, [loadTimeline]);

  async function save() {
    setSaving(true);
    try { await patch({ notes: draft }); } finally { setSaving(false); }
  }

  async function startLog() {
    setLinking(true);
    try {
      const r = await fetch(`/api/accounts/${account.id}/contact`, { method: "POST" });
      if (r.ok) { const d = (await r.json()) as { contactId: string }; setContactId(d.contactId); }
    } finally { setLinking(false); }
  }

  return (
    <div className="mt-6 space-y-5">
      <div className="panel p-5">
        <div className="flex items-center justify-between gap-3">
          <div className="text-[12px] font-semibold uppercase tracking-[0.1em] text-[var(--ember-ink)]">Notes</div>
          <button type="button" className="btn primary small" onClick={() => void save()} disabled={!dirty || saving}><Save /> {saving ? "Saving…" : "Save"}</button>
        </div>
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={6}
          placeholder="The standing picture: who they are, what they need, what you agreed. Conversations go in the log below."
          className="mt-3 w-full rounded-[10px] border border-[var(--line-2)] bg-[var(--bg)] px-4 py-3 text-[14px] leading-relaxed text-[var(--text)] placeholder:text-[var(--faint)] outline-none focus:border-[var(--ember)]"
        />
      </div>

      {contactId ? (
        <>
          <Composer personId={contactId} onDone={loadTimeline} />
          <div className="panel">
            <div className="panel-head"><h2>Conversation log</h2><span className="panel-right">{timeline ? `${timeline.length} ${timeline.length === 1 ? "entry" : "entries"}` : "…"}</span></div>
            <div className="panel-pad">
              {timeline === null ? <p className="text-[13px] text-[var(--dim)]">Loading…</p> : <Timeline personId={contactId} items={timeline} onChange={loadTimeline} />}
            </div>
          </div>
        </>
      ) : (
        <div className="panel p-5">
          <div className="text-[12px] font-semibold uppercase tracking-[0.1em] text-[var(--ember-ink)]">Conversation log</div>
          <p className="mt-2 text-[13px] text-[var(--dim)]">Paste WhatsApp, LinkedIn or Instagram threads, add notes and reminders, and see every meeting and email with them in one timeline.</p>
          <button type="button" className="btn primary mt-4" onClick={() => void startLog()} disabled={linking}>
            {linking ? <Loader2 className="animate-spin" /> : <MessageSquarePlus />} Start the conversation log
          </button>
        </div>
      )}

      <div className="panel p-5">
        <div className="flex items-center justify-between gap-3">
          <div className="text-[12px] font-semibold uppercase tracking-[0.1em] text-[var(--ember-ink)]">Calls taken</div>
          {account.kind === "prospect" && (
            <Link className="btn small" href={`/prospects/${account.id}/call`}><PhoneCall /> Call mode</Link>
          )}
        </div>
        {sessions.length === 0 ? (
          <p className="mt-3 text-[13px] text-[var(--dim)]">No call notes yet. Call mode writes them here as you go.</p>
        ) : (
          <div className="mt-3 space-y-4">
            {[...sessions].reverse().map((s) => (
              <div key={s.id}>
                <div className="flex flex-wrap items-baseline gap-2 text-[13px]">
                  <span className="tabular-nums text-[var(--faint)]">{s.started_at.slice(0, 10)}</span>
                  <span className="font-semibold text-[var(--text)]">{s.title}</span>
                </div>
                <dl className="mt-1 space-y-1.5">
                  {Object.entries(s.notes).filter(([, v]) => v.trim()).map(([phase, v]) => (
                    <div key={phase} className="text-[13px]">
                      <dt className="text-[11px] uppercase tracking-[0.08em] text-[var(--faint)]">{phase}</dt>
                      <dd className="whitespace-pre-wrap text-[var(--muted)]">{v}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
