"use client";

// Companies — the same pipeline, grouped by employer instead of by person.
//
// It is NOT its own tab. Companies are still leads, so this renders inside /outreach/leads behind
// the Persons/Companies switch at the top of that page; the switch owns the heading, this file
// owns everything below it.
//
// WHY THIS PAGE EXISTS. Every table in this database is per-person: `contacts`, `touches`,
// `outreach_messages`. That is the right shape for sending, and the wrong shape for the decision
// Adam actually makes, which is about a COMPANY — "we've finished LinkedIn here, so email the
// other three people at this firm", or "this is a one-man consultancy, stop spending connects on
// it". Neither question is answerable from a list of 3,000 individual rows.
//
// There is no company entity to read, so a company here is a grouping computed at read time by
// /api/outreach/companies (see that file for why it pages the way it does). This view is
// therefore read-only and deliberately quiet: no polling, no bulk buttons, and — as everywhere
// else in this dashboard — no LinkedIn or Instagram send button. Four account restrictions on
// record; the messaging stays in LinkedIn's own UI.

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
// Briefcase is LinkedIn here, as it is everywhere else in this section (components/outreach-ui.tsx)
// — this version of lucide ships no LinkedIn glyph.
import {
  Loader2, AlertTriangle, Search, Building2, Users, Briefcase, Mail, MessageSquare,
  Video, CalendarCheck, Globe, Clock, HelpCircle,
} from "lucide-react";
// One colour language — lib/ui-tokens.ts. Every tone below is printed with its word next to it;
// a colour on its own is something you have to remember.
import { TONE, SURFACE, TEXT, statusStyle } from "@/lib/ui-tokens";
import { LaneBadge, GradeBadge } from "@/components/outreach-ui";
import type { CompanyCard, CompaniesPage as CompaniesResponse } from "@/app/api/outreach/companies/route";

const PAGE = 25;

export default function CompaniesView() {
  const [companies, setCompanies] = useState<CompanyCard[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [rowsRead, setRowsRead] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  /** Which company's people are expanded. A card is a summary until you ask for the roster. */
  const [open, setOpen] = useState<Record<string, boolean>>({});

  // Guards against an out-of-order response overwriting a newer one — typing in the search box
  // fires a request per keystroke-batch and they do not come back in order.
  const reqRef = useRef(0);

  const load = useCallback(async (opts: { q: string; cursor?: string | null }) => {
    const id = ++reqRef.current;
    setLoading(true);
    setError(null);
    try {
      const p = new URLSearchParams({ limit: String(PAGE) });
      if (opts.q.trim()) p.set("q", opts.q.trim());
      if (opts.cursor) p.set("cursor", opts.cursor);
      const r = await fetch(`/api/outreach/companies?${p}`);
      const d = (await r.json().catch(() => ({}))) as Partial<CompaniesResponse> & { error?: string };
      if (id !== reqRef.current) return;                       // a newer search already won
      if (!r.ok) { setError(d.error ?? `HTTP ${r.status}`); return; }
      setCompanies((prev) => (opts.cursor ? [...prev, ...(d.companies ?? [])] : (d.companies ?? [])));
      setCursor(d.cursor ?? null);
      setRowsRead((prev) => (opts.cursor ? prev + (d.rows_read ?? 0) : (d.rows_read ?? 0)));
    } catch (e) {
      if (id === reqRef.current) setError(e instanceof Error ? e.message : "could not reach the server");
    } finally {
      if (id === reqRef.current) setLoading(false);
    }
  }, []);

  // Debounced search, and NO interval anywhere on this page. Nothing here runs by itself, so
  // there is nothing to poll for — a fixed interval on an idle view is how this project blew
  // through its Supabase egress allowance once already.
  useEffect(() => {
    const t = setTimeout(() => void load({ q }), q ? 350 : 0);
    return () => clearTimeout(t);
  }, [q, load]);

  return (
    <div className="space-y-5">
      {/* The search box is this view's only control. It sits where the Persons view's filter bar
          sits, so switching between the two does not move the controls around the screen. */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] text-[var(--faint)]">
          The pipeline grouped by employer — who has been reached at each firm, on which channel,
          and whose turn it is next.
        </span>
        <label className="relative ml-auto">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--faint)]" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Company or domain…"
            className={`w-56 rounded-md py-1.5 pl-8 pr-3 text-xs text-[var(--text)] focus:border-[var(--ember)] focus:outline-none ${SURFACE.input}`} />
        </label>
      </div>

      {error && (
        <div className={`flex items-start gap-2 rounded-md border p-3 text-sm ${TONE.failed.card} ${TONE.failed.text}`}>
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><div>{error}</div>
        </div>
      )}

      {/* Qualification is the point of this page and it is empty today, so say that out loud
          rather than shipping a screen of blank fields that reads as a bug. */}
      {!loading && companies.length > 0 && companies.every((c) => !c.qualification) && (
        <div className={`flex items-start gap-2 rounded-md border p-3 text-xs ${SURFACE.inset} ${TEXT.muted}`}>
          <HelpCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--faint)]" />
          <div>
            <span className="text-[var(--muted)]">No company here has been qualified yet.</span>{" "}
            Qualification (does this firm sell something, is there a team, is there budget) comes
            from the free homepage read in <code className="text-[var(--dim)]">lib/qualify.ts</code>, which
            has not been run over the pool. Until it has, every card below shows reach and next
            step only.
          </div>
        </div>
      )}

      <div className="space-y-2.5">
        {companies.map((c) => (
          <Card key={c.key} c={c} open={!!open[c.key]} onToggle={() => setOpen((o) => ({ ...o, [c.key]: !o[c.key] }))} />
        ))}
      </div>

      {loading && (
        <div className="flex items-center gap-2 text-sm text-[var(--dim)]">
          <Loader2 className={`h-4 w-4 animate-spin ${TONE.auto.text}`} /> Loading…
        </div>
      )}

      {!loading && !companies.length && (
        <div className={`rounded-md border p-6 text-center text-sm ${SURFACE.card} ${TEXT.muted}`}>
          {q ? `No company matches “${q}”.` : "No companies — nothing in contacts carries an employer yet."}
        </div>
      )}

      {cursor && !loading && (
        <div className="flex items-center gap-3">
          <button onClick={() => void load({ q, cursor })}
            className="cursor-pointer rounded-md border border-[var(--line)] px-3 py-1.5 text-xs text-[var(--muted)] hover:bg-[#1A1A1A]">
            Load {PAGE} more
          </button>
          {/* The read cost, in the open. This view is paged rather than "load everything and
              group in the browser" because the whole-table version is what took the database
              offline; showing the number keeps that honest. */}
          <span className="text-[11px] text-[var(--faint)]">
            {companies.length} companies shown · {rowsRead.toLocaleString()} contact rows read
          </span>
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────

/** A verdict in the colour vocabulary. `qualified` is done; a rejection is a parked company, not
 *  a failure — nothing broke, the answer was just no. */
function verdictTone(v: string) {
  if (v === "qualified") return TONE.done;
  if (v === "unknown") return TONE.neutral;
  return TONE.waiting;
}

const VERDICT_WORD: Record<string, string> = {
  qualified: "Qualified",
  too_small: "Too small",
  no_offering: "Sells nothing",
  wrong_fit: "Competitor",
  unknown: "Can't tell",
};

function Card({ c, open, onToggle }: { c: CompanyCard; open: boolean; onToggle: () => void }) {
  const q = c.qualification;
  const vt = q ? verdictTone(q.verdict) : null;
  const now = Date.now();
  // Due now is YOUR problem (amber); scheduled for later is a waiting room (grey). Same rule the
  // Do-now queue uses, so a company card and the queue never disagree about whose turn it is.
  const nextTone = c.next ? (Date.parse(c.next.due_at) <= now ? TONE.you : TONE.waiting) : null;

  return (
    <div className={`rounded-lg p-3.5 ${SURFACE.card}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Building2 className="h-4 w-4 shrink-0 text-[var(--faint)]" />
            <span className="truncate text-sm font-medium text-[var(--text)]">{c.name}</span>
            {c.domain && (
              <a href={`https://${c.domain}`} target="_blank" rel="noreferrer"
                className="inline-flex items-center gap-1 text-[11px] text-[var(--dim)] hover:text-[var(--ember)]">
                <Globe className="h-3 w-3" />{c.domain}
              </a>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--faint)]">
            <span className="inline-flex items-center gap-1">
              <Users className="h-3 w-3" />{c.people} {c.people === 1 ? "person" : "people"}
            </span>
            {(c.location || c.country) && <span>{c.location ?? c.country}</span>}
            {c.org_number && <span>Org {c.org_number}</span>}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {q && vt ? (
            <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${vt.chip}`}
              title={q.reason || undefined}>
              <vt.icon className="h-3 w-3" />
              {VERDICT_WORD[q.verdict] ?? q.verdict}
              {c.score != null && <span className="opacity-70">· {c.score}/10</span>}
            </span>
          ) : (
            <span className="rounded bg-[var(--panel-2)] px-1.5 py-0.5 text-[10px] text-[#5a5a5a]">Not qualified yet</span>
          )}
          {c.registry && (c.registry.revenue_ksek != null || c.registry.employees != null) && (
            <span className="rounded bg-[var(--panel-2)] px-1.5 py-0.5 text-[10px] text-[var(--dim)]"
              title="Filed accounts from the Swedish company registry">
              {c.registry.revenue_ksek != null && `${(c.registry.revenue_ksek / 1000).toFixed(1)} MSEK`}
              {c.registry.revenue_ksek != null && c.registry.employees != null && " · "}
              {c.registry.employees != null && `${c.registry.employees} staff`}
            </span>
          )}
        </div>
      </div>

      {q?.reason && <p className="mt-2 text-[11px] leading-relaxed text-[var(--dim)]">{q.reason}</p>}

      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px]">
        <Reach icon={Briefcase} n={c.reached.linkedin} of={c.people} word="on LinkedIn" />
        <Reach icon={Mail} n={c.reached.email} of={c.people} word="with an email" />
        {c.reached.replied > 0 && (
          <span className={`inline-flex items-center gap-1 ${TONE.done.text}`}>
            <MessageSquare className="h-3 w-3" />{c.reached.replied} replied
          </span>
        )}
        {c.reached.loom > 0 && (
          <span className={`inline-flex items-center gap-1 ${TONE.done.text}`}>
            <Video className="h-3 w-3" />{c.reached.loom} sent a Loom
          </span>
        )}
        {c.reached.booked > 0 && (
          <span className={`inline-flex items-center gap-1 ${TONE.done.text}`}>
            <CalendarCheck className="h-3 w-3" />{c.reached.booked} booked
          </span>
        )}
      </div>

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--panel-2)] pt-2.5">
        {c.next && nextTone ? (
          <span className={`inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] ${nextTone.chip}`}>
            <Clock className="h-3 w-3" />
            Next: {c.next.label} · {c.next.channel} · {new Date(c.next.due_at).toLocaleDateString()} · {c.next.who}
            <span className="opacity-70">({nextTone.label})</span>
          </span>
        ) : (
          <span className="text-[11px] text-[var(--faint)]">Nothing scheduled here.</span>
        )}
        <button onClick={onToggle} className="cursor-pointer text-[11px] text-[var(--dim)] hover:text-[var(--text)]">
          {open ? "Hide people" : `Show ${Math.min(c.people, c.persons.length)} ${c.persons.length === 1 ? "person" : "people"}`}
        </button>
      </div>

      {open && (
        <div className="mt-2 space-y-1.5">
          {c.persons.map((p) => (
            <div key={p.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md px-2.5 py-2 text-[11px] ${SURFACE.inset}`}>
              <Link href={`/outreach/${p.id}`} className="font-medium text-[var(--muted)] hover:text-[var(--ember)]">{p.name}</Link>
              {p.title && <span className="truncate text-[var(--faint)]">{p.title}</span>}
              <span className={`rounded px-1.5 py-0.5 text-[10px] ${statusStyle(p.status)}`}>{p.status}</span>
              <GradeBadge grade={p.score_tier} />
              <LaneBadge tier={p.tier as "standard" | "high_value"} />
              <span className="ml-auto flex items-center gap-2.5 text-[10px] text-[var(--faint)]">
                {/* Channel PRESENCE. There is no send button here and there never will be —
                    LinkedIn messaging is done by hand, in LinkedIn. */}
                <span className={p.has_linkedin ? TONE.done.text : "text-[var(--line)]"}>
                  <Briefcase className="mr-1 inline h-3 w-3" />{p.has_linkedin ? "LinkedIn" : "no LinkedIn"}
                </span>
                <span className={p.has_email ? TONE.done.text : "text-[var(--line)]"}>
                  <Mail className="mr-1 inline h-3 w-3" />{p.has_email ? "email" : "no email"}
                </span>
              </span>
              {p.next && (
                <span className="w-full text-[10px] text-[var(--faint)]">
                  next: {p.next.label} ({p.next.channel}) {new Date(p.next.due_at).toLocaleDateString()}
                </span>
              )}
            </div>
          ))}
          {c.truncated && (
            <div className="px-2.5 text-[10px] text-[var(--faint)]">
              Showing {c.persons.length} of {c.people} — the rest are on the contact list.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Reach({ icon: Icon, n, of, word }: { icon: typeof Briefcase; n: number; of: number; word: string }) {
  const on = n > 0;
  return (
    <span className={`inline-flex items-center gap-1 ${on ? "text-[var(--dim)]" : "text-[#4a4a4a]"}`}>
      <Icon className="h-3 w-3" />{n}/{of} {word}
    </span>
  );
}
