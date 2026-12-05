"use client";

// High value — the lane as a place.
//
// WHY IT IS ITS OWN TAB, when Companies just stopped being one.
//
// Those two moves look contradictory and are not. A company is a GROUPING of leads: same rows,
// same cadence, different lens — so it belongs inside Leads. The high-value lane is a different
// KIND OF WORK on a different clock. Nothing here is sourced, scored or bulk-anything; each
// person is picked by hand, researched by hand, and gets something built for them before a word
// is sent. Its unit of work is "what am I making for this person", which is not a column the
// Leads table has or should have.
//
// It sits between Leads and Send because that is where it happens: after someone is picked out
// of the pool, before anything goes out.
//
// WHAT THIS PAGE IS FOR, in Adam's words: "the most important thing is just having them in a
// system so I know everyone is there and can follow." So it is a board of state, not a queue of
// tasks — every person in the lane is on it, always, including the ones that are blocked, and
// the first column is the blocked ones. A person who is here but not reachable is the most
// expensive kind of miss: hand-picked, then lost.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Loader2, AlertTriangle, Plus, RefreshCw, Search, Mail, Globe, Briefcase, Camera, Video,
  Link2, MessageSquare, Check, ChevronDown, ChevronRight, Star, ExternalLink, Phone, Play,
  Pencil, X, Plus as PlusIcon, Copy, LayoutTemplate,
} from "lucide-react";
import { TONE, SURFACE } from "@/lib/ui-tokens";
// CHANNEL_ICON is imported rather than redeclared: this lucide build ships no LinkedIn or
// Instagram glyph, so which stand-in means which channel is a convention the whole section
// already shares (Briefcase = LinkedIn, Camera = Instagram), and a second map would drift.
import { PrepChecklist, CHANNEL_ICON, type PrepRow } from "@/components/outreach-ui";
import PageBuilder from "@/components/PageBuilder";
import HighValueImport from "@/components/HighValueImport";
// ⚠ From the SHARED half, never from lib/high-value.ts. That module imports ./db (the
// service-role Supabase client); importing HV_STATES from it here would pull a server secret
// path into the browser bundle. Same rule, same reason, as lib/research-links-shared.ts.
import {
  HV_STATES, type ChannelPatch, type HVBoard, type HVCard, type HVState, type HVStep,
} from "@/lib/high-value-shared";

// The four states that mean "this is your move" get the amber vocabulary; the rest are quiet.
const STATE_TONE: Record<HVState, keyof typeof TONE> = {
  needs_email: "failed",
  prep: "lane",
  ready: "you",
  in_flight: "auto",
  answered: "done",
  parked: "waiting",
};

export default function HighValuePage() {
  const [board, setBoard] = useState<HVBoard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [filter, setFilter] = useState<HVState | null>(null);
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [open, setOpen] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 350);
    return () => clearTimeout(t);
  }, [q]);

  const load = useCallback(async () => {
    try {
      const p = new URLSearchParams();
      if (debouncedQ.trim()) p.set("q", debouncedQ.trim());
      const r = await fetch(`/api/outreach/high-value?${p}`);
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? `HTTP ${r.status}`); return; }
      setBoard(d as HVBoard);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not reach the server");
    } finally { setLoading(false); }
  }, [debouncedQ]);
  // No polling. Nothing on this page runs by itself — every change comes from a click in this
  // tab — so an interval here would be pure egress. (That bill has been paid once already.)
  useEffect(() => { void load(); }, [load]);

  const cards = useMemo(
    () => (board?.cards ?? []).filter((c) => !filter || c.state === filter),
    [board, filter]
  );

  const grouped = useMemo(() => {
    const g = new Map<HVState, HVCard[]>();
    for (const s of HV_STATES) g.set(s.key, []);
    for (const c of cards) g.get(c.state)?.push(c);
    return g;
  }, [cards]);

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--text)]">High value</h1>
          <p className="text-sm text-[var(--dim)]">
            The hand-picked ones. Research, build something for them, then reach out on every
            channel they are actually on.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => setImporting(true)}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-sm ${TONE.lane.button}`}>
            <Plus className="h-4 w-4" /> Add people
          </button>
          <button onClick={() => void load()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--line)] px-3 py-1.5 text-sm text-[var(--muted)] hover:bg-[#1A1A1A]">
            <RefreshCw className="h-4 w-4" /> Refresh
          </button>
        </div>
      </header>

      {/* ── the state strip ──────────────────────────────────────────────────
          Same contract as the Leads stage strip: every tile is a filter, and every count is a
          count of people on this board. The first tile is the blocked ones on purpose — a
          hand-picked person nobody can reach is the most expensive row in the system. */}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-6">
        {HV_STATES.map((s) => {
          const tone = TONE[STATE_TONE[s.key]];
          const active = filter === s.key;
          const n = board?.counts[s.key];
          return (
            <button key={s.key} onClick={() => setFilter(active ? null : s.key)} title={s.means}
              className={`rounded-[14px] border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                active ? `${tone.border} bg-[var(--panel-2)]` : "border-[var(--line)] bg-[var(--panel-2)] hover:border-[var(--line)]"}`}>
              <div className={`text-lg font-semibold tabular-nums ${n ? tone.text : "text-[#4a4a4a]"}`}>
                {n === undefined ? "—" : n}
              </div>
              <div className="mt-0.5 text-[11px] text-neutral-300">{s.label}</div>
              <div className="text-[10px] leading-tight text-neutral-500">{s.means}</div>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] text-[var(--faint)]">
          {board ? `${board.total} in the lane` : "—"}
          {filter && ` · showing ${cards.length} in ${HV_STATES.find((s) => s.key === filter)?.label}`}
        </span>
        {filter && (
          <button onClick={() => setFilter(null)} className="cursor-pointer text-[11px] text-[var(--dim)] hover:text-[var(--text)]">
            show all
          </button>
        )}
        <div className="ml-auto flex items-center gap-1.5 rounded-md border border-[var(--line)] px-2 py-1">
          <Search size={11} className="text-[var(--faint)]" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, company, email…"
            className="w-56 bg-transparent text-[11px] text-[var(--text)] placeholder-[var(--faint)] outline-none" />
        </div>
      </div>

      {note && (
        <div className="flex items-center justify-between gap-2 rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-xs text-[var(--muted)]">
          <span>{note}</span>
          <button onClick={() => setNote(null)} className="cursor-pointer text-[var(--faint)] hover:text-[var(--text)]">dismiss</button>
        </div>
      )}
      {error && (
        <div className={`flex items-start gap-2 whitespace-pre-wrap rounded-md border p-3 text-sm ${TONE.failed.card} ${TONE.failed.text}`}>
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><div>{error}</div>
        </div>
      )}

      {loading && !board ? (
        <div className="flex items-center gap-2 text-sm text-[var(--dim)]">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading the lane…
        </div>
      ) : !board?.total ? (
        <div className={`rounded-lg border p-8 text-center ${SURFACE.card}`}>
          <Star className={`mx-auto h-5 w-5 ${TONE.lane.text}`} />
          <p className="mt-2 text-sm text-[var(--text)]">Nobody in the high-value lane yet.</p>
          <p className="mx-auto mt-1 max-w-md text-xs text-[var(--dim)]">
            Paste the document you have been keeping them in — names and whatever links you have,
            one person per block. Everything gets parsed and shown before anything is written.
          </p>
          <button onClick={() => setImporting(true)}
            className={`mt-3 inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-sm ${TONE.lane.button}`}>
            <Plus className="h-4 w-4" /> Add people
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          {HV_STATES.map((s) => {
            const list = grouped.get(s.key) ?? [];
            if (!list.length) return null;
            const tone = TONE[STATE_TONE[s.key]];
            return (
              <section key={s.key} className="space-y-2">
                <div className="flex items-baseline gap-2">
                  <span className={`h-2 w-2 rounded-full ${tone.dot}`} />
                  <h2 className="text-sm font-medium text-[var(--text)]">{s.label}</h2>
                  <span className="text-[11px] tabular-nums text-[var(--faint)]">{list.length}</span>
                  <span className="text-[11px] text-[var(--faint)]">{s.means}</span>
                </div>
                {list.map((c) => (
                  <PersonCard key={c.id} c={c}
                    open={!!open[c.id]}
                    onToggle={() => setOpen((o) => ({ ...o, [c.id]: !o[c.id] }))}
                    onChanged={(msg) => { if (msg) setNote(msg); void load(); }}
                    onError={setError} />
                ))}
              </section>
            );
          })}
        </div>
      )}

      {importing && (
        <HighValueImport
          onClose={() => setImporting(false)}
          onDone={(summary) => { setNote(summary); void load(); }} />
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────

function PersonCard({ c, open, onToggle, onChanged, onError }: {
  c: HVCard;
  open: boolean;
  onToggle: () => void;
  onChanged: (msg?: string) => void;
  onError: (e: string) => void;
}) {
  const [plan, setPlan] = useState(c.plan ?? "");
  const [savingPlan, setSavingPlan] = useState(false);
  const [buildingPage, setBuildingPage] = useState(false);
  const [copiedPage, setCopiedPage] = useState(false);
  const [busyStep, setBusyStep] = useState<string | null>(null);
  const tone = TONE[STATE_TONE[c.state]];

  // Re-sync the box when the SERVER's copy changes (a reload after a save, or an edit made
  // elsewhere) and only then — typing must never be clobbered by a refresh landing mid-sentence.
  // Adjusting state during render rather than in an effect is the pattern React documents for
  // exactly this "derive from a prop that changed" case, and it re-renders before anything paints.
  const [serverPlan, setServerPlan] = useState(c.plan ?? "");
  if ((c.plan ?? "") !== serverPlan) {
    setServerPlan(c.plan ?? "");
    setPlan(c.plan ?? "");
  }

  const savePlan = useCallback(async () => {
    if ((c.plan ?? "") === plan) return;
    setSavingPlan(true);
    try {
      const r = await fetch("/api/outreach/high-value", {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: c.id, plan }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { onError(d.error ?? `HTTP ${r.status}`); return; }
      onChanged();
    } finally { setSavingPlan(false); }
  }, [c.id, c.plan, plan, onChanged, onError]);

  const patchChannel = useCallback(async (patch: ChannelPatch) => {
    const r = await fetch("/api/outreach/high-value", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: c.id, channels: patch }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { onError(d.error ?? `HTTP ${r.status}`); return; }
    // Filling in a missing email un-parks the row (lib/high-value.ts), which moves the card to
    // another column. Say so, or it looks like the card vanished.
    onChanged(patch.email && !c.channels.email ? "Email added — they're out of the parked column and into prep." : undefined);
  }, [c.id, c.channels.email, onChanged, onError]);

  const mergePaste = useCallback(async (text: string) => {
    const r = await fetch("/api/outreach/high-value", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: c.id, paste: text }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { onError(d.error ?? `HTTP ${r.status}`); return false; }
    const added = (d.added ?? []) as string[];
    onChanged(added.length ? `Added: ${added.join(", ")}.` : "Nothing new in that — everything in it is already on the card.");
    return true;
  }, [c.id, onChanged, onError]);

  const resume = useCallback(async (id: string) => {
    setBusyStep(id);
    try {
      const r = await fetch(`/api/outreach/contacts/${id}`, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "resume" }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { onError(d.error ?? `HTTP ${r.status}`); return; }
      onChanged(d.flattened ? `Un-parked — ${d.flattened} overdue step(s) pushed out rather than fired at once.` : "Un-parked.");
    } finally { setBusyStep(null); }
  }, [onChanged, onError]);

  // Working a step goes through THE mark-as-sent endpoint, not a local write. A step ticked here
  // must anchor the plan, date the next step and stop the sequence on a reply exactly as the
  // same step ticked from the queue does — that is lib/touch-actions.ts's whole job.
  const work = useCallback(async (id: string, outcome?: string) => {
    setBusyStep(id);
    try {
      const r = await fetch(`/api/outreach/touches/${id}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "done", outcome: outcome ?? null }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { onError(d.error ?? `HTTP ${r.status}`); return; }
      onChanged();
    } finally { setBusyStep(null); }
  }, [onChanged, onError]);

  // PrepChecklist takes PrepRow, which is exactly an HVStep minus the fields it does not use.
  // Built straight from the steps rather than through prepRowsFrom(): that helper re-derives
  // `blocked` from raw touch rows, and the server has already resolved it here — running it
  // again over a hand-made Touch shim would be a second opinion about the same dependency.
  const prepRows: PrepRow[] = c.steps
    .filter((s) => s.channel === "task")
    .map((s) => ({ id: s.id, label: s.label, hint: s.hint, status: s.status, blocked: s.blocked }));

  return (
    <div className={`rounded-lg border p-3.5 ${c.state === "needs_email" ? TONE.failed.card : SURFACE.card}`}>
      {/* ── identity + channels ─────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`/outreach/${c.id}`} className="text-sm font-medium text-[var(--text)] hover:text-[var(--ember)]">
              {c.name ?? "(no name)"}
            </Link>
            {c.company && <span className="text-xs text-[var(--dim)]">{c.company}</span>}
            {c.title && <span className="truncate text-[11px] text-[var(--faint)]">{c.title}</span>}
            <span className={`rounded px-1.5 py-0.5 text-[10px] ${tone.chip}`}>
              {HV_STATES.find((s) => s.key === c.state)?.label}
            </span>
          </div>

          {/* Channels. A missing one is an input, not a blank — filling it in is the work. */}
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px]">
            <ChannelField icon={Mail} label="email" value={c.channels.email}
              href={c.channels.email ? `mailto:${c.channels.email}` : null}
              required onSave={(v) => patchChannel({ email: v })} />
            <ChannelField icon={Globe} label="website" value={c.channels.website}
              href={c.channels.website} onSave={(v) => patchChannel({ website: v })} />
            <ChannelField icon={Briefcase} label="LinkedIn" value={c.channels.linkedin_url}
              href={c.channels.linkedin_url} compact onSave={(v) => patchChannel({ linkedin_url: v })} />
            <ChannelField icon={Camera} label="Instagram"
              value={c.channels.instagram_handle ? `@${c.channels.instagram_handle}` : null}
              href={c.channels.instagram_handle ? `https://instagram.com/${c.channels.instagram_handle}` : null}
              compact onSave={(v) => patchChannel({ instagram_handle: v })} />
            <ChannelField icon={Phone} label="phone" value={c.channels.phone} href={null} plain
              onSave={(v) => patchChannel({ phone: v || null })} />
            {Object.entries(c.channels.extra).map(([kind, url]) => (
              <span key={kind} className="group inline-flex items-center gap-1">
                <a href={url.split(" ")[0]} target="_blank" rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[#8a8a8a] hover:text-[var(--ember)]">
                  {kind === "youtube" ? <Video className="h-3 w-3" /> : <Link2 className="h-3 w-3" />}
                  {kind}
                </a>
                <button onClick={() => void patchChannel({ extra: { [kind]: null } })} title={`Remove the ${kind} link`}
                  className="cursor-pointer text-[var(--line)] opacity-0 transition-opacity hover:text-[#EF4444] group-hover:opacity-100">
                  <X className="h-2.5 w-2.5" />
                </button>
              </span>
            ))}
          </div>

          {/* The addresses that lost the ranking. One click promotes one; the current primary
              takes its place in this list rather than being dropped. */}
          {c.channels.alt_emails.length > 0 && (
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--faint)]">
              <span>also:</span>
              {c.channels.alt_emails.map((e) => (
                <span key={e} className="group inline-flex items-center rounded border border-[var(--line)]">
                  <button title="Make this the address we use"
                    onClick={() => void patchChannel({ email: e })}
                    className="cursor-pointer px-1.5 py-0.5 text-[var(--dim)] hover:text-[var(--ember)]">
                    {e}
                  </button>
                  <button title="Drop this address"
                    onClick={() => void patchChannel({ alt_emails: c.channels.alt_emails.filter((x) => x !== e) })}
                    className="cursor-pointer pr-1 text-[var(--line)] opacity-0 transition-opacity hover:text-[#EF4444] group-hover:opacity-100">
                    <X className="h-2.5 w-2.5" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="flex shrink-0 flex-col items-end gap-1.5">
          <span className={`rounded px-1.5 py-0.5 text-[10px] tabular-nums ${
            c.prep.done >= c.prep.total ? TONE.done.chip : TONE.lane.chip}`}>
            Prep {c.prep.done}/{c.prep.total}
          </span>
          {c.sent > 0 && (
            <span className="text-[10px] text-[var(--dim)]">{c.sent} sent</span>
          )}
          {c.hold && (
            <span className={`rounded px-1.5 py-0.5 text-[10px] ${TONE.waiting.chip}`} title={c.hold_note ?? undefined}>
              {c.hold}
            </span>
          )}
        </div>
      </div>

      {/* ── the next move ────────────────────────────────────────────────────
          One line, always present. The whole point of the board is that this question has an
          answer without opening anything. */}
      <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-[var(--panel-2)] pt-2.5">
        <NextMove c={c} busy={busyStep} onWork={work} onResume={resume} />
        <button onClick={onToggle} className="ml-auto inline-flex cursor-pointer items-center gap-1 text-[11px] text-[var(--dim)] hover:text-[var(--text)]">
          {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          {open ? "Hide the plan" : "Plan & steps"}
        </button>
      </div>

      {open && (
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          {/* ── what I'm building for them ─────────────────────────────────── */}
          <div className="space-y-2">
            <div className={`rounded-lg p-3 ${SURFACE.inset}`}>
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-medium text-[var(--text)]">What I&apos;m doing for them</span>
                {savingPlan && <Loader2 className="h-3 w-3 animate-spin text-[var(--faint)]" />}
                {c.plan_updated_at && !savingPlan && (
                  <span className="text-[10px] text-[var(--faint)]">
                    saved {new Date(c.plan_updated_at).toLocaleDateString()}
                  </span>
                )}
              </div>
              <textarea value={plan} onChange={(e) => setPlan(e.target.value)} onBlur={() => void savePlan()}
                rows={5} placeholder="The finding, the asset, and what the first message leads with. Different every time — that's the point of the lane."
                className={`mt-1.5 w-full rounded-md p-2 text-xs leading-relaxed text-[var(--text)] placeholder-[var(--line)] focus:border-[#A78BFA] focus:outline-none ${SURFACE.input}`} />
              <p className="mt-1 text-[10px] text-[var(--faint)]">
                Saved when you click away. This is the note the copy is written from — the
                high-value templates lead with the asset, so if it is empty they have nothing to open with.
              </p>
            </div>

            {/* ── the page ──────────────────────────────────────────────────
                Step 2 of this cadence is "Build the asset", and until now it pointed at nothing:
                the page had to be built from another screen, with no link back to the person it
                was for. It is built here, next to the plan it comes from, and once it exists the
                link is the only distribution this lane needs — Adam pastes it into email,
                LinkedIn, Instagram or WhatsApp himself. Nothing here writes the message: his
                outreach copy is his. */}
            <div className={`rounded-lg p-3 ${SURFACE.inset}`}>
              <div className="flex flex-wrap items-center gap-2">
                <LayoutTemplate className="h-3 w-3 text-[#A78BFA]" />
                <span className="text-[11px] font-medium text-[var(--text)]">Their page</span>
                {c.page && !c.page.has_loom && (
                  <span className={`rounded px-1.5 py-0.5 text-[10px] ${TONE.you.chip}`}>needs a Loom</span>
                )}
                <button onClick={() => setBuildingPage((v) => !v)}
                  className="ml-auto cursor-pointer text-[11px] text-[var(--dim)] hover:text-[var(--text)]">
                  {buildingPage ? "Close" : c.page ? "Edit" : "Build the page"}
                </button>
              </div>

              {c.page ? (
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <a href={c.page.url} target="_blank" rel="noreferrer"
                    className="truncate text-[11px] text-[var(--ember)] hover:underline">{c.page.url}</a>
                  <button
                    onClick={async () => {
                      await navigator.clipboard.writeText(c.page!.url);
                      setCopiedPage(true);
                      setTimeout(() => setCopiedPage(false), 1500);
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-[var(--faint)] hover:text-[var(--ember)]">
                    {copiedPage ? <><Check className="h-3 w-3" /> Copied</> : <><Copy className="h-3 w-3" /> Copy link</>}
                  </button>
                </div>
              ) : (
                <p className="mt-1 text-[10px] leading-relaxed text-[var(--faint)]">
                  The high-value template: the three problems, then what you built for them, then
                  the Loom breaking it down, then the booking. One link, sendable anywhere.
                </p>
              )}

              {buildingPage && (
                <PageBuilder
                  subject={{
                    id: c.id,
                    slug: c.page?.slug,
                    full_name: c.name ?? "",
                    company: c.company,
                    // The lane is Swedish-first; the row carries no language field, and every
                    // person imported into it so far is Swedish.
                    language: "sv",
                    page_url: c.page?.url ?? null,
                    // A NEW page from this board opens on the template this lane exists for.
                    // An existing page's own variant wins — PageBuilder reloads the row.
                    variant: c.page?.variant ?? "high_value",
                    blocked: !c.page,
                  }}
                  onDone={async () => { onChanged(); }}
                />
              )}
            </div>

            <PrepChecklist rows={prepRows} done={c.prep.done} total={c.prep.total}
              busyId={busyStep} onTick={(id) => void work(id)} />

            <PasteMore onMerge={mergePaste} />
          </div>

          {/* ── the cadence ────────────────────────────────────────────────── */}
          <div className={`rounded-lg p-3 ${SURFACE.inset}`}>
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-medium text-[var(--text)]">The outreach</span>
              <span className="text-[10px] text-[var(--faint)]">
                every channel they are on, in order — dates appear once the first step goes out
              </span>
            </div>
            <ol className="mt-2 space-y-1.5">
              {c.steps.filter((s) => s.channel !== "task").map((s) => (
                <StepRow key={s.id} s={s} busy={busyStep === s.id} onWork={work} />
              ))}
            </ol>
          </div>
        </div>
      )}
    </div>
  );
}

/** The single next action, resolved. Amber when it is Adam's move, grey when he is waiting. */
function NextMove({ c, busy, onWork, onResume }: {
  c: HVCard; busy: string | null; onWork: (id: string, outcome?: string) => void;
  onResume: (id: string) => void;
}) {
  if (c.state === "needs_email") {
    return (
      <span className={`inline-flex items-center gap-1.5 text-[11px] ${TONE.failed.text}`}>
        <AlertTriangle className="h-3 w-3" />
        Find their email — nothing can be sent and no asset can be delivered until there is one
      </span>
    );
  }
  if (c.state === "answered") {
    return (
      <span className={`inline-flex items-center gap-1.5 text-[11px] ${TONE.done.text}`}>
        <MessageSquare className="h-3 w-3" />
        {c.booked_at ? "Booked — they're an account now" : "They replied. Out of the cadence"}
      </span>
    );
  }
  if (c.hold) {
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <span className="text-[11px] text-[var(--faint)]">Parked{c.hold_note ? ` — ${c.hold_note}` : ""}.</span>
        {/* A board with a Parked column and no way out of it is a dead end — the only reason
            anything lands there is that it is waiting on Adam, and un-parking is his answer.
            Goes through the contact endpoint's `resume` action, which also pushes out anything
            that went overdue while parked instead of firing it all on the next tick. */}
        <button disabled={busy === c.id} onClick={() => onResume(c.id)}
          className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-[10px] disabled:opacity-40 ${TONE.done.button}`}>
          {busy === c.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
          Un-park
        </button>
      </span>
    );
  }
  if (!c.next) {
    return <span className="text-[11px] text-[var(--faint)]">Nothing left in the cadence.</span>;
  }

  const Icon = CHANNEL_ICON[c.next.channel] ?? Check;
  const due = c.next.due_at ? new Date(c.next.due_at) : null;
  // An undated step is the FIRST step of a cadence that has not started — that is Adam's move,
  // not a waiting room, so it reads as due.
  const tone = !due || c.next.overdue ? TONE.you : TONE.waiting;

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className={`inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] ${tone.chip}`}>
        <Icon className="h-3 w-3" />
        Next: {c.next.label}
        {due && <span className="opacity-70">· {due.toLocaleDateString()}</span>}
        {!due && <span className="opacity-70">· not dated yet</span>}
      </span>
      {/* Auto email steps are sent by the runner; ticking one by hand would be a lie about what
          happened. Only manual steps get a button here. */}
      {!c.next.auto && (
        <button disabled={busy === c.next.id} onClick={() => onWork(c.next!.id)}
          className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-[10px] disabled:opacity-40 ${TONE.done.button}`}>
          {busy === c.next.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
          Mark done
        </button>
      )}
      {c.next.auto && (
        <span className={`text-[10px] ${TONE.auto.text}`}>sent automatically</span>
      )}
    </span>
  );
}

/**
 * "I found more" — the same parser the import runs, pointed at one person.
 *
 * The alternative was eight more input boxes on every card, which is the shape that kept this
 * list in a document in the first place. Whatever gets found about someone arrives as a copied
 * blob — a LinkedIn URL, two addresses and a phone number off their site — so the box takes the
 * blob. It can only ADD: anything that would overwrite a value already on the card is kept as an
 * alternate instead, which is what makes it safe to paste the same thing twice.
 */
function PasteMore({ onMerge }: { onMerge: (text: string) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  if (!open) {
    return (
      <button onClick={() => setOpen(true)}
        className={`inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-dashed border-[var(--line)] px-3 py-2 text-[11px] text-[var(--dim)] hover:border-[var(--line)] hover:text-[var(--muted)]`}>
        <PlusIcon className="h-3 w-3" /> Found something — paste links, addresses, a number
      </button>
    );
  }

  return (
    <div className={`rounded-lg p-3 ${SURFACE.inset}`}>
      <div className="flex items-center gap-2">
        <span className="text-[11px] font-medium text-[var(--text)]">Paste anything you found</span>
        <button onClick={() => { setOpen(false); setText(""); }}
          className="ml-auto cursor-pointer text-[var(--faint)] hover:text-[var(--text)]"><X className="h-3 w-3" /></button>
      </div>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} spellCheck={false}
        placeholder={"https://youtube.com/@them\nanother@address.se\n070-123 45 67"}
        className={`mt-1.5 w-full rounded-md p-2 font-mono text-[11px] text-[var(--text)] placeholder-[var(--faint)] focus:border-[var(--ember)] focus:outline-none ${SURFACE.input}`} />
      <div className="mt-1.5 flex items-center gap-2">
        <button disabled={!text.trim() || busy}
          onClick={async () => {
            setBusy(true);
            try { if (await onMerge(text)) { setText(""); setOpen(false); } } finally { setBusy(false); }
          }}
          className={`inline-flex cursor-pointer items-center gap-1.5 rounded px-2.5 py-1 text-[11px] disabled:opacity-40 ${TONE.auto.button}`}>
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />} Add to this person
        </button>
        <span className="text-[10px] text-[var(--faint)]">only adds — nothing already on the card is overwritten</span>
      </div>
    </div>
  );
}

function StepRow({ s, busy, onWork }: {
  s: HVStep; busy: boolean; onWork: (id: string, outcome?: string) => void;
}) {
  const Icon = CHANNEL_ICON[s.channel] ?? Check;
  const done = s.status === "done";
  const skipped = s.status === "skipped";
  const due = s.due_at ? new Date(s.due_at) : null;
  const workable = !done && !skipped && !s.blocked && !s.auto;

  return (
    <li className="flex items-start gap-2">
      <Icon className={`mt-0.5 h-3 w-3 shrink-0 ${done ? TONE.done.text : s.blocked ? "text-[var(--line)]" : "text-[var(--faint)]"}`} />
      <div className="min-w-0 flex-1">
        <div className={`text-[11px] ${done ? "text-[#7bbf9a] line-through" : skipped ? "text-[var(--faint)] line-through" : s.blocked ? "text-[var(--faint)]" : "text-[var(--text)]"}`}>
          {s.label}
          {s.auto && <span className={`ml-1.5 text-[10px] ${TONE.auto.text}`}>auto</span>}
        </div>
        {s.blocked
          ? <div className="text-[10px] italic text-[var(--faint)]">{s.blocked}</div>
          : s.hint && !done && <div className="text-[10px] leading-snug text-[var(--dim)]">{s.hint}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {due && !done && (
          <span className={`text-[10px] tabular-nums ${s.overdue ? TONE.you.text : "text-[var(--faint)]"}`}>
            {due.toLocaleDateString()}
          </span>
        )}
        {done && s.outcome && <span className={`text-[10px] ${TONE.done.text}`}>{s.outcome}</span>}
        {workable && (
          <button disabled={busy} onClick={() => onWork(s.id)}
            className={`cursor-pointer rounded px-1.5 py-0.5 text-[10px] disabled:opacity-40 ${TONE.waiting.button}`}>
            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : "done"}
          </button>
        )}
      </div>
    </li>
  );
}

/**
 * A channel: a link when it is there, an inline input when it is not — and editable either way.
 *
 * `required` is the email. It is drawn in the amber "your move" vocabulary rather than as a
 * blank, because on this board a missing address is not a missing field — it is the thing
 * standing between a person Adam picked out by hand and any of the work being worth doing.
 *
 * A filled value stays a LINK, because opening it is what it is mostly for; the pencil next to
 * it is the way in to changing it. Making the value itself the edit target would cost a click on
 * every visit to save one on the rare correction.
 */
function ChannelField({ icon: Icon, label, value, href, onSave, required, compact, plain }: {
  icon: typeof Mail;
  label: string;
  value: string | null;
  href: string | null;
  onSave: (v: string) => void;
  required?: boolean;
  compact?: boolean;
  /** Not a link — a phone number, say. Rendered as text with the same edit affordance. */
  plain?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");

  const start = () => { setDraft(value ?? ""); setEditing(true); };

  if (editing) {
    return (
      <span className="inline-flex items-center gap-1">
        <Icon className="h-3 w-3 text-[var(--faint)]" />
        <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") { onSave(draft.trim()); setEditing(false); }
            if (e.key === "Escape") setEditing(false);
          }}
          onBlur={() => { if (draft.trim() !== (value ?? "")) onSave(draft.trim()); setEditing(false); }}
          placeholder={label}
          className={`w-52 rounded px-1.5 py-0.5 text-[11px] text-[var(--text)] outline-none focus:border-[var(--ember)] ${SURFACE.input}`} />
        {/* Empty saves as a clear — that is how a wrong value gets removed rather than corrected. */}
        <span className="text-[10px] text-[var(--faint)]">enter to save · empty clears</span>
      </span>
    );
  }

  if (value) {
    return (
      <span className="group inline-flex items-center gap-1">
        {plain || !href ? (
          <span className="inline-flex items-center gap-1 text-[#9a9a9a]" title={value}>
            <Icon className="h-3 w-3" /><span className="max-w-[16rem] truncate">{value}</span>
          </span>
        ) : (
          <a href={href} target="_blank" rel="noreferrer"
            className="inline-flex items-center gap-1 text-[#9a9a9a] hover:text-[var(--ember)]" title={value}>
            <Icon className="h-3 w-3" />
            <span className="max-w-[16rem] truncate">{compact ? label : value}</span>
            <ExternalLink className="h-2.5 w-2.5 opacity-50" />
          </a>
        )}
        <button onClick={start} title={`Change ${label}`}
          className="cursor-pointer text-[var(--line)] opacity-0 transition-opacity hover:text-[var(--dim)] group-hover:opacity-100">
          <Pencil className="h-2.5 w-2.5" />
        </button>
      </span>
    );
  }

  return (
    <button onClick={start}
      className={`inline-flex cursor-pointer items-center gap-1 rounded px-1 ${
        required ? TONE.you.text : "text-[#4a4a4a] hover:text-[var(--dim)]"}`}>
      <Icon className="h-3 w-3" />
      {required ? `add ${label} — required` : `add ${label}`}
    </button>
  );
}
