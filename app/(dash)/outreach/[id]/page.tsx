"use client";

// One contact: who they are, every channel we hold, and the whole sequence in one rail.
//
// Replaces four separate detail views (the /score lead card, /track's expanded row,
// /email/leads' prospect row and /brands' timeline), which showed overlapping subsets of the
// same person depending on which table the row happened to live in.

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { Loader2, AlertTriangle, ArrowLeft, Briefcase, Camera, Mail, Phone, Search, Star, Clock } from "lucide-react";
import {
  TouchTimeline, PrepChecklist, PromoteButton, LaneBadge, GradeBadge, prepRowsFrom,
} from "@/components/outreach-ui";
// One colour language — lib/ui-tokens.ts. This page used to use a completely different palette
// (tailwind's neutral/emerald/sky/violet ramps) from the rest of the section, so the same state
// was a different colour depending on which screen you were standing on.
import { TONE, SURFACE, statusStyle } from "@/lib/ui-tokens";
import type { Contact, Touch } from "@/lib/types";

export default function ContactDetailPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id;
  const [contact, setContact] = useState<Contact | null>(null);
  const [touches, setTouches] = useState<Touch[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** The prep step currently being ticked. Separate from `busy`, which holds an ACTION name. */
  const [tickBusy, setTickBusy] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!id) return;
    try {
      const r = await fetch(`/api/outreach/contacts/${id}`);
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? `HTTP ${r.status}`); return; }
      setContact(d.contact); setTouches(d.touches ?? []); setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not reach the server");
    }
  }, [id]);
  useEffect(() => { void reload(); }, [reload]);

  const act = useCallback(async (action: string) => {
    if (!id) return;
    setBusy(action);
    try {
      const r = await fetch(`/api/outreach/contacts/${id}`, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? `HTTP ${r.status}`); return; }
      await reload();
    } finally { setBusy(null); }
  }, [id, reload]);

  const completeTouch = useCallback(async (tid: string, body: { status: string; outcome?: string; note?: string }) => {
    const r = await fetch(`/api/outreach/touches/${tid}`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `HTTP ${r.status}`);
    void reload();
  }, [reload]);

  if (!contact) {
    return (
      <div className="flex items-center gap-2 text-sm text-neutral-400">
        {error ? <><AlertTriangle className="h-4 w-4 text-amber-400" />{error}</>
               : <><Loader2 className="h-4 w-4 animate-spin" /> Loading…</>}
      </div>
    );
  }

  // Every channel, with its resolution state visible. A `failed` lookup is shown as work to do
  // rather than hidden — that is the whole reason linkedin_status exists as a column.
  const channels: { icon: typeof Mail; label: string; value: string | null; status: string; href: string | null; resolve?: string }[] = [
    { icon: Mail, label: "Email", value: contact.email, status: contact.email_status,
      href: contact.email ? `mailto:${contact.email}` : null },
    { icon: Briefcase, label: "LinkedIn", value: contact.linkedin_url, status: contact.linkedin_status,
      href: contact.linkedin_url, resolve: "resolve_linkedin" },
    { icon: Camera, label: "Instagram", value: contact.instagram_handle, status: contact.instagram_status,
      href: contact.instagram_handle ? `https://instagram.com/${contact.instagram_handle}` : null,
      resolve: "resolve_instagram" },
    { icon: Phone, label: "Phone", value: contact.phone, status: contact.phone_status,
      href: contact.phone ? `tel:${contact.phone}` : null },
  ];

  // Real touch rows, so the numerator is the truth rather than an inference from what is due.
  const prepRows = prepRowsFrom(touches);
  const prepDone = prepRows.filter((r) => r.status === "done").length;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          {/* /outreach/people does not exist — this link used to 404. Leads is the everyone-view. */}
          <Link href="/outreach/leads?stage=all" className="inline-flex items-center gap-1 text-xs text-[var(--faint)] hover:text-[var(--muted)]">
            <ArrowLeft className="h-3 w-3" /> Everyone
          </Link>
          <h1 className="mt-1 flex items-center gap-2 text-xl font-semibold text-neutral-100">
            {contact.is_important && <Star className="h-4 w-4 fill-amber-400 text-amber-400" />}
            {contact.full_name ?? contact.email ?? "(unnamed)"}
          </h1>
          <p className="text-sm text-neutral-400">
            {[contact.title, contact.company].filter(Boolean).join(" · ") || "—"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* Lane first, and always shown — this is the one screen where the boring value still
              has to be legible. Violet means high value and means nothing else. */}
          <LaneBadge tier={contact.tier} always className="px-2 py-0.5 text-xs" />
          <GradeBadge grade={contact.score_tier} score={contact.score} />
          <span className={`rounded px-2 py-0.5 text-xs ${statusStyle(contact.status)}`}>{contact.status}</span>
          {/* Parked is grey, not amber. A hold is a waiting room; amber would claim it is your move. */}
          {contact.hold && (
            <span className="inline-flex items-center gap-1 rounded bg-[var(--panel-2)] px-2 py-0.5 text-xs text-[var(--dim)]">
              <Clock className="h-3 w-3" /> {contact.hold}{contact.hold_note ? ` · ${contact.hold_note}` : ""}
            </span>
          )}
          {contact.tier !== "high_value" && (
            <PromoteButton contactId={contact.id} size="md" label="Promote to high value"
              onDone={() => void reload()} onError={setError} />
          )}
          {contact.hold ? (
            <button disabled={!!busy} onClick={() => void act("resume")}
              className={`rounded-md px-2.5 py-1 text-xs disabled:opacity-50 cursor-pointer ${TONE.done.button}`}>
              Resume
            </button>
          ) : (
            <button disabled={!!busy} onClick={() => void act("pause")}
              className={`rounded-md px-2.5 py-1 text-xs disabled:opacity-50 cursor-pointer ${TONE.waiting.button}`}>
              Pause
            </button>
          )}
        </div>
      </header>

      {error && (
        <div className={`flex items-start gap-2 rounded-md border p-3 text-sm ${TONE.failed.card} ${TONE.failed.text}`}>
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><div>{error}</div>
        </div>
      )}

      <section className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {channels.map((c) => (
          <div key={c.label} className={`rounded-md ${SURFACE.inset} p-3`}>
            <div className="flex items-center gap-1.5 text-xs text-[var(--faint)]">
              <c.icon className="h-3.5 w-3.5" /> {c.label}
              {/* A failed lookup is work, not a hidden gap — red, and it says the word. */}
              <span className={`ml-auto ${c.status === "failed" ? TONE.failed.text : ""}`}>{c.status}</span>
            </div>
            {c.value ? (
              <a href={c.href ?? "#"} target="_blank" rel="noreferrer"
                className="mt-1 block truncate text-sm text-sky-300 hover:underline">{c.value}</a>
            ) : (
              <div className="mt-1 flex items-center gap-2">
                <span className="text-sm text-neutral-600">not found</span>
                {c.resolve && (
                  <button disabled={!!busy} onClick={() => void act(c.resolve!)}
                    className="inline-flex items-center gap-1 rounded border border-neutral-700 px-1.5 py-0.5 text-xs text-neutral-300 hover:bg-neutral-800 disabled:opacity-50">
                    {busy === c.resolve ? <Loader2 className="h-3 w-3 animate-spin" /> : <Search className="h-3 w-3" />} Find
                  </button>
                )}
              </div>
            )}
          </div>
        ))}
      </section>

      {/* THE PREP GATE, made visible.
          HIGH_VALUE_PLAN chains three `task` steps and hangs the personalised first email off the
          last of them, so isEligible() physically cannot release that email until the research is
          done. That was enforced in code and invisible on screen, which from the outside reads as
          "the system isn't sending to this person" — and is how a high-value prospect sits
          untouched for a week. */}
      {contact.tier === "high_value" && prepRows.length > 0 && (
        <section>
          <PrepChecklist
            rows={prepRows}
            done={prepDone}
            total={prepRows.length}
            busyId={tickBusy}
            onTick={(tid) => {
              setTickBusy(tid);
              void completeTouch(tid, { status: "done" })
                .catch((e: unknown) => setError(e instanceof Error ? e.message : "Couldn't tick that off"))
                .finally(() => setTickBusy(null));
            }}
          />
        </section>
      )}

      <section>
        <h2 className="mb-2 text-sm font-medium text-neutral-300">Sequence</h2>
        <TouchTimeline touches={touches} tier={contact.tier}
          onAct={(t) => void completeTouch(t.id, { status: "done" })} />
      </section>

      {contact.score !== null && (
        <section className={`rounded-md ${SURFACE.inset} p-3`}>
          <div className="flex items-baseline gap-2">
            <h2 className="text-sm font-medium text-neutral-300">Fit</h2>
            <span className="text-sm text-neutral-100">{contact.score}</span>
            <GradeBadge grade={contact.score_tier} />
          </div>
          {contact.score_reason && <p className="mt-1 text-xs text-neutral-400">{contact.score_reason}</p>}
        </section>
      )}
    </div>
  );
}
