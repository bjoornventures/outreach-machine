"use client";

// The sales half of the pipeline: everyone between "booked a call" and "signed".
//
// This is a filtered view of `accounts` (kind = prospect), not a separate table — which is the whole
// reason it works: meetings, todos, KB entries and deliverables all key on account_id, so a prospect
// gets the full CRM the moment they exist. Clientco had a discovery call and a concept site and could
// not have their Fathom meeting attached to anything, because the account was never created.
//
// Every card carries its own status control. Before that there was no way out of a stage from this
// page at all — a prospect you'd decided against on the call stayed in "Call booked" forever, and the
// only honest exits the vocabulary offered were "won" and "lost".

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Search, RefreshCw, FileText, CalendarClock, Sparkles, Trash2, ChevronDown } from "lucide-react";
import { TierBadge, StatTile, statusLabel, timeAgo } from "@/components/tracking-ui";
import { Button, Card, Empty, SectionTitle } from "@/components/ui";
import AddProspectModal from "@/components/AddProspectModal";
import {
  CLOSED_PROSPECT_STATUSES, PROSPECT_STATUS_OPTIONS,
  type Account, type AccountStatus,
} from "@/lib/tracking-types";

// Mirrors what /api/prospects actually sends. The four fat jsonb bundles are NOT on the wire — they
// arrive as presence booleans — so the type has to omit them, or a future edit reaches for
// `p.call_prep`, finds `undefined` at runtime, and quietly renders "no prep written".
type ProspectRow = Omit<Account, "profile_snapshot" | "call_prep" | "interview_catalog" | "potential_breakdown"> & {
  has_profile: boolean;
  has_call_prep: boolean;
  has_interview_catalog: boolean;
  meeting_count: number;
  last_meeting: string | null;
  open_todos: number;
};

// The stages a live deal moves through, in order. Anything with an unexpected status still renders
// — under "Other" — rather than silently vanishing from the board.
const STAGES = [
  { key: "new",               label: "New",               hint: "no value given yet" },
  { key: "value_given",       label: "Value given",       hint: "banner / loom sent" },
  { key: "sales_call_booked", label: "Sales call booked", hint: "Call 2 — walk the concept, say the price" },
  { key: "call_booked",       label: "Discovery booked",  hint: "Call 1 — prep the interview" },
  { key: "discovery_done",    label: "Discovery done",    hint: "Call 1 held — follow up and book Call 2" },
  { key: "no_show",           label: "Needs re-booking",  hint: "moved or didn't show" },
  { key: "proposal",          label: "Proposal",          hint: "price said, waiting on them" },
  { key: "on_hold",           label: "On hold",           hint: "real, parked" },
] as const;

// Same colour language as StatusPill, applied to the select itself so the row still reads at a glance.
const STAGE_COLOR: Record<string, string> = {
  sales_call_booked: "border-[#34D399]/40 text-[#34D399]",
  call_booked:       "border-[#34D399]/30 text-[#34D399]",
  discovery_done:    "border-[var(--ember)]/40 text-[var(--ember)]",
  won:               "border-[#34D399]/30 text-[#34D399]",
  no_show:           "border-[#EF4444]/30 text-[#EF4444]",
  lost:              "border-[#EF4444]/30 text-[#EF4444]",
  not_a_fit:         "border-[#EF4444]/30 text-[#EF4444]",
  on_hold:           "border-[#232323] text-[var(--dim)]",
  partner:           "border-[#232323] text-[var(--dim)]",
};

const CLOSED = [
  { key: "won",       label: "Won",       hint: "convert to client" },
  { key: "lost",      label: "Lost",      hint: "" },
  { key: "not_a_fit", label: "Not a fit", hint: "you decided against it" },
  { key: "partner",   label: "Partners",  hint: "never a sale" },
] as const;



export default function ProspectsPage() {
  const router = useRouter();
  const [rows, setRows] = useState<ProspectRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [query, setQuery] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [showClosed, setShowClosed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const res = await fetch("/api/prospects");
      // Never fall through to the empty state on a failed load — "no prospects yet" invites adding
      // duplicates over a live pipeline.
      if (res.ok) setRows((await res.json()) as ProspectRow[]);
      else setLoadError(true);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // Optimistic: the card moves the moment you pick a status, the write follows. Same pattern the
  // Follow-ups board uses — a status change that waits on a round trip feels broken.
  const setStatus = useCallback(async (id: string, status: AccountStatus) => {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, status } : r)));
    const res = await fetch(`/api/accounts/${id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status }),
    });
    if (!res.ok) await load();  // the optimistic row lied — resync rather than leave it wrong
  }, [load]);

  const remove = useCallback(async (id: string, name: string) => {
    if (!window.confirm(`Delete ${name}? Their meetings are released back to the inbox, not deleted.`)) return;
    setRows((prev) => prev.filter((r) => r.id !== id));
    const res = await fetch(`/api/accounts/${id}`, { method: "DELETE" });
    if (!res.ok) await load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) =>
      [r.name, r.company, r.notes].some((v) => (v ?? "").toLowerCase().includes(q))
    );
  }, [rows, query]);

  const grouped = useMemo(() => {
    const known = new Set<string>([...STAGES.map((s) => s.key as string), ...CLOSED.map((s) => s.key as string)]);
    const map = new Map<string, ProspectRow[]>();
    for (const r of filtered) {
      const key = known.has(r.status) ? r.status : "other";
      map.set(key, [...(map.get(key) ?? []), r]);
    }
    return map;
  }, [filtered]);

  const closedSet = new Set<string>(CLOSED_PROSPECT_STATUSES);
  const open = rows.filter((r) => !closedSet.has(r.status));
  const salesCalls = rows.filter((r) => r.status === "sales_call_booked").length;
  const discoveryCalls = rows.filter((r) => r.status === "call_booked").length;
  // Both booked calls need a plan written; a sales call needs a different one (the concept walk and
  // the price), which is why the two stages are counted apart everywhere else.
  const needsPrep = rows.filter(
    (r) => (r.status === "call_booked" || r.status === "sales_call_booked") && !r.has_call_prep
  ).length;
  const closedCount = rows.length - open.length;

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div>
          <h1 className="page-title">Prospects</h1>
          <p className="text-[12px] text-[var(--dim)]">Everyone who could still become a client.</p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <div className="flex items-center gap-1.5 rounded border border-[var(--line)] bg-[#0D0D0D] px-2">
            <Search size={13} className="text-[var(--faint)]" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search"
              className="w-40 bg-transparent py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--faint)] focus:outline-none" />
          </div>
          <Button size="sm" variant="ghost" onClick={() => void load()} title="Reload"><RefreshCw size={13} /></Button>
          <Button size="sm" onClick={() => setShowAdd(true)}><Plus size={13} /> Add prospect</Button>
        </div>
      </div>

      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatTile label="Open" value={String(open.length)} hint="still worth working" />
        {/* The closes come first — a booked Call 2 is the nearest thing to money on this page. */}
        <StatTile label="Sales calls booked" value={String(salesCalls)} hint={salesCalls ? "the close" : "none in the diary"} />
        <StatTile label="Discovery booked" value={String(discoveryCalls)} />
        {/* A booked call with no prep written is the thing that turns into an hour of scrambling on
            the morning of. */}
        <StatTile label="Need prep" value={String(needsPrep)} hint={needsPrep ? "generate it from their Prep tab" : "all prepped"} />
      </div>

      {loadError ? (
        <Card className="p-6 text-center">
          <p className="text-sm text-[#EF4444]">Couldn’t load prospects.</p>
          <Button size="sm" className="mt-3" onClick={() => void load()}>Retry</Button>
        </Card>
      ) : loading ? (
        <p className="text-sm text-[var(--dim)]">Loading…</p>
      ) : rows.length === 0 ? (
        <Empty>No prospects yet. Book a call from Follow-ups, or add one by hand.</Empty>
      ) : (
        <div className="space-y-5">
          {[...STAGES, { key: "other", label: "Other", hint: "" }].map((stage) => {
            const list = grouped.get(stage.key) ?? [];
            if (!list.length) return null;
            return (
              <div key={stage.key}>
                <SectionTitle>
                  {stage.label} <span className="text-[var(--faint)]">· {list.length}</span>
                  {stage.hint && <span className="ml-2 text-[11px] font-normal text-[var(--faint)]">{stage.hint}</span>}
                </SectionTitle>
                <div className="mt-2 space-y-1.5">
                  {list.map((p) => (
                    <ProspectCard key={p.id} p={p}
                      onOpen={() => router.push(`/prospects/${p.id}`)}
                      onStatus={(s) => void setStatus(p.id, s)}
                      onRemove={() => void remove(p.id, p.name)} />
                  ))}
                </div>
              </div>
            );
          })}

          {/* Closed is collapsed by default — it's history, and it's the reason the old board looked
              busier than the pipeline actually was. */}
          {closedCount > 0 && (
            <div className="pt-2">
              <button onClick={() => setShowClosed((v) => !v)}
                className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-[var(--faint)] hover:text-[var(--dim)] cursor-pointer">
                <ChevronDown size={12} className={`transition-transform ${showClosed ? "" : "-rotate-90"}`} />
                Closed · {closedCount}
              </button>
              {showClosed && (
                <div className="mt-3 space-y-5">
                  {CLOSED.map((stage) => {
                    const list = grouped.get(stage.key) ?? [];
                    if (!list.length) return null;
                    return (
                      <div key={stage.key}>
                        <SectionTitle>
                          {stage.label} <span className="text-[var(--faint)]">· {list.length}</span>
                          {stage.hint && <span className="ml-2 text-[11px] font-normal text-[var(--faint)]">{stage.hint}</span>}
                        </SectionTitle>
                        <div className="mt-2 space-y-1.5">
                          {list.map((p) => (
                            <ProspectCard key={p.id} p={p}
                              onOpen={() => router.push(`/prospects/${p.id}`)}
                              onStatus={(s) => void setStatus(p.id, s)}
                              onRemove={() => void remove(p.id, p.name)} />
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {showAdd && (
        <AddProspectModal
          onClose={() => setShowAdd(false)}
          onCreated={(id) => { setShowAdd(false); router.push(`/prospects/${id}`); }}
        />
      )}
    </div>
  );
}

function ProspectCard({ p, onOpen, onStatus, onRemove }: {
  p: ProspectRow;
  onOpen: () => void;
  onStatus: (s: AccountStatus) => void;
  onRemove: () => void;
}) {
  return (
    <div className="flex w-full items-center gap-3 rounded-lg border border-[var(--line)] bg-[#0D0D0D] px-3 py-2.5 transition-colors hover:border-[var(--line)]">
      <button onClick={onOpen} className="min-w-0 flex-1 text-left cursor-pointer">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-medium text-[var(--text)]">{p.name}</span>
          {p.company && p.name !== p.company && <span className="truncate text-[11px] text-[var(--dim)]">· {p.company}</span>}
          {p.language && (
            <span className="rounded bg-[var(--panel-2)] px-1 py-px text-[9px] uppercase tracking-wide text-[var(--dim)]">{p.language}</span>
          )}
        </div>
        {/* WHEN THE CALL IS, before anything else. This line did not exist, so a sales call moving
            from the 21st to the 31st changed nothing visible on the board — the whole reason to open
            this page is to know what is coming and whether they have accepted. */}
        <div className="flex items-center gap-2 text-[11px]">
          {p.next_call_at && <NextCall at={p.next_call_at} kind={p.next_call_kind} confirmed={p.next_call_confirmed} />}
          <span className="truncate text-[var(--dim)]">{firstLine(p.notes)}</span>
        </div>
      </button>

      {/* The three things that tell you what state a prospect is in at a glance. */}
      <div className="flex flex-shrink-0 items-center gap-2 text-[10px] text-[var(--faint)]">
        <span title={p.has_profile ? "Profile scraped" : "No profile data — enrich them"}
          className={p.has_profile ? "text-[var(--ember)]" : "text-[var(--line)]"}><Sparkles size={13} /></span>
        <span title={p.has_call_prep ? "Call prep written" : "No call prep yet"}
          className={p.has_call_prep ? "text-[#22C55E]" : "text-[var(--line)]"}><FileText size={13} /></span>
        <span title={p.meeting_count ? `${p.meeting_count} meeting(s), last ${timeAgo(p.last_meeting)}` : "No meetings attached"}
          className={p.meeting_count ? "text-[#A78BFA]" : "text-[var(--line)]"}>
          <CalendarClock size={13} />
        </span>
      </div>

      <div className="w-14 flex-shrink-0"><TierBadge tier={p.potential_tier} score={p.potential_score} /></div>

      {/* Status is editable in place, as a VISIBLE select.
          It used to be a transparent <select> laid over the pill — which read as a static label, so
          there was no cue that clicking it would change anything, and "No-show" sits directly under
          "Discovery booked" in the list. Two prospects got swapped in eleven seconds that way. */}
      <div className="relative w-[9.5rem] flex-shrink-0">
        <select
          value={p.status}
          onChange={(e) => onStatus(e.target.value as AccountStatus)}
          title={`${p.name} — change stage`}
          className={[
            "w-full cursor-pointer appearance-none rounded-full border bg-transparent",
            "py-0.5 pl-2.5 pr-6 text-[11px] focus:outline-none",
            STAGE_COLOR[p.status] ?? "border-[var(--line)] text-[var(--muted)]",
          ].join(" ")}
        >
          {PROSPECT_STATUS_OPTIONS.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
        </select>
        <ChevronDown size={11} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[var(--faint)]" />
      </div>

      <div className="w-14 flex-shrink-0 text-right text-[10px] text-[var(--faint)]">{timeAgo(p.last_touch_at)}</div>

      <button onClick={onRemove} title="Delete this prospect"
        className="flex-shrink-0 text-[var(--faint)] transition-colors hover:text-[#EF4444] cursor-pointer">
        <Trash2 size={13} />
      </button>
    </div>
  );
}

/**
 * The next call, in Adam's own timezone words.
 *
 * "Not accepted" is amber and never hidden: an invite sitting on needsAction is the state that
 * precedes every no-show, and Erik produced three of them before anyone was reading it.
 */
function NextCall({ at, kind, confirmed }: {
  at: string; kind: "discovery" | "sales" | null; confirmed: boolean;
}) {
  // Read the clock once, in the initialiser — reading it during render is impure and makes two
  // renders of the same card disagree about whether the call has happened.
  const [now] = useState(() => Date.now());
  const d = new Date(at);
  const when = d.toLocaleString("sv-SE", {
    timeZone: "Europe/Stockholm", weekday: "short", day: "numeric", month: "short",
    hour: "2-digit", minute: "2-digit",
  });
  const past = d.getTime() < now;
  return (
    <span className="flex flex-shrink-0 items-center gap-1 whitespace-nowrap">
      <CalendarClock size={11} className={past ? "text-[#F59E0B]" : "text-[var(--ember)]"} />
      <span className={past ? "text-[#F59E0B]" : "text-[var(--text)]"}>
        {when}{kind ? ` · ${kind === "sales" ? "Call 2" : "Call 1"}` : ""}
      </span>
      {past
        ? <span className="text-[#F59E0B]">· happened, outcome not set</span>
        : confirmed
          ? <span className="text-[#22C55E]">· accepted</span>
          : <span className="text-[#F59E0B]">· not accepted</span>}
      <span className="text-[var(--line)]">·</span>
    </span>
  );
}

/** Notes are newest-line-first, so one line is the latest thing that happened, not the oldest. */
function firstLine(notes: string | null): string {
  return (notes ?? "").split("\n").map((l) => l.trim()).filter(Boolean)[0] ?? "";
}
