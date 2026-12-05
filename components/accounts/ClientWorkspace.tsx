"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, CalendarClock, CheckCircle2, Eye, FileText, FolderOpen, Lightbulb, Palette, Plus, RefreshCw, Trash2, Clapperboard, Image as ImageIcon, Users } from "lucide-react";
import { KindBadge, StatTile, TierBadge, HappinessDots, statusLabel } from "@/components/tracking-ui";
import { AssetsTab, KbTab, MeetingsTab, ReachSection, TodosTab } from "@/components/account-tabs";
import RoadmapTab from "@/components/RoadmapTab";
import OnboardingReview from "@/components/accounts/OnboardingReview";
import DocumentsTab, { BRAND_KINDS } from "@/components/DocumentsTab";
import BrandKitTab from "@/components/BrandKitTab";
import PhotosTab from "@/components/PhotosTab";
import MediaTab from "@/components/MediaTab";
import SecretsPanel from "@/components/SecretsPanel";
import ContentTab from "@/components/content/ContentTab";
import IdeasTab from "@/components/content/IdeasTab";
import { formatMoney, dominantCurrency } from "@/lib/money";
import {
  CLIENT_STATUS_OPTIONS, PROSPECT_STATUS_OPTIONS,
  type Account, type Deal, type Meeting, type RevenueEntry, type Todo,
} from "@/lib/tracking-types";
import PathStrip from "@/components/person/PathStrip";
import PersonTabs from "@/components/person/PersonTabs";
import QuestionnaireTab from "@/components/person/QuestionnaireTab";
import ContactCard from "@/components/person/ContactCard";
import ContactLinks from "@/components/person/ContactLinks";

interface Sentiment { score: number; count: number; latest_summary: string | null }

interface Detail {
  account: Account;
  deals: Deal[];
  revenue: RevenueEntry[];
  sentiment: Sentiment | null;
  money: { mrr: number; collected_this_month: number; pipeline: number; lifetime: number; currency: string };
}

// "Profile optimization" was a placeholder tab that said "not built yet" (hidden 7 Nov 2026); an old
// ?tab=Profile+optimization link now lands on Overview.
const TABS = ["Overview", "Brand assets", "Content", "Ideas", "Brand kit", "Media", "Photos", "Meetings", "To-dos", "Documents", "Knowledge Base", "Assets", "Roadmap", "Onboarding"] as const;
type Tab = (typeof TABS)[number];

// 31 Oct 2026, Adam: "it's so many different tabs like brand assets, content ideas, brand kit … I can just go into
// any client and easily find whatever I need to create content for them and the fulfillment." Fourteen tabs in
// one row ran off the screen. Now five, each with its own small row; the ?tab= values are unchanged, so every
// old link still lands on the same screen.
const GROUPS: { label: string; tabs: Tab[] }[] = [
  { label: "Overview", tabs: ["Overview"] },
  { label: "Brand", tabs: ["Brand assets", "Brand kit", "Knowledge Base"] },
  { label: "Content", tabs: ["Content", "Ideas"] },
  { label: "Files", tabs: ["Media", "Photos", "Documents", "Assets"] },
  { label: "Calls & to-dos", tabs: ["Meetings", "To-dos", "Roadmap", "Onboarding"] },
];
const TAB_LABEL: Partial<Record<Tab, string>> = {
  "Brand assets": "Brand documents", "Knowledge Base": "Knowledge base",
  Content: "Content plan", Documents: "Other documents", Assets: "Made for them",
};
const groupOfTab = (t: Tab) => GROUPS.find((g) => g.tabs.includes(t)) ?? GROUPS[0];

// Shared with the Prospects board — see PROSPECT_STATUS_OPTIONS in lib/tracking-types.ts for what
// each of the non-obvious statuses means and why these lists are not re-typed per page.
const PROSPECT_STATUSES = PROSPECT_STATUS_OPTIONS;
const CLIENT_STATUSES = CLIENT_STATUS_OPTIONS;

/** The client's workspace, inside the person page since 30 Oct 2026 (one page per person); see ProspectWorkspace. */
export default function ClientWorkspace({ id, base: baseIn, embedded = false }: { id: string; base?: string; embedded?: boolean }) {
  const base = baseIn ?? `/accounts/${id}`;
  const router = useRouter();
  const params_ = useSearchParams();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [notFound, setNotFound] = useState(false);

  // The tab lives in the URL, not in component state. It has to: the sidebar and the section tab
  // bar both link straight to a tab, and a tab held in state would ignore them and always land on
  // Overview. It also makes a tab shareable and survivable across a reload.
  const rawTab = params_.get("tab");
  const tab = (TABS as readonly string[]).includes(rawTab ?? "")
    ? (rawTab as (typeof TABS)[number])
    : "Overview";
  const [error, setError] = useState<string | null>(null);

  // Tracks the account currently being viewed so a slow response for a PREVIOUS account (after you
  // click through the sidebar) can be dropped instead of clobbering the one on screen.
  const latestId = useRef(id);
  latestId.current = id;

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/accounts/${id}`);
      if (latestId.current !== id) return; // stale response for an account you've navigated away from
      if (res.status === 404) { setNotFound(true); return; }
      if (!res.ok) { setError(`Couldn't load this account (${res.status}).`); return; }
      setNotFound(false);
      setError(null);
      setDetail((await res.json()) as Detail);
    } catch {
      if (latestId.current === id) setError("Couldn't load this account — network error.");
    }
  }, [id]);

  // Reset the view on account switch so the old account's data / a stale "Not found" never lingers.
  useEffect(() => { setDetail(null); setNotFound(false); setError(null); void load(); }, [load]);

  if (notFound) {
    return (
      <div className="p-8">
        <p className="text-sm text-[var(--dim)]">Not found.</p>
      </div>
    );
  }
  if (error && !detail) {
    return (
      <div className="p-8">
        <p className="text-sm text-[#EF4444]">{error}</p>
        <button onClick={() => void load()} className="mt-3 rounded-md border border-[var(--line)] px-3 py-1.5 text-xs text-[var(--muted)] hover:text-[var(--text)] cursor-pointer">Retry</button>
      </div>
    );
  }
  if (!detail) {
    return <div className="text-sm text-[var(--faint)] pulse-soft">Loading…</div>;
  }

  const { account: a, money } = detail;
  const statuses = a.kind === "client" ? CLIENT_STATUSES : PROSPECT_STATUSES;

  // The client's own view of this account. `portal_token` lives on the row (migration 0028) but is
  // not on the shared Account type, so it is read off the row rather than widening that type for
  // one page. Null until provisionClient() has run — which the prospect→client flip does for you.
  const portalToken = (a as unknown as { portal_token?: string | null }).portal_token ?? null;
  const portalUrl = portalToken ? `/p/${portalToken}` : null;

  async function patchAccount(patch: Record<string, unknown>) {
    await fetch(`/api/accounts/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    });
    await load();
  }

  return (
    <div className="fade-in">
      {!embedded && (
        <button
          onClick={() => router.push("/accounts")}
          className="inline-flex items-center gap-1 text-xs text-[var(--dim)] hover:text-[var(--text)] cursor-pointer"
        >
          <ArrowLeft size={13} /> Clients
        </button>
      )}

      {/* Header */}
      <div className={`${embedded ? "" : "mt-4 "}flex flex-wrap items-start justify-between gap-4`}>
        <div>
          <div className="flex items-center gap-3">
            {embedded ? <h2 className="page-title" style={{ fontSize: 18 }}>Client</h2> : <h1 className="page-title">{a.name}</h1>}
            <KindBadge kind={a.kind} />
            <TierBadge tier={a.potential_tier} score={a.potential_score} />
          </div>
          <div className="mt-1 flex items-center gap-3 text-sm text-[var(--dim)]">
            {a.company && <span>{a.company}</span>}
          </div>
          {/* Inside the person page, that page owns the contact details. */}
          {!embedded && <ContactLinks account={a} className="mt-3" />}
        </div>
        <div className="flex items-center gap-2">
          {/* Alessandro's "Kundenansicht" — see exactly what they see, in one click. A portal you
              cannot check is one you stop trusting to be right. */}
          {portalUrl && (
            <a
              href={portalUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-xs text-[var(--text)] hover:border-[var(--ember)] hover:text-[var(--ember)]"
              title="Open this client's portal as they see it"
            >
              <Eye size={13} /> Client view
            </a>
          )}
          {a.website && (
            <a
              href={a.website.startsWith("http") ? a.website : `https://${a.website}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-xs text-[var(--text)] hover:border-[#34D399]"
            >
              <FolderOpen size={13} /> Open site
            </a>
          )}
          <select
            value={a.status}
            onChange={(e) => void patchAccount({ status: e.target.value })}
            className="rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-xs text-[var(--text)] focus:border-[#34D399] focus:outline-none cursor-pointer"
          >
            {statuses.map((s) => (
              <option key={s} value={s}>{statusLabel(s)}</option>
            ))}
          </select>
        </div>
      </div>

      {/* Delivery path: questionnaire → brand assets → brand kit → portal, one button for what's next. */}
      <PathStrip account={a} base={base} onChanged={load} />

      <PersonTabs
        base={base}
        current={groupOfTab(tab).tabs[0] === "Overview" ? null : groupOfTab(tab).tabs[0]}
        tabs={GROUPS.map((g) => ({ key: g.tabs[0] === "Overview" ? null : g.tabs[0], label: g.label }))}
      />
      {groupOfTab(tab).tabs.length > 1 && (
        <div className="mt-3 flex flex-wrap gap-2" role="tablist">
          {groupOfTab(tab).tabs.map((t) => (
            <Link key={t} href={`${base}?tab=${encodeURIComponent(t)}`} role="tab" aria-selected={t === tab}
              className={`chip${t === tab ? " on" : ""}`}>{TAB_LABEL[t] ?? t}</Link>
          ))}
        </div>
      )}

      {tab === "Overview" && (
        <>
          <StartHere base={base} />
          <OverviewTab detail={detail} onChange={load} onPatch={patchAccount} embedded={embedded} />
        </>
      )}
      {tab === "Brand assets" && (
        <>
          {/* The brand documents themselves, with the Google Docs review on top: open, edit or
              download any of them here, send them to the client, pull their edits back. */}
          <DocumentsTab accountId={id} kinds={BRAND_KINDS} />
          <QuestionnaireTab account={a} />
        </>
      )}
      {tab === "Onboarding" && <OnboardingReview accountId={id} />}
      {tab === "Meetings" && <MeetingsTab accountId={id} />}
      {tab === "To-dos" && <TodosTab accountId={id} />}
      {tab === "Documents" && <><DocumentsTab accountId={id} /><SecretsPanel accountId={id} /></>}
      {tab === "Brand kit" && <BrandKitTab accountId={id} />}
      {tab === "Media" && <MediaTab accountId={id} />}
      {tab === "Photos" && <PhotosTab accountId={id} />}
      {tab === "Knowledge Base" && <KbTab accountId={id} />}
      {tab === "Content" && <ContentTab accountId={id} />}
      {tab === "Ideas" && <IdeasTab accountId={id} />}
      {tab === "Assets" && <AssetsTab accountId={id} />}
      {tab === "Roadmap" && (
        <>
          {!portalUrl && <CreatePortal accountId={id} onDone={load} />}
          <RoadmapTab accountId={id} portalUrl={portalUrl} />
        </>
      )}
    </div>
  );
}

/**
 * No portal link yet (a client added before provisioning ran, or one whose provisioning failed).
 * One button re-runs it: POST /api/accounts/[id]/provision is idempotent and safe on the hosted hub.
 */
function CreatePortal({ accountId, onDone }: { accountId: string; onDone: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function create() {
    setBusy(true); setErr(null);
    try {
      const res = await fetch(`/api/accounts/${accountId}/provision`, { method: "POST" });
      const d = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || d.ok === false) { setErr(d.error ? `Could not create the portal: ${d.error}` : "Could not create the portal. Try again."); return; }
      await onDone();
    } catch {
      setErr("Could not create the portal. Check your connection and try again.");
    } finally { setBusy(false); }
  }
  return (
    <div className="mt-6 mb-4 flex flex-wrap items-center gap-3 rounded-[14px] border border-dashed border-[var(--line)] bg-[var(--panel-2)] px-4 py-3">
      <p className="flex-1 text-[13px] text-[var(--muted)]">This client has no portal yet. The portal is the page they open to see their plan.</p>
      <button type="button" onClick={() => void create()} disabled={busy}
        className="inline-flex items-center gap-1.5 rounded-md bg-[var(--blue)] px-3 py-2 text-xs font-medium text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] disabled:opacity-50 cursor-pointer">
        {busy ? "Creating…" : "Create the portal"}
      </button>
      {err && <p className="w-full text-[12px] text-[#EF4444]">{err}</p>}
    </div>
  );
}

/** Everything needed to make content for them and deliver, one click each, in plain words. */
function StartHere({ base }: { base: string }) {
  const tiles: { tab: Tab; title: string; what: string; icon: React.ReactNode }[] = [
    { tab: "Brand assets", title: "Brand documents", what: "ICP, brand map, story, offer, proof, copy rules", icon: <FileText size={16} /> },
    { tab: "Brand kit", title: "Brand kit", what: "Fonts, colours and the post templates", icon: <Palette size={16} /> },
    { tab: "Content", title: "Content plan", what: "What to record, edit and post, by date", icon: <Clapperboard size={16} /> },
    { tab: "Ideas", title: "Ideas", what: "Proven reels and topics to copy", icon: <Lightbulb size={16} /> },
    { tab: "Media", title: "Media", what: "Photos, B-roll and graphics from their drive", icon: <ImageIcon size={16} /> },
    { tab: "Meetings", title: "Calls & to-dos", what: "Every call, what was said, what is open", icon: <Users size={16} /> },
  ];
  return (
    <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-3">
      {tiles.map((t) => (
        <Link key={t.tab} href={`${base}?tab=${encodeURIComponent(t.tab)}`}
          className="group rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-4 transition-colors hover:border-[var(--ember)]">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--text)] group-hover:text-[var(--ember)]">{t.icon}{t.title}</div>
          <div className="mt-1 text-[12.5px] text-[var(--dim)]">{t.what}</div>
        </Link>
      ))}
    </div>
  );
}

function OverviewTab({
  detail, onChange, onPatch, embedded,
}: {
  detail: Detail;
  onChange: () => Promise<void>;
  onPatch: (p: Record<string, unknown>) => Promise<void>;
  embedded: boolean;
}) {
  const { account: a, deals, revenue, money, sentiment } = detail;

  return (
    <div className="mt-6 space-y-6">
      {/* What needs doing for them first (fulfilment), the money further down. */}
      <div className="grid gap-6 lg:grid-cols-2">
        <OverviewTodos accountId={a.id} />
        <SentimentCard sentiment={sentiment} />
      </div>

      <OverviewMeetings accountId={a.id} />

      {/* Every way to reach them, editable here. The same card a prospect has. Inside the person
          page that page already shows and edits these, so a second copy is left out. */}
      {!embedded && <ContactCard account={a} patch={onPatch} />}

      <MarketingOverviewCard account={a} onChange={onChange} />

      {/* Money tiles — formatted in the account's own currency (not a hardcoded EUR). */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="MRR" value={formatMoney(money.mrr, money.currency)} hint="active monthly deals" />
        <StatTile label="Collected this month" value={formatMoney(money.collected_this_month, money.currency)} />
        <StatTile label="Pipeline" value={formatMoney(money.pipeline, money.currency)} hint="proposed deals" />
        <StatTile label="Lifetime" value={formatMoney(money.lifetime, money.currency)} hint="all revenue entries" />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <DealsCard accountId={a.id} kind={a.kind} deals={deals} onChange={onChange} />
        <RevenueCard accountId={a.id} deals={deals} revenue={revenue} onChange={onChange} />
      </div>

      <ReachSection accountId={a.id} />
      {!embedded && <DetailsCard account={a} onPatch={onPatch} />}
    </div>
  );
}

function SentimentCard({ sentiment }: { sentiment: Sentiment | null }) {
  const score = sentiment?.score ?? null;
  const color = score == null ? "var(--faint)" : score >= 7 ? "#34D399" : score >= 4 ? "#F59E0B" : "#EF4444";
  const pct = score == null ? 0 : (score / 10) * 100;
  return (
    <div className="rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-5">
      <div className="flex items-baseline justify-between">
        <h3 className="text-sm font-semibold">Sentiment</h3>
        <span className="text-lg font-semibold tabular-nums" style={{ color }}>
          {score == null ? "—" : score.toFixed(1)}
        </span>
      </div>
      {score == null ? (
        <p className="mt-2 text-xs text-[var(--faint)]">No processed meetings yet — happiness is scored per call.</p>
      ) : (
        <>
          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg)]">
            <div className="h-full rounded-full" style={{ width: `${pct}%`, background: color }} />
          </div>
          {sentiment?.latest_summary && (
            <p className="mt-3 line-clamp-3 text-xs italic leading-relaxed text-[var(--muted)]">
              &ldquo;{sentiment.latest_summary}&rdquo;
            </p>
          )}
          <p className="mt-2 text-[11px] text-[var(--faint)]">Based on {sentiment?.count} scored meeting{sentiment && sentiment.count > 1 ? "s" : ""}</p>
        </>
      )}
    </div>
  );
}

function OverviewTodos({ accountId }: { accountId: string }) {
  const [todos, setTodos] = useState<Todo[]>([]);
  const load = useCallback(async () => {
    const res = await fetch(`/api/accounts/${accountId}/todos`);
    if (res.ok) setTodos((await res.json()) as Todo[]);
  }, [accountId]);
  useEffect(() => { void load(); }, [load]);

  async function toggle(t: Todo) {
    await fetch(`/api/todos/${t.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ done: !t.done }),
    });
    await load();
  }

  const open = todos.filter((t) => !t.done);
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-5">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">To-dos</h3>
        {open.length > 0 && (
          <span className="rounded-md bg-[#F59E0B]/10 px-2 py-0.5 text-[11px] font-medium text-[#F59E0B] tabular-nums">
            {open.length} open
          </span>
        )}
      </div>
      <div className="mt-3 space-y-1.5">
        {open.length === 0 && <p className="text-xs text-[var(--faint)]">Nothing open — extracted from calls, or add on the To-dos tab.</p>}
        {open.slice(0, 6).map((t) => {
          const overdue = t.due_on && t.due_on < today;
          return (
            <div key={t.id} className="flex items-start gap-2.5">
              <button onClick={() => void toggle(t)} className="mt-0.5 text-[var(--faint)] hover:text-[#34D399] cursor-pointer" title="Mark done">
                <CheckCircle2 size={15} />
              </button>
              <span className="flex-1 text-xs leading-relaxed text-[var(--muted)]">{t.text}</span>
              {t.due_on && (
                <span className={`shrink-0 text-[11px] tabular-nums ${overdue ? "text-[#EF4444]" : "text-[var(--faint)]"}`}>{t.due_on}</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function OverviewMeetings({ accountId }: { accountId: string }) {
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  useEffect(() => {
    void (async () => {
      const res = await fetch(`/api/meetings?account_id=${accountId}`);
      if (res.ok) setMeetings((await res.json()) as Meeting[]);
    })();
  }, [accountId]);

  const processed = meetings.filter((m) => m.status === "processed");
  if (processed.length === 0) return null;

  return (
    <div className="rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-5">
      <div className="flex items-center gap-2">
        <CalendarClock size={14} className="text-[var(--dim)]" />
        <h3 className="text-sm font-semibold">Recent meetings</h3>
      </div>
      <div className="mt-3 space-y-3">
        {processed.slice(0, 4).map((m) => (
          <div key={m.id} className="border-t border-[var(--panel-2)] pt-3 first:border-0 first:pt-0">
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm text-[var(--text)]">{m.title ?? m.vault_path}</span>
              <div className="flex items-center gap-3">
                <HappinessDots value={m.happiness} />
                <span className="text-[11px] text-[var(--faint)]">{m.meeting_date?.slice(0, 10)}</span>
              </div>
            </div>
            {m.summary && <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-[var(--dim)]">{m.summary}</p>}
          </div>
        ))}
      </div>
    </div>
  );
}

function MarketingOverviewCard({ account: a, onChange }: { account: Account; onChange: () => Promise<void> }) {
  const [working, setWorking] = useState<"overview" | "rank" | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const mo = a.marketing_overview;

  // Both jobs run `claude -p`, which only exists on the Mac. On the hosted hub the run fails at once
  // with a WorkerOnlyError (or the route answers 202); say so instead of quietly reloading.
  const onMac = "This runs on your Mac. Open the hub on the Mac and press it there.";
  const needsMac = (text: string | null | undefined) => /WorkerOnly|Mac worker|hosted hub/i.test(text ?? "");

  async function run(kind: "overview" | "rank") {
    setWorking(kind);
    setRunError(null);
    try {
      const start = await fetch(`/api/accounts/${a.id}/${kind === "overview" ? "overview" : "rank"}`, { method: "POST" });
      if (start.status === 202) { setRunError(onMac); return; }
      if (!start.ok) { setRunError(`Could not start (${start.status}).`); return; }
      await start.body?.getReader().read();
      // Durable job — poll until the account row reflects the result.
      let last: { status: string; error?: string | null } | undefined;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        await onChange();
        const res = await fetch(`/api/agent-runs?skill=${kind === "overview" ? "marketing-overview" : "rank-account"}&account_id=${a.id}&limit=1`);
        if (res.ok) {
          const rows = (await res.json()) as { status: string; error?: string | null }[];
          last = rows[0];
          if (last && last.status !== "running") break;
        }
      }
      if (last?.status === "error") setRunError(needsMac(last.error) ? onMac : `It did not finish: ${last.error ?? "unknown error"}`);
      await onChange();
    } catch {
      setRunError("Could not start. Check your connection and try again.");
    } finally {
      setWorking(null);
    }
  }

  return (
    <div className="rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-5">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Marketing overview</h3>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void run("rank")}
            disabled={working !== null}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--line)] px-2.5 py-1.5 text-[11px] text-[var(--muted)] hover:border-[#34D399] hover:text-[var(--text)] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw size={11} className={working === "rank" ? "animate-spin" : ""} />
            {working === "rank" ? "Ranking…" : "Re-rank potential"}
          </button>
          <button
            onClick={() => void run("overview")}
            disabled={working !== null}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--line)] px-2.5 py-1.5 text-[11px] text-[var(--muted)] hover:border-[#34D399] hover:text-[var(--text)] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw size={11} className={working === "overview" ? "animate-spin" : ""} />
            {working === "overview" ? "Generating…" : mo ? "Refresh" : "Generate"}
          </button>
        </div>
      </div>
      {mo ? (
        <div className="mt-3 grid gap-3 text-xs lg:grid-cols-2">
          {mo.who && <div><span className="text-[var(--dim)]">Who: </span><span className="text-[var(--muted)]">{mo.who}</span></div>}
          {mo.what_they_sell && <div><span className="text-[var(--dim)]">Sells: </span><span className="text-[var(--muted)]">{mo.what_they_sell}</span></div>}
          {mo.goal && <div><span className="text-[var(--dim)]">Goal: </span><span className="text-[var(--muted)]">{mo.goal}</span></div>}
          {mo.channels && mo.channels.length > 0 && (
            <div><span className="text-[var(--dim)]">Channels: </span><span className="text-[var(--muted)]">{mo.channels.join(", ")}</span></div>
          )}
        </div>
      ) : (
        <p className="mt-2 text-xs text-[var(--faint)]">Not generated yet — needs some KB entries or vault context first.</p>
      )}
      {runError && <p className="mt-2 text-xs text-[#EF4444]">{runError}</p>}
    </div>
  );
}

const CURRENCIES = ["USD", "SEK", "EUR"] as const;

function DealsCard({ accountId, kind, deals, onChange }: { accountId: string; kind: Account["kind"]; deals: Deal[]; onChange: () => Promise<void> }) {
  // A deal added on a client is money already agreed, so it starts Active (it counts in MRR).
  // On a prospect it is still an offer: Proposed.
  const blank = () => ({ title: "", amount: "", interval: "monthly", currency: "USD", status: kind === "client" ? "active" : "proposed" });
  const [form, setForm] = useState(blank);
  const [working, setWorking] = useState(false);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setWorking(true);
    try {
      // Only clear the form on success — a failed POST used to wipe the typed deal with no feedback,
      // so the user thought money data was logged when it wasn't.
      const res = await fetch(`/api/accounts/${accountId}/deals`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...form, amount: Number(form.amount), started_at: form.status === "active" ? new Date().toISOString().slice(0, 10) : null }),
      });
      if (!res.ok) { alert("Couldn't save the deal — check the amount and try again."); return; }
      setForm(blank());
      await onChange();
    } finally {
      setWorking(false);
    }
  }

  async function setDealStatus(id: string, status: string) {
    await fetch(`/api/deals/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status, ...(status === "ended" ? { ended_at: new Date().toISOString().slice(0, 10) } : {}) }),
    });
    await onChange();
  }

  async function remove(id: string) {
    await fetch(`/api/deals/${id}`, { method: "DELETE" });
    await onChange();
  }

  const input = "rounded-md border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[#34D399] focus:outline-none";

  return (
    <div className="rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-5">
      <h3 className="text-sm font-semibold">Deals</h3>
      <div className="mt-3 space-y-2">
        {deals.length === 0 && <p className="text-xs text-[var(--faint)]">No deals yet.</p>}
        {deals.map((d) => (
          <div key={d.id} className="flex items-center gap-3 rounded-lg border border-[var(--panel-2)] bg-[var(--panel-2)] px-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm text-[var(--text)]">{d.title}</div>
              <div className="text-[11px] text-[var(--dim)]">
                <span className="tabular-nums">{formatMoney(Number(d.amount), d.currency)}</span>
                {d.interval === "monthly" ? " / month" : " one-off"}
              </div>
            </div>
            <select
              value={d.status}
              onChange={(e) => void setDealStatus(d.id, e.target.value)}
              className="rounded border border-[var(--line)] bg-[var(--panel-2)] px-2 py-1 text-[11px] text-[var(--text)] cursor-pointer focus:outline-none"
            >
              <option value="proposed">Proposed</option>
              <option value="active">Active</option>
              <option value="ended">Ended</option>
            </select>
            <button onClick={() => void remove(d.id)} className="text-[var(--faint)] hover:text-[#EF4444] cursor-pointer" title="Delete deal">
              <Trash2 size={13} />
            </button>
          </div>
        ))}
      </div>
      <form onSubmit={add} className="mt-4 flex items-center gap-2">
        <input required placeholder="Deal title" value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} className={`flex-1 ${input}`} />
        <input required type="number" min="0" step="any" placeholder="Amount" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} className={`w-24 ${input}`} />
        <select value={form.interval} onChange={(e) => setForm((f) => ({ ...f, interval: e.target.value }))} className={`${input} cursor-pointer`}>
          <option value="monthly">Monthly</option>
          <option value="one_off">One-off</option>
        </select>
        <select value={form.currency} onChange={(e) => setForm((f) => ({ ...f, currency: e.target.value }))} className={`${input} cursor-pointer`} aria-label="Currency">
          {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <button type="submit" disabled={working} className="inline-flex items-center gap-1 rounded-md bg-[#34D399] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-on-blue)] hover:bg-[#10B981] disabled:opacity-50 cursor-pointer">
          <Plus size={12} /> Add
        </button>
      </form>
    </div>
  );
}

function RevenueCard({
  accountId, deals, revenue, onChange,
}: {
  accountId: string; deals: Deal[]; revenue: RevenueEntry[]; onChange: () => Promise<void>;
}) {
  const [form, setForm] = useState({ amount: "", received_on: new Date().toISOString().slice(0, 10), note: "", deal_id: "" });
  const [working, setWorking] = useState(false);
  const currency = dominantCurrency(deals); // revenue has no currency of its own → follow the account's deals

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setWorking(true);
    try {
      // Only clear on success so a failed payment log doesn't silently vanish (money data).
      const res = await fetch(`/api/accounts/${accountId}/revenue`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...form, amount: Number(form.amount), deal_id: form.deal_id || null }),
      });
      if (!res.ok) { alert("Couldn't log the revenue — check the amount and try again."); return; }
      setForm({ amount: "", received_on: new Date().toISOString().slice(0, 10), note: "", deal_id: "" });
      await onChange();
    } finally {
      setWorking(false);
    }
  }

  async function remove(id: string) {
    await fetch(`/api/revenue/${id}`, { method: "DELETE" });
    await onChange();
  }

  const input = "rounded-md border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[#34D399] focus:outline-none";

  return (
    <div className="rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-5">
      <h3 className="text-sm font-semibold">Revenue received</h3>
      <div className="mt-3 max-h-56 space-y-2 overflow-y-auto">
        {revenue.length === 0 && <p className="text-xs text-[var(--faint)]">Nothing logged yet.</p>}
        {revenue.map((r) => (
          <div key={r.id} className="flex items-center gap-3 rounded-lg border border-[var(--panel-2)] bg-[var(--panel-2)] px-3 py-2">
            <div className="min-w-0 flex-1">
              <span className="text-sm tabular-nums text-[var(--text)]">{formatMoney(Number(r.amount), currency)}</span>
              <span className="ml-2 text-[11px] text-[var(--dim)]">{r.received_on}</span>
              {r.note && <span className="ml-2 truncate text-[11px] text-[var(--faint)]">{r.note}</span>}
            </div>
            <button onClick={() => void remove(r.id)} className="text-[var(--faint)] hover:text-[#EF4444] cursor-pointer" title="Delete entry">
              <Trash2 size={13} />
            </button>
          </div>
        ))}
      </div>
      <form onSubmit={add} className="mt-4 flex items-center gap-2">
        <input required type="number" min="0" step="any" placeholder="Amount" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} className={`w-24 ${input}`} />
        <input required type="date" value={form.received_on} onChange={(e) => setForm((f) => ({ ...f, received_on: e.target.value }))} className={input} />
        {deals.length > 0 && (
          <select value={form.deal_id} onChange={(e) => setForm((f) => ({ ...f, deal_id: e.target.value }))} className={`${input} max-w-32 cursor-pointer`}>
            <option value="">No deal</option>
            {deals.map((d) => (
              <option key={d.id} value={d.id}>{d.title}</option>
            ))}
          </select>
        )}
        <input placeholder="Note" value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} className={`flex-1 ${input}`} />
        <button type="submit" disabled={working} className="inline-flex items-center gap-1 rounded-md bg-[#34D399] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-on-blue)] hover:bg-[#10B981] disabled:opacity-50 cursor-pointer">
          <Plus size={12} /> Log
        </button>
      </form>
    </div>
  );
}

function DetailsCard({ account: a, onPatch }: { account: Account; onPatch: (p: Record<string, unknown>) => Promise<void> }) {
  // Only company and notes live here now; every contact channel is in the ContactCard above, and a
  // stale copy of those fields saved from this form would overwrite what was tidied there.
  const [form, setForm] = useState({ company: a.company ?? "", notes: a.notes ?? "" });
  const [dirty, setDirty] = useState(false);
  const [working, setWorking] = useState(false);

  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
    setDirty(true);
  };

  async function save() {
    setWorking(true);
    try {
      await onPatch(form);
      setDirty(false);
    } finally {
      setWorking(false);
    }
  }

  const input = "mt-1 block w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[#34D399] focus:outline-none";

  return (
    <div className="rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-5">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Company and notes</h3>
        {dirty && (
          <button onClick={() => void save()} disabled={working} className="rounded-md bg-[#34D399] px-3 py-1.5 text-xs font-medium text-[var(--ink-on-blue)] hover:bg-[#10B981] disabled:opacity-50 cursor-pointer">
            {working ? "Saving…" : "Save changes"}
          </button>
        )}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <label className="block text-xs text-[var(--dim)]">Company
          <input value={form.company} onChange={set("company")} className={input} />
        </label>
      </div>
      <label className="mt-3 block text-xs text-[var(--dim)]">Notes
        <textarea value={form.notes} onChange={set("notes")} rows={2} className={input} />
      </label>
    </div>
  );
}
