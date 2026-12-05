"use client";

// Sourcing — where new people enter the system.
//
// Split out of Leads because they are two different jobs done at different times: sourcing
// SPENDS MONEY on Apify and is something you do occasionally and deliberately; qualifying is
// what you do with what came back. Mixing them put a button that costs real credits next to
// bulk actions that cost nothing.
//
// Everything here lands in `contacts` via upsertContact, so dedupe against the existing 3,000+
// and the suppression check happen exactly once, in one place — which is the whole reason the
// unified model exists.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Loader2, AlertTriangle, Search, ArrowRight, Coins, Building2 } from "lucide-react";
import { SECTORS, GEOS, META_COUNTRIES, type RunRow } from "@/components/email-shared";
// One colour language — lib/ui-tokens.ts. Gold is the "this spends real money" tone, and sourcing
// is the only thing in the dashboard that has a per-run cost.
import { TONE } from "@/lib/ui-tokens";

// `company` is a UI mode, not an engine mode — it posts `mode: "linkedin"` with the two free
// LinkedIn filters filled in. See COMPANY_FIRST below for why it deserves its own entry.
type SourceMode = "company" | "gmaps" | "linkedin" | "meta_ads" | "brands" | "registry" | "domains" | "apollo";

const SOURCE_MODES: { key: SourceMode; label: string; note: string }[] = [
  { key: "company", label: "Company-first", note: "LinkedIn, filtered by company SIZE before anyone is paid for. Cheapest per usable lead." },
  { key: "gmaps", label: "Google Maps", note: "Local businesses + emails. Rotates through the city grid." },
  { key: "linkedin", label: "LinkedIn", note: "Your ICP on LinkedIn, then their emails." },
  { key: "meta_ads", label: "Meta Ads", note: "Businesses actively running ads — budget is the signal." },
  { key: "brands", label: "Brands", note: "DTC / product brands, ads + maps, enriched and affordability-gated." },
  { key: "registry", label: "Registry", note: "Company registry sweep. No Apify scrape of people." },
  { key: "domains", label: "Domains", note: "A hand-typed list of company domains." },
  { key: "apollo", label: "Apollo URL", note: "Legacy — paste an Apollo people-search URL." },
];

// ─── company-first ───────────────────────────────────────────────────────────
//
// THE FILTER THAT HAD NEVER BEEN USED. `searchProfiles()` has accepted `companyHeadcount` since
// the actor was wired up and no caller ever passed it, so every run paid $0.004 a head to find
// out that someone was a sole trader. It is LinkedIn's OWN filter, applied server-side BEFORE the
// per-profile charge — so narrowing here makes the run cheaper as well as better, which is the
// opposite of every other qualification step in this system.
//
// That matters because paid qualification is qualification that stops happening: the last attempt
// scraped three separate levels per prospect (find, qualify, banner data), got too expensive to
// run, and collapsed into sending connections by hand to people nobody had qualified at all.
//
// The codes are LinkedIn's, mirrored from HEADCOUNT_CODES in lib/apify.ts. They are written out
// here rather than imported because that module pulls in the Apify SDK, and this is a client
// component — importing it would ship the whole client library to the browser.
const HEADCOUNT_BANDS: { code: string; label: string }[] = [
  { code: "A", label: "Self-employed" },
  { code: "B", label: "1–10" },
  { code: "C", label: "11–50" },
  { code: "D", label: "51–200" },
  { code: "E", label: "201–500" },
  { code: "F", label: "501–1k" },
  { code: "G", label: "1k–5k" },
  { code: "H", label: "5k–10k" },
  { code: "I", label: "10k+" },
];

/** 11–200. The decision from the plan: below 11 is the one-person-consultancy failure class that
 *  produced warm replies and no calls; above 200 you are talking to a gatekeeper, not an owner. */
const DEFAULT_BANDS = ["C", "D"];

/** The obvious noise, excluded at the source for free. Titles LinkedIn drops before charging. */
const DEFAULT_EXCLUDES = ["Student", "Intern", "Seeking", "Freelance"];

/**
 * What a LinkedIn search run will cost, from the actor's real pricing (lib/apify.ts):
 * ~$0.10 per search page of 25 profiles, plus $0.004 per profile returned.
 *
 * The multiplier is the part that surprises: one query is run per sector × geography × search,
 * and `maxItems` is charged PER QUERY. Three sectors across two countries at 3 searches each is
 * eighteen queries, not three.
 */
function estimateCost(queries: number, maxItems: number) {
  const pages = queries * Math.ceil(Math.max(maxItems, 1) / 25);
  const profiles = queries * Math.max(maxItems, 1);
  return { queries, pages, profiles, usd: pages * 0.10 + profiles * 0.004 };
}

interface SourceStats { found: number; created: number; merged: number; suppressed: number; mode: string; linkedinResolved?: number; withoutEmail?: number; emailLaneStarted?: number }

export default function SourcingPage() {
  const [run, setRun] = useState<RunRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [counts, setCounts] = useState<{ all: number; unscored: number } | null>(null);

  const poll = useCallback(async () => {
    try {
      const r = await fetch("/api/outreach/runs");
      const d = await r.json().catch(() => ({}));
      if (r.ok) setRun((d.runs?.outreach_source as RunRow) ?? null);
    } catch { /* a dropped poll must not clear a live run from the UI */ }
    try {
      const r = await fetch("/api/outreach/leads?stage=all&limit=1");
      const d = await r.json().catch(() => ({}));
      if (r.ok) setCounts({ all: d.counts?.all ?? 0, unscored: d.counts?.unscored ?? 0 });
    } catch { /* counts are decoration here */ }
  }, []);

  useEffect(() => {
    void poll();
    // Only poll while something is running. A fixed interval on an idle page is how a dashboard
    // quietly becomes the reason the database is over its egress allowance.
    if (run?.status !== "running") return;
    const t = setInterval(() => void poll(), 4000);
    return () => clearInterval(t);
  }, [poll, run?.status]);

  const start = useCallback(async (body: Record<string, unknown>) => {
    setError(null);
    try {
      const r = await fetch("/api/outreach/source", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? `HTTP ${r.status}`); return; }
      setPicking(false);
      await poll();
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not reach the server");
    }
  }, [poll]);

  const out: SourceStats | null = (() => {
    try { return run?.output ? JSON.parse(run.output) as SourceStats : null; } catch { return null; }
  })();

  return (
    <div className="space-y-6">
      {/* Stopped (LinkedIn in July, the email cron on 4 Nov). Reachable by URL only; its run buttons are off. */}
      <div className="rounded-md border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-3 py-2 text-sm text-[#F59E0B]">
        This is the old outreach machine. It was stopped on 4 Nov. Outreach now runs from Swedish and English.
      </div>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--text)]">Sourcing</h1>
          <p className="text-sm text-[var(--dim)]">
            Where new people enter. Everything found here lands in Leads to be scored.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => setPicking(true)} disabled title="Stopped. Outreach runs from Swedish and English now."
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--blue)] px-3 py-1.5 text-sm font-medium text-[var(--ink-on-blue)] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40">
            <Search className="h-4 w-4" /> Find new leads
          </button>
          <Link href="/outreach/leads"
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] px-3 py-1.5 text-sm text-[var(--muted)] hover:bg-[#1A1A1A]">
            Leads <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </header>

      {error && (
        <div className={`flex items-start gap-2 rounded-md border p-3 text-sm ${TONE.failed.card} ${TONE.failed.text}`}>
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><div>{error}</div>
        </div>
      )}

      <div className={`flex items-start gap-2 rounded-md border p-3 text-xs ${TONE.spend.card} ${TONE.spend.text}`}>
        <Coins className="mt-0.5 h-4 w-4 shrink-0" />
        <div>
          Every mode except <strong>Domains</strong> spends Apify credits. Sourcing is the only
          thing in this dashboard that costs money per run — the rest is your own time.
        </div>
      </div>

      {run?.status === "running" && (
        <div className="flex items-center gap-2 rounded-md border border-[var(--line)] bg-[var(--panel-2)] p-3 text-sm text-[var(--muted)]">
          <Loader2 className={`h-4 w-4 animate-spin ${TONE.auto.text}`} />
          {run.progress?.label ?? "Sourcing…"}
        </div>
      )}
      {run?.status === "error" && (
        <div className={`rounded-md border p-3 text-sm ${TONE.failed.card} ${TONE.failed.text}`}>
          Last run failed: {run.error}
        </div>
      )}
      {run?.status === "done" && out && (
        <div className="rounded-md border border-[var(--line)] bg-[var(--panel-2)] p-3">
          <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">Last run · {out.mode}</div>
          <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-xs">
            <span><span className="text-[var(--faint)]">found</span> <span className="text-[var(--text)]">{out.found}</span></span>
            <span><span className="text-[var(--faint)]">new</span> <span className="text-[var(--text)]">{out.created}</span></span>
            <span><span className="text-[var(--faint)]">merged into someone we had</span> <span className="text-[var(--text)]">{out.merged}</span></span>
            <span><span className="text-[var(--faint)]">suppressed</span> <span className="text-[var(--text)]">{out.suppressed}</span></span>
            {out.linkedinResolved != null && (
              <span><span className="text-[var(--faint)]">LinkedIn resolved</span> <span className="text-[var(--text)]">{out.linkedinResolved}</span></span>
            )}
            {/* Both channels stand on their own — these two say how the run split between them. */}
            {out.withoutEmail ? (
              <span><span className="text-[var(--faint)]">no email · LinkedIn only</span> <span className="text-[var(--text)]">{out.withoutEmail}</span></span>
            ) : null}
            {out.emailLaneStarted ? (
              <span><span className="text-[var(--faint)]">no profile · email lane started</span> <span className="text-[var(--text)]">{out.emailLaneStarted}</span></span>
            ) : null}
          </div>
        </div>
      )}

      {counts && (
        <div className="grid grid-cols-2 gap-3 sm:max-w-md">
          <Link href="/outreach/leads" className="rounded-md border border-[var(--line)] bg-[var(--panel-2)] p-3 hover:border-[var(--ember)]/50">
            <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">In the system</div>
            <div className="text-lg font-semibold text-[var(--text)]">{counts.all.toLocaleString()}</div>
          </Link>
          <Link href="/outreach/leads?stage=unscored" className="rounded-md border border-[var(--line)] bg-[var(--panel-2)] p-3 hover:border-[var(--ember)]/50">
            <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">Waiting to be scored</div>
            <div className="text-lg font-semibold text-[var(--text)]">{counts.unscored.toLocaleString()}</div>
          </Link>
        </div>
      )}

      {picking && <SourcePicker onClose={() => setPicking(false)} onStart={start} />}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// source picker
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A compact picker rather than SourceModal from email-shared.
 *
 * SourceModal posts to /api/email/source, which lands rows in `email_prospects` — the table the
 * unified model exists to stop writing to — and it awaits the whole paid run inside the click. It
 * also only knows four of the seven modes. Same visual language, different plumbing.
 */
function SourcePicker({ onClose, onStart }: {
  onClose: () => void;
  onStart: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [mode, setMode] = useState<SourceMode>("company");
  const [sectors, setSectors] = useState<string[]>(["finance"]);
  const [geos, setGeos] = useState<string[]>(["Sweden"]);
  const [country, setCountry] = useState("SE");
  const [perRun, setPerRun] = useState("3");
  const [maxItems, setMaxItems] = useState("15");
  const [apolloUrl, setApolloUrl] = useState("");
  const [domains, setDomains] = useState("");
  const [starting, setStarting] = useState(false);
  // Company-first only. Defaults are the plan's decision, not a placeholder: 11–200 employees.
  const [bands, setBands] = useState<string[]>(DEFAULT_BANDS);
  const [excludes, setExcludes] = useState(DEFAULT_EXCLUDES.join(", "));

  const chip = (active: boolean) =>
    `rounded-full px-2.5 py-1 text-[11px] cursor-pointer ${active ? "bg-[var(--blue)] text-[var(--ink-on-blue)] font-medium" : "border border-[var(--line)] text-[var(--dim)] hover:text-[var(--text)]"}`;
  const num = "mt-1 block w-24 rounded-md border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text)] focus:border-[var(--ember)] focus:outline-none";
  const toggle = (arr: string[], set: (v: string[]) => void, v: string) =>
    set(arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);

  const needsSectors = mode === "company" || mode === "gmaps" || mode === "linkedin" || mode === "meta_ads";
  // Company-first IS the LinkedIn engine, so it wants the same geography picker.
  const needsGeos = mode === "company" || mode === "linkedin";
  const needsCountry = mode === "meta_ads" || mode === "brands" || mode === "registry";
  const blocked =
    (needsSectors && !sectors.length) ||
    (mode === "apollo" && !apolloUrl.trim()) ||
    (mode === "domains" && !domains.trim());

  async function submit() {
    setStarting(true);
    const body: Record<string, unknown> = {
      // `company` is a UI mode. The engine has one LinkedIn path; the difference is the filters.
      mode: mode === "company" ? "linkedin" : mode,
      perRun: Number(perRun) || 3,
      maxItems: Number(maxItems) || 15,
    };
    if (needsSectors) body.sectors = sectors;
    if (needsGeos) body.geos = geos;
    if (mode === "company") {
      // Both are FREE filters LinkedIn applies before the $0.004/profile charge. An empty band
      // list is meaningful downstream (`companyHeadcount: []` disables the filter deliberately),
      // so it is sent as typed rather than silently replaced with the default.
      body.companyHeadcount = bands;
      body.excludeJobTitles = excludes.split(/\s*,\s*/).map((t) => t.trim()).filter(Boolean);
    }
    if (needsCountry) body.countryCode = country;
    if (mode === "apollo") body.apolloUrl = apolloUrl.trim();
    if (mode === "domains") {
      body.domains = domains.split(/[\s,]+/).map((d) => d.trim()).filter(Boolean);
      // A hand-typed domain list is the one mode that spends no Apify credits on the search
      // itself, so there is no reason to skip the profile resolution that makes the lead workable.
      body.resolveLinkedIn = true;
    }
    await onStart(body);
    setStarting(false);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6" onClick={onClose}>
      {/* Scrolls: company-first adds a size band row, a title field and the cost panel, which is
          enough to push the Start button off a laptop screen. */}
      <div className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-6 fade-in" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-base font-semibold">Find new leads</h2>
        <p className="mt-1 text-xs text-[var(--dim)]">
          Lands in contacts, so dedupe and suppression happen once.{" "}
          <span className={TONE.spend.text}>Every mode except Domains spends Apify credits.</span>
        </p>

        <div className="mt-4 flex flex-wrap gap-1.5">
          {SOURCE_MODES.map((m) => (
            <button key={m.key} onClick={() => setMode(m.key)} className={chip(mode === m.key)}>{m.label}</button>
          ))}
        </div>
        <p className="mt-2 text-[11px] text-[var(--dim)]">{SOURCE_MODES.find((m) => m.key === mode)?.note}</p>

        {needsSectors && (
          <>
            <div className="mt-4 text-[10px] uppercase tracking-wide text-[var(--faint)]">Sectors</div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {SECTORS.map((s) => (
                <button key={s.key} onClick={() => toggle(sectors, setSectors, s.key)} className={chip(sectors.includes(s.key))}>{s.label}</button>
              ))}
            </div>
          </>
        )}

        {needsGeos && (
          <>
            <div className="mt-3 text-[10px] uppercase tracking-wide text-[var(--faint)]">Geographies</div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {GEOS.map((g) => (
                <button key={g} onClick={() => toggle(geos, setGeos, g)} className={chip(geos.includes(g))}>{g}</button>
              ))}
            </div>
          </>
        )}

        {mode === "apollo" && (
          <input value={apolloUrl} onChange={(e) => setApolloUrl(e.target.value)}
            placeholder="https://app.apollo.io/#/people?…"
            className="mt-4 block w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text)] focus:border-[var(--ember)] focus:outline-none" />
        )}

        {mode === "domains" && (
          <textarea value={domains} onChange={(e) => setDomains(e.target.value)} rows={4}
            placeholder="acme.se&#10;example.com"
            className="mt-4 block w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-3 py-2 font-mono text-[11px] text-[var(--text)] focus:border-[var(--ember)] focus:outline-none" />
        )}

        {mode === "company" && (
          <>
            <div className="mt-4 text-[10px] uppercase tracking-wide text-[var(--faint)]">Company size · free filter</div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {HEADCOUNT_BANDS.map((b) => (
                <button key={b.code} onClick={() => toggle(bands, setBands, b.code)} className={chip(bands.includes(b.code))}>{b.label}</button>
              ))}
            </div>
            <p className="mt-1.5 text-[11px] text-[var(--dim)]">
              Targets decision-maker titles (CEO, Founder, Owner, VD, Grundare, CMO and the rest of
              the role list) inside the sectors above.
            </p>

            <div className="mt-3 text-[10px] uppercase tracking-wide text-[var(--faint)]">Exclude titles · free filter</div>
            <input value={excludes} onChange={(e) => setExcludes(e.target.value)}
              placeholder="Student, Intern, Seeking, Freelance"
              className="mt-1.5 block w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text)] focus:border-[var(--ember)] focus:outline-none" />
          </>
        )}

        {mode !== "apollo" && mode !== "domains" && (
          <div className="mt-4 flex flex-wrap items-end gap-4">
            {needsCountry && (
              <label className="block text-xs text-[var(--dim)]">Country
                <select value={country} onChange={(e) => setCountry(e.target.value)} className={`${num} cursor-pointer`}>
                  {META_COUNTRIES.map((c) => <option key={c} value={c} className="bg-[var(--panel-2)]">{c}</option>)}
                </select>
              </label>
            )}
            <label className="block text-xs text-[var(--dim)]">Searches / run
              <input type="number" min="1" max="12" value={perRun} onChange={(e) => setPerRun(e.target.value)} className={num} />
            </label>
            <label className="block text-xs text-[var(--dim)]">Items / search
              <input type="number" min="1" max="200" value={maxItems} onChange={(e) => setMaxItems(e.target.value)} className={num} />
            </label>
          </div>
        )}

        {mode === "company" && <CostPanel sectors={sectors.length} geos={geos.length} perRun={Number(perRun) || 0} maxItems={Number(maxItems) || 0} bands={bands.length} />}

        <div className="mt-5 flex justify-end gap-2">
          <button onClick={onClose} className="rounded-md border border-[var(--line)] px-3 py-2 text-xs text-[var(--dim)] hover:text-[var(--text)] cursor-pointer">Cancel</button>
          <button onClick={() => void submit()} disabled={starting || blocked}
            className="rounded-full bg-[var(--blue)] px-3 py-2 text-xs font-medium text-[var(--ink-on-blue)] disabled:opacity-50 cursor-pointer">
            {starting ? "Starting…" : "Start sourcing"}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * What this run will cost, BEFORE it runs.
 *
 * Sourcing is the only thing in the dashboard that spends real money, and the last sourcing
 * effort died because nobody could see the bill until it had already been paid — three scraped
 * layers per prospect that added up out of sight. So the number goes on the screen next to the
 * button, in the gold "this costs credits" tone, with the arithmetic shown rather than asserted.
 */
function CostPanel({ sectors, geos, perRun, maxItems, bands }: {
  sectors: number; geos: number; perRun: number; maxItems: number; bands: number;
}) {
  const queries = Math.max(sectors, 0) * Math.max(geos, 0) * Math.max(perRun, 0);
  const est = estimateCost(queries, maxItems);
  return (
    <div className={`mt-4 rounded-md border p-3 ${TONE.spend.card}`}>
      <div className={`flex items-center gap-1.5 text-[11px] font-medium ${TONE.spend.text}`}>
        <Coins className="h-3.5 w-3.5" /> Costs credits — about ${est.usd.toFixed(2)} for this run
      </div>
      <div className="mt-1.5 text-[11px] leading-relaxed text-[var(--dim)]">
        {sectors} sector{sectors === 1 ? "" : "s"} × {geos} {geos === 1 ? "geography" : "geographies"} ×{" "}
        {perRun} search{perRun === 1 ? "" : "es"} = <span className="text-[var(--text)]">{est.queries} queries</span>,{" "}
        {maxItems} profiles each → {est.pages} page{est.pages === 1 ? "" : "s"} at $0.10 +{" "}
        {est.profiles.toLocaleString()} profiles at $0.004.
      </div>
      <div className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-[var(--dim)]">
        <Building2 className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${TONE.spend.text}`} />
        <div>
          The size band and the excluded titles are <span className="text-[var(--text)]">free</span>. LinkedIn
          applies them server-side <em>before</em> the per-profile charge, so narrowing does not just
          improve the list — it makes the run cheaper.{" "}
          {bands === 0
            ? <span className={TONE.you.text}>No size band selected — needs you: every company size will be paid for.</span>
            : <>Paying only for people at companies in the {bands} selected size band{bands === 1 ? "" : "s"}.</>}
        </div>
      </div>
    </div>
  );
}
