"use client";

// Leads — everything that happens BEFORE anything is sent.
//
// WHY THIS PAGE EXISTS
//
// The queue answers "what do I do in the next hour". It does not answer "what is going on", and
// with 1,453 live people in the system a screen of 22 cards reads as a broken pipeline rather than
// a throttled one. This page is the other half: the stage strip says where everyone is sitting,
// and every number on it is a button that filters the table underneath to exactly those people.
//
// THE THREE RULES IT IS BUILT AROUND
//
//   1. NOTHING BLOCKS. Scoring and copywriting are `claude -p` spawns behind a two-slot gate —
//      fifty contacts is minutes. Both buttons POST and return instantly with a run id; progress
//      comes from polling /api/outreach/runs. Closing the tab costs nothing.
//
//   2. NOTHING LOADS THE WHOLE TABLE. Filtering, sorting and paging all happen server-side in
//      /api/outreach/leads. The old views fetched every contact plus every touch to draw a list,
//      which is what made them take the better part of a minute on a project that has already
//      blown its egress allowance once.
//
//   3. THE LANE AND THE FIT GRADE ARE DIFFERENT AXES. `tier` is standard|high_value (which plan
//      they are on). `score_tier` is A/B/C (how good a fit they are). They filter independently
//      and are never rendered as the same chip.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Loader2, AlertTriangle, ArrowLeft, RefreshCw, Search, Star, Ban, Undo2, Briefcase, Radar,
  User, Building2,
} from "lucide-react";
// Companies are still leads, so the company view lives on this page behind the switch below
// rather than in a nav tab of its own.
import CompaniesView from "@/components/CompaniesView";
import { ContactTable, FilterChip, RowAct, PromoteButton, LaneBadge } from "@/components/outreach-ui";
// One colour language — see lib/ui-tokens.ts. Violet is the high-value LANE and nothing else.
import { TONE } from "@/lib/ui-tokens";
import { RunButton, SECTORS, GEOS, META_COUNTRIES, type RunRow } from "@/components/email-shared";
import type { Contact, ContactTier } from "@/lib/types";

// ─────────────────────────────────────────────────────────────────────────────
// shapes
// ─────────────────────────────────────────────────────────────────────────────

type View = "persons" | "companies";

type Stage = "all" | "unscored" | "needs_copy" | "low_fit" | "no_channel" | "ready";

/** Mirrors LEAD_STAGES in lib/lead-stages.ts. The `action` is what moves people OUT of the stage —
 *  a count with no action attached is trivia, which is the whole complaint the funnel model fixed. */
const STAGES: { key: Stage; label: string; action: string }[] = [
  { key: "all", label: "Live leads", action: "Everyone still in play" },
  { key: "unscored", label: "Not scored", action: "Score them" },
  { key: "needs_copy", label: "Scored, no copy", action: "Write copy" },
  { key: "low_fit", label: "Weak fit (C)", action: "Review or disqualify" },
  { key: "no_channel", label: "No channel", action: "Find one or drop" },
  { key: "ready", label: "Scored + written", action: "Ready to send" },
];

interface LeadsResponse {
  contacts: Contact[];
  total: number;
  offset: number;
  limit: number;
  counts: Record<Stage, number>;
}

type SourceMode = "gmaps" | "linkedin" | "meta_ads" | "brands" | "registry" | "domains" | "apollo";

const SOURCE_MODES: { key: SourceMode; label: string; note: string }[] = [
  { key: "gmaps", label: "Google Maps", note: "Local businesses + emails. Rotates through the city grid." },
  { key: "linkedin", label: "LinkedIn", note: "Your ICP on LinkedIn, then their emails." },
  { key: "meta_ads", label: "Meta Ads", note: "Businesses actively running ads — budget is the signal." },
  { key: "brands", label: "Brands", note: "DTC / product brands, ads + maps, enriched and affordability-gated." },
  { key: "registry", label: "Registry", note: "Company registry sweep. No Apify scrape of people." },
  { key: "domains", label: "Domains", note: "A hand-typed list of company domains." },
  { key: "apollo", label: "Apollo URL", note: "Legacy — paste an Apollo people-search URL." },
];

const PAGE_SIZE = 50;

// ─────────────────────────────────────────────────────────────────────────────
// runs
// ─────────────────────────────────────────────────────────────────────────────

type RunKind = "outreach_score" | "outreach_generate" | "outreach_source";

/**
 * Poll the Leads run rows.
 *
 * This is useRuns() from components/email-shared.tsx with one thing changed: the endpoints. That
 * hook is hard-wired to /api/email/run and to its three-mode POST body, and these runs are four
 * separate routes with different payloads. The RENDERING is still the shared one — RunButton below
 * is imported, not reimplemented — so a run here looks and behaves exactly like a run there.
 */
function useLeadRuns(onFinish: () => void) {
  const [runs, setRuns] = useState<Partial<Record<RunKind, RunRow & { error?: string | null; output?: string | null }>>>({});
  const [busy, setBusy] = useState<RunKind | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const finishRef = useRef(onFinish);
  finishRef.current = onFinish;

  const reload = useCallback(async () => {
    const r = await fetch("/api/outreach/runs");
    if (r.ok) setRuns(((await r.json()).runs ?? {}));
  }, []);
  useEffect(() => { void reload(); }, [reload]);

  const anyRunning = Object.values(runs).some((r) => r?.status === "running");
  useEffect(() => {
    if (anyRunning && !timer.current) {
      timer.current = setInterval(() => { void reload(); }, 3000);
    } else if (!anyRunning && timer.current) {
      clearInterval(timer.current);
      timer.current = null;
      // A run just ended — the stage counts and the table are both stale by definition.
      finishRef.current();
    }
    return () => { if (timer.current && !anyRunning) { clearInterval(timer.current); timer.current = null; } };
  }, [anyRunning, reload]);

  const start = useCallback(async (kind: RunKind, url: string, body: unknown): Promise<string | null> => {
    setBusy(kind);
    try {
      const r = await fetch(url, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      const d = await r.json().catch(() => ({}));
      await reload();
      if (!r.ok) return (d.error as string) ?? `HTTP ${r.status}`;
      if (d.runId === null) return (d.message as string) ?? "nothing to do";
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : "could not reach the server";
    } finally { setBusy(null); }
  }, [reload]);

  return { runs, busy, anyRunning, start, reloadRuns: reload };
}

// ─────────────────────────────────────────────────────────────────────────────
// page
// ─────────────────────────────────────────────────────────────────────────────

export default function LeadsPage() {
  const [data, setData] = useState<LeadsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  // WHICH SHAPE OF THE SAME POOL you are looking at. Not a filter and not a tab: a company is a
  // grouping of these very leads by employer, so it belongs on this page — but every control
  // below (stage strip, lanes, fit grade, sort, paging) is per-person and means nothing over
  // groups, which is why this switches the whole body instead of narrowing the table.
  const [view, setView] = useState<View>("persons");

  // filters — all server-side
  const [stage, setStage] = useState<Stage>("unscored");
  const [tier, setTier] = useState<ContactTier | null>(null);
  const [scoreTier, setScoreTier] = useState<"A" | "B" | "C" | null>(null);
  const [sort, setSort] = useState<"score" | "created" | "name">("score");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [offset, setOffset] = useState(0);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [rowBusy, setRowBusy] = useState<string | null>(null);

  // How many people are in the high-value lane, across the WHOLE pipeline — not across this page.
  //
  // stageCounts() does not break down by lane and adding a seventh head-read to every stage-strip
  // render would triple its cost for a number that changes a few times a week. So it is one extra
  // request, fired on mount and after anything that could have changed it (a promote, a bulk
  // action, a finished run), never on a filter change.
  const [hvCount, setHvCount] = useState<number | null>(null);
  const loadHvCount = useCallback(async () => {
    try {
      const r = await fetch("/api/outreach/leads?stage=all&tier=high_value&limit=1");
      if (!r.ok) return;
      const d = (await r.json()) as { total?: number };
      setHvCount(d.total ?? 0);
    } catch { /* a missing badge is not worth an error banner */ }
  }, []);
  useEffect(() => { void loadHvCount(); }, [loadHvCount]);

  // DEEP LINKS.
  //
  // /outreach/people never existed — the Send page's "Everyone" button and the contact page's
  // back link both pointed at a 404. This page IS the everyone-view (it pages server-side, which
  // is the only way to look at 1,453 people without reading the whole table), so those links now
  // arrive here carrying the view they wanted: ?stage=all, ?tier=high_value.
  //
  // Read in an effect rather than in the useState initialiser on purpose: the initialiser also
  // runs during server rendering, where there is no location, and the mismatch would be a
  // hydration error rather than a different default.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const st = p.get("stage") as Stage | null;
    if (st && STAGES.some((x) => x.key === st)) setStage(st);
    const tr = p.get("tier");
    if (tr === "standard" || tr === "high_value") setTier(tr);
    const g = p.get("score_tier");
    if (g === "A" || g === "B" || g === "C") setScoreTier(g);
    // /outreach/companies used to be its own route and is now a redirect to ?view=companies —
    // old links, bookmarks and the browser's history all still land where they meant to.
    if (p.get("view") === "companies") setView("companies");
  }, []);

  // A keystroke must not be a database query. 350ms is long enough to finish a word.
  useEffect(() => {
    const t = setTimeout(() => { setDebouncedQ(q); setOffset(0); }, 350);
    return () => clearTimeout(t);
  }, [q]);

  const query = useMemo(() => {
    const p = new URLSearchParams({
      stage, sort, dir, offset: String(offset), limit: String(PAGE_SIZE),
    });
    if (tier) p.set("tier", tier);
    if (scoreTier) p.set("score_tier", scoreTier);
    if (debouncedQ.trim()) p.set("q", debouncedQ.trim());
    return p.toString();
  }, [stage, tier, scoreTier, sort, dir, offset, debouncedQ]);

  const reload = useCallback(async () => {
    try {
      const r = await fetch(`/api/outreach/leads?${query}`);
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? `HTTP ${r.status}`); return; }
      setData(d as LeadsResponse);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not reach the server");
    } finally { setLoading(false); }
  }, [query]);
  useEffect(() => { void reload(); }, [reload]);

  const { runs, busy, anyRunning, start } = useLeadRuns(reload);

  // ── bulk actions ───────────────────────────────────────────────────────────

  const ids = useMemo(() => [...selected], [selected]);
  const counts = data?.counts;

  // With a selection, act on exactly those. Without one, the button falls back to the stage's
  // backlog, oldest first — the point of the page is that clearing 959 unscored leads is a button,
  // not 959 checkboxes.
  const scoreTarget = ids.length || Math.min(counts?.unscored ?? 0, PAGE_SIZE);
  const writeTarget = ids.length || Math.min(counts?.needs_copy ?? 0, PAGE_SIZE);

  const runScore = useCallback(async () => {
    const err = await start("outreach_score", "/api/outreach/score",
      ids.length ? { ids } : { limit: PAGE_SIZE });
    if (err) setNote(err);
  }, [ids, start]);

  const runGenerate = useCallback(async () => {
    const err = await start("outreach_generate", "/api/outreach/generate",
      ids.length ? { ids } : { limit: PAGE_SIZE });
    if (err) setNote(err);
  }, [ids, start]);

  const bulk = useCallback(async (action: "disqualify" | "promote" | "restore", only?: string[]) => {
    const target = only ?? ids;
    if (!target.length) return;
    if (only) setRowBusy(only[0]);
    try {
      const r = await fetch("/api/outreach/bulk", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: target, action }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? `HTTP ${r.status}`); return; }
      const failed = (d.errors as unknown[])?.length ?? 0;
      setNote(`${action}: ${d.done} of ${d.requested}${failed ? ` · ${failed} failed` : ""}`);
      if (!only) setSelected(new Set());
      await reload();
      if (action === "promote") await loadHvCount();
    } finally { setRowBusy(null); }
  }, [ids, reload, loadHvCount]);

  const findLinkedIn = useCallback(async (id: string) => {
    setRowBusy(id);
    try {
      const r = await fetch(`/api/outreach/contacts/${id}`, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "resolve_linkedin" }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? `HTTP ${r.status}`); return; }
      // A failed lookup is a real answer, not an error: resolveLinkedIn() records
      // linkedin_status='failed' and leaves the connect touch in place as "find the profile"
      // work. Saying so is more useful than a red banner.
      setNote(d.resolved ? `Found: ${d.url}` : "No profile found — recorded as failed, still workable by hand.");
      await reload();
    } finally { setRowBusy(null); }
  }, [reload]);

  // ── render ─────────────────────────────────────────────────────────────────

  const total = data?.total ?? 0;
  const shown = data?.contacts.length ?? 0;
  const page = Math.floor(offset / PAGE_SIZE) + 1;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const setStageAndReset = (s: Stage) => { setStage(s); setOffset(0); setSelected(new Set()); };

  // The switch writes itself into the URL so a refresh, a back button or a copied link keeps the
  // view. replaceState rather than a router push: this is the same page, not a navigation, and
  // pushing would make Back walk through every toggle instead of leaving the page.
  const switchView = (v: View) => {
    setView(v);
    const p = new URLSearchParams(window.location.search);
    if (v === "companies") p.set("view", "companies"); else p.delete("view");
    const qs = p.toString();
    window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
  };

  return (
    <div className="space-y-5">
      {/* Stopped (LinkedIn in July, the email cron on 4 Nov). Reachable by URL only; its run buttons are off. */}
      <div className="rounded-md border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-3 py-2 text-sm text-[#F59E0B]">
        This is the old outreach machine. It was stopped on 4 Nov. Outreach now runs from Swedish and English.
      </div>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-neutral-100">Leads</h1>
          <p className="text-sm text-neutral-400">
            Source, rank, qualify. Nothing on this page sends anything.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {/* Gold = this spends real money. Sourcing burns Apify credits; nothing else in the
              dashboard has a per-run cost, and that difference should be visible before the click. */}
          <button onClick={() => { window.location.href = "/outreach/sourcing"; }} disabled
            title="Stopped. Outreach runs from Swedish and English now."
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm disabled:cursor-not-allowed disabled:opacity-40 ${TONE.spend.button}`}>
            <Radar className="h-4 w-4" /> Find leads
          </button>
          <button onClick={() => void reload()}
            className="inline-flex items-center gap-1.5 rounded-md border border-neutral-700 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-200 hover:bg-neutral-800">
            <RefreshCw className="h-4 w-4" /> Refresh
          </button>
          <Link href="/outreach"
            className="inline-flex items-center gap-1.5 rounded-md border border-neutral-700 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-200 hover:bg-neutral-800">
            <ArrowLeft className="h-4 w-4" /> Do now
          </Link>
        </div>
      </header>

      {/* ── persons / companies ──────────────────────────────────────────────
          One pool, two shapes. Deliberately larger and higher-contrast than the filter chips
          further down, because this is not a filter: it changes what a row IS. Companies had a
          nav tab of its own, which said they were a different kind of thing. They are not — they
          are these leads, grouped by employer. */}
      <div className="flex items-center gap-1.5 rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-1.5 w-fit">
        {([
          ["persons", "Persons", User, "One row per human — score, qualify, send"],
          ["companies", "Companies", Building2, "The same leads grouped by employer"],
        ] as const).map(([key, label, Icon, hint]) => {
          const active = view === key;
          return (
            <button key={key} onClick={() => switchView(key)} title={hint}
              className={`inline-flex cursor-pointer items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
                active
                  ? "bg-[var(--blue)]/15 text-[var(--ember)] ring-1 ring-[var(--ember)]/50"
                  : "text-neutral-400 hover:bg-[#181818] hover:text-neutral-200"}`}>
              <Icon className="h-4 w-4" /> {label}
            </button>
          );
        })}
      </div>

      {view === "companies" ? <CompaniesView /> : <>

      {/* ── the stage strip ──────────────────────────────────────────────────
          Every tile is a filter. The counts come from the same predicates the table is queried
          with (lib/lead-stages.ts), so a tile can never claim a number the table cannot show. */}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-6">
        {STAGES.map((s) => {
          const active = stage === s.key;
          const n = counts?.[s.key];
          return (
            <button key={s.key} onClick={() => setStageAndReset(s.key)}
              className={`rounded-[14px] border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                active
                  ? "border-[var(--ember)] bg-[var(--blue)]/10"
                  : "border-[var(--line)] bg-[var(--panel-2)] hover:border-[var(--line)]"}`}>
              <div className={`text-lg font-semibold tabular-nums ${active ? "text-[var(--ember)]" : "text-neutral-100"}`}>
                {n === undefined ? "—" : n.toLocaleString()}
              </div>
              <div className="mt-0.5 text-[11px] text-neutral-300">{s.label}</div>
              <div className="text-[10px] text-neutral-500">{s.action}</div>
            </button>
          );
        })}
      </div>

      {/* ── the bulk bar ─────────────────────────────────────────────────────
          Both buttons are durable runs. They do not block the request and they do not care
          whether the tab stays open. */}
      <div className="flex flex-wrap items-center gap-3 rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2.5">
        <RunButton
          label={scoreTarget ? `Score ${scoreTarget}${ids.length ? " selected" : ""}` : "Nothing to score"}
          run={runs.outreach_score}
          busy={busy === "outreach_score"}
          disabled
          onClick={() => void runScore()}
          accent
        />
        <RunButton
          label={writeTarget ? `Write copy for ${writeTarget}${ids.length ? " selected" : ""}` : "Nothing to write"}
          run={runs.outreach_generate}
          busy={busy === "outreach_generate"}
          disabled
          onClick={() => void runGenerate()}
        />

        <span className="h-5 w-px bg-[var(--line)]" />

        <span className="text-[11px] text-[var(--faint)]">
          {ids.length ? `${ids.length} selected` : "No selection — bulk runs take the oldest in this stage"}
        </span>
        {ids.length > 0 && (
          <div className="flex items-center gap-1.5">
            <RowAct label="Disqualify" icon={Ban} busy={false} onClick={() => void bulk("disqualify")} />
            <RowAct label="Promote to high value" icon={Star} busy={false} onClick={() => void bulk("promote")} />
            <RowAct label="Restore" icon={Undo2} busy={false} onClick={() => void bulk("restore")} />
            <button onClick={() => setSelected(new Set())} className="text-[10px] text-[var(--faint)] hover:text-[var(--text)] cursor-pointer">clear</button>
          </div>
        )}

        {runs.outreach_source?.status === "running" && (
          <span className={`ml-auto inline-flex items-center gap-1.5 text-[11px] ${TONE.auto.text}`}>
            <Loader2 className="h-3 w-3 animate-spin" />
            {runs.outreach_source.progress?.label ?? "Sourcing…"}
          </span>
        )}
        {runs.outreach_source?.status === "done" && (
          <span className={`ml-auto text-[11px] ${TONE.done.text}`}>
            Last source run: {sourceSummary(runs.outreach_source.output)}
          </span>
        )}
        {runs.outreach_source?.status === "error" && (
          <span className={`ml-auto text-[11px] ${TONE.failed.text}`}>Source run failed: {runs.outreach_source.error}</span>
        )}
      </div>

      {note && (
        <div className="flex items-center justify-between gap-2 rounded-md border border-neutral-800 bg-neutral-900/60 px-3 py-2 text-xs text-neutral-300">
          <span>{note}</span>
          <button onClick={() => setNote(null)} className="text-neutral-500 hover:text-[var(--text)] cursor-pointer">dismiss</button>
        </div>
      )}
      {error && (
        <div className={`flex items-start gap-2 rounded-md border p-3 text-sm ${TONE.failed.card} ${TONE.failed.text}`}>
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>{error}</div>
        </div>
      )}

      {/* ── the table's own filter bar ───────────────────────────────────────
          The page owns these because they run server-side; ContactTable's built-in chips would
          only filter the 50 rows already loaded and quietly disagree with the stage strip. */}
      <div className="flex flex-wrap items-center gap-2">
        {/* LANE — which plan they're on. Filtered SERVER-SIDE (?tier=), so the count on the
            high-value button is the count in the database, not the count on this page. */}
        <FilterChip label="All lanes" active={!tier} onClick={() => { setTier(null); setOffset(0); }} />
        <FilterChip label="Standard" active={tier === "standard"} onClick={() => { setTier("standard"); setOffset(0); }} />
        {/* Violet, always, whether or not it is the active filter: among 1,400 standard leads the
            high-value ones have to be findable in one glance, and a chip that looks like every
            other chip until you click it is not findable. */}
        <button onClick={() => { setTier(tier === "high_value" ? null : "high_value"); setOffset(0); }}
          title="Only the high-value lane: research, an asset, then a personalised first touch"
          className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] transition-colors cursor-pointer ${
            tier === "high_value"
              ? `border ${TONE.lane.border} bg-[#A78BFA]/15 ${TONE.lane.text}`
              : `border border-[var(--line)] ${TONE.lane.text} hover:border-[#A78BFA]/50`}`}>
          <Star size={10} className="fill-current" /> High value
          {hvCount !== null && <span className="tabular-nums opacity-70">{hvCount}</span>}
        </button>
        <span className="mx-1 h-4 w-px bg-[var(--line)]" />
        {/* FIT GRADE — a different axis entirely. */}
        {(["A", "B", "C"] as const).map((t) => (
          <FilterChip key={t} label={`Fit ${t}`} active={scoreTier === t}
            onClick={() => { setScoreTier(scoreTier === t ? null : t); setOffset(0); }} />
        ))}
        <span className="mx-1 h-4 w-px bg-[var(--line)]" />
        {([["score", "Score"], ["created", "Newest"], ["name", "Name"]] as const).map(([k, l]) => (
          <FilterChip key={k} label={l} active={sort === k}
            onClick={() => {
              if (sort === k) setDir(dir === "desc" ? "asc" : "desc");
              else { setSort(k); setDir(k === "name" ? "asc" : "desc"); }
              setOffset(0);
            }} />
        ))}
        <div className="ml-auto flex items-center gap-1.5 rounded-md border border-[var(--line)] px-2 py-1">
          <Search size={11} className="text-[var(--faint)]" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, company, email…"
            className="w-56 bg-transparent text-[11px] text-[var(--text)] placeholder-[var(--faint)] outline-none" />
        </div>
      </div>

      <div className="text-[11px] text-[var(--faint)]">
        {loading ? "Loading…" : (
          <>Showing <span className="tabular-nums text-[var(--dim)]">{shown}</span> of{" "}
            <span className="tabular-nums text-[var(--dim)]">{total.toLocaleString()}</span> in this stage
            {anyRunning ? " · a run is in flight, counts update when it lands" : ""}</>
        )}
      </div>

      {loading && !data ? (
        <div className="flex items-center gap-2 text-sm text-neutral-400">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading leads…
        </div>
      ) : (
        <ContactTable
          contacts={data?.contacts ?? []}
          // No touches. This page is about the state BEFORE a sequence runs, and pulling every
          // contact's touch rows to draw a rail nobody looks at here is precisely the read that
          // made the other views slow. ContactTable falls back to planFor(tier) for the rail.
          touches={{}}
          controls={false}
          selected={selected}
          onToggleSelect={(id) => setSelected((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id); else next.add(id);
            return next;
          })}
          onToggleAll={() => setSelected((prev) => {
            const rows = data?.contacts ?? [];
            const all = rows.length > 0 && rows.every((c) => prev.has(c.id));
            const next = new Set(prev);
            for (const c of rows) { if (all) next.delete(c.id); else next.add(c.id); }
            return next;
          })}
          rowActions={(c) => (
            <>
              <RowAct label="Disqualify" icon={Ban} busy={rowBusy === c.id}
                onClick={() => void bulk("disqualify", [c.id])} />
              {/* Promote from the row itself — spotting "actually, I want this one" happens while
                  scanning the list, and making him open the contact to act on it is why the lane
                  stayed empty. */}
              {c.tier !== "high_value"
                ? <PromoteButton contactId={c.id} onDone={() => { void reload(); void loadHvCount(); }} onError={setError} />
                : <LaneBadge tier="high_value" />}
              {!c.linkedin_url && (
                <RowAct label="Find LinkedIn" icon={Briefcase} busy={rowBusy === c.id}
                  onClick={() => void findLinkedIn(c.id)} />
              )}
            </>
          )}
          footer={
            <div className="mt-2 flex items-center justify-between text-[11px] text-[var(--faint)]">
              <span>Page <span className="tabular-nums text-[var(--dim)]">{page}</span> of <span className="tabular-nums text-[var(--dim)]">{pages}</span></span>
              <div className="flex gap-1.5">
                <button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  className="rounded border border-[var(--line)] px-2 py-1 text-[var(--dim)] hover:text-[var(--text)] disabled:opacity-30 cursor-pointer">Previous</button>
                <button disabled={offset + PAGE_SIZE >= total} onClick={() => setOffset(offset + PAGE_SIZE)}
                  className="rounded border border-[var(--line)] px-2 py-1 text-[var(--dim)] hover:text-[var(--text)] disabled:opacity-30 cursor-pointer">Next</button>
              </div>
            </div>
          }
          emptyHint="Nothing in this stage. Try another tile, or run a source job."
        />
      )}

      </>}
    </div>
  );
}

/** The source run's output is the raw OutreachSourceResult. Say the two numbers that matter. */
function sourceSummary(output?: string | null): string {
  try {
    const o = JSON.parse(output ?? "{}") as { created?: number; merged?: number; found?: number };
    return `${o.created ?? 0} new · ${o.merged ?? 0} merged · ${o.found ?? 0} found`;
  } catch { return "done"; }
}
