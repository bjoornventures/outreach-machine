"use client";

// One prospect, everything about them, in the order the sale actually happens:
//   Profile (who they are) → Prep (Call 1) → Concept (Call 2) → Meetings / To-dos / KB.
//
// It's an `accounts` row underneath, so Meetings, To-dos and the KB are the existing components
// unchanged — that's the whole reason prospects live in `accounts` rather than a table of their own.

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft, ExternalLink, FileText, FolderOpen, Loader2, RefreshCw, Sparkles, Check, Copy,
  Link2, Plus, Trash2, AlertTriangle, Pencil, PhoneCall, X, UserMinus,
} from "lucide-react";
import { StatusPill, TierBadge, statusLabel } from "@/components/tracking-ui";
import PathStrip from "@/components/person/PathStrip";
import PersonTabs from "@/components/person/PersonTabs";
import QuestionnaireTab from "@/components/person/QuestionnaireTab";
import NotesTab from "@/components/person/NotesTab";
import ContactCard from "@/components/person/ContactCard";
import ContactLinks from "@/components/person/ContactLinks";
import { MeetingsTab, TodosTab, KbTab } from "@/components/account-tabs";
import { Button, Card, Empty, SectionTitle } from "@/components/ui";
import { jpost } from "@/lib/clientapi";
import { useDurableJob } from "@/lib/jobs/useDurableJob";
import { JobProgress } from "@/components/job-progress";
import { PROSPECT_STATUS_OPTIONS, type Account, type CallPrep, type ConceptState, type InterviewCatalog, type ResearchLinkRow } from "@/lib/tracking-types";

const TABS = ["Overview", "Notes", "Questionnaire", "Brand assets", "Call prep", "Meetings", "To-dos", "Knowledge"] as const;
// Shared, not a local copy — see PROSPECT_STATUS_OPTIONS for why a per-page list is a bug.
const STATUSES = PROSPECT_STATUS_OPTIONS;

// Swedish or English, nothing else — the same rule as the outreach messages: located in Sweden →
// Swedish, anywhere else → English. Sets the language of the call questions, the brand documents
// and the concept site.
const LANGUAGES = [
  { tag: "sv", label: "Svenska" },
  { tag: "en", label: "English" },
];

/**
 * The prospect's workspace (questionnaire, notes, brand assets, call prep, meetings…). Since 30 Oct 2026 it lives INSIDE
 * the person page (Adam: "I only want one page for the prospect or the client … everything should be in one"); `base`
 * is that page's path so the tabs stay on it, `embedded` drops the back link and the name heading the person page has.
 */
export default function ProspectWorkspace({ id, base: baseIn, embedded = false }: { id: string; base?: string; embedded?: boolean }) {
  const base = baseIn ?? `/prospects/${id}`;
  const router = useRouter();
  const searchParams = useSearchParams();
  const [account, setAccount] = useState<Account | null>(null);

  // The tab lives in the URL, not in state, so the sidebar and the section tab bar can link
  // straight to one. A tab held in state ignores both and always lands on Profile.
  // Inside the person page the Notes tab is left out: that page already has the Conversation box
  // and the log, and the tab brought back the old Composer and a second copy of the log.
  const tabs = embedded ? TABS.filter((t) => t !== "Notes") : TABS;
  const rawTab = searchParams.get("tab");
  const tab = (tabs as readonly string[]).includes(rawTab ?? "")
    ? (rawTab as (typeof TABS)[number])
    : "Overview";
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/accounts/${id}`);
      if (!res.ok) { setError(`Couldn’t load this prospect (${res.status}).`); return; }
      const d = (await res.json()) as { account: Account };
      setAccount(d.account);
      setError(null);
    } catch {
      setError("Couldn’t load this prospect — network error.");
    }
  }, [id]);

  useEffect(() => { void load(); }, [load]);

  async function patch(body: Record<string, unknown>) {
    await fetch(`/api/accounts/${id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    await load();
  }

  if (error) {
    return (
      <div className="p-8">
        <p className="text-sm text-[#EF4444]">{error}</p>
        <Button size="sm" className="mt-3" onClick={() => void load()}>Retry</Button>
      </div>
    );
  }
  if (!account) return <div className="p-8 text-sm text-[var(--faint)]">Loading…</div>;

  const a = account;

  return (
    <div className={embedded ? "" : "flex-1 overflow-y-auto"}>
      <div className={embedded ? "" : "mx-auto max-w-5xl px-6 py-6"}>
        {!embedded && (
          <button onClick={() => router.push("/crm")}
            className="inline-flex items-center gap-1 text-xs text-[var(--dim)] hover:text-[var(--text)] cursor-pointer">
            <ArrowLeft size={13} /> CRM
          </button>
        )}

        <div className={`${embedded ? "" : "mt-4 "}flex flex-wrap items-start justify-between gap-4`}>
          <div>
            <div className="flex items-center gap-3">
              {embedded ? <h2 className="page-title" style={{ fontSize: 18 }}>Prospect</h2> : <h1 className="page-title">{a.name}</h1>}
              <TierBadge tier={a.potential_tier} score={a.potential_score} />
              <StatusPill status={a.status} />
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-3 text-sm text-[var(--dim)]">
              {a.company && a.name !== a.company && <span>{a.company}</span>}
              {a.vault_folder && (
                <span className="inline-flex items-center gap-1 text-[var(--faint)]" title={`Obsidian: ${a.vault_folder}`}>
                  <FolderOpen size={11} /> {a.vault_folder.split("/").pop()}
                </span>
              )}
            </div>
            <ContactLinks account={a} className="mt-3" />
          </div>

          <div className="flex items-center gap-2">
            {/* The notebook replacement: the plan and a note box per phase, next to the call. */}
            <Button size="sm" variant="ghost" onClick={() => router.push(`/prospects/${id}/call`)}>
              <PhoneCall size={13} /> Call mode
            </Button>
            {/* Language decides the language of the call prep, every brand document and the concept
                site — so it's editable here rather than buried in a settings screen. */}
            <select value={a.language ?? ""} onChange={(e) => void patch({ language: e.target.value || null })}
              className="rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-2 py-2 text-xs text-[var(--text)] focus:outline-none">
              <option value="">Language…</option>
              {LANGUAGES.map((l) => <option key={l.tag} value={l.tag}>{l.label}</option>)}
            </select>
            {/* On the person page the Deal panel owns the stage and About owns removing them, so a
                second stage box and a second Remove only show on the old stand-alone page. */}
            {!embedded && (
              <>
                <select value={a.status} onChange={(e) => void patch({ status: e.target.value })}
                  className="rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-xs text-[var(--text)] focus:outline-none">
                  {STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
                </select>
                <button onClick={() => setRemoving(true)} title="Remove this prospect"
                  className="rounded-md border border-[var(--line)] bg-[var(--panel-2)] p-2 text-[var(--dim)] hover:border-[#EF4444]/50 hover:text-[#EF4444]">
                  <UserMinus size={14} />
                </button>
              </>
            )}
          </div>
        </div>

        {/* The path: what to do next for this person, with one button. */}
        <PathStrip account={a} base={base} onChanged={load} />

        <PersonTabs
          base={base}
          current={tab === "Overview" ? null : tab}
          tabs={tabs.map((k) => ({ key: k === "Overview" ? null : k, label: k }))}
        />

        <div>
          {tab === "Overview" && <div className="mt-6"><ProfileTab account={a} patch={patch} /></div>}
          {tab === "Notes" && !embedded && <NotesTab account={a} patch={patch} />}
          {tab === "Questionnaire" && <QuestionnaireTab account={a} />}
          {tab === "Brand assets" && <div className="mt-6"><ConceptTab account={a} onChange={load} /></div>}
          {tab === "Call prep" && <div className="mt-6"><PrepTab account={a} onChange={load} /></div>}
          {tab === "Meetings" && <div className="mt-6"><MeetingsTab accountId={id} /></div>}
          {tab === "To-dos" && <div className="mt-6"><TodosTab accountId={id} /></div>}
          {tab === "Knowledge" && <div className="mt-6"><KbTab accountId={id} /></div>}
        </div>
      </div>

      {removing && (
        <RemoveProspectModal account={a} onClose={() => setRemoving(false)}
          onRemoved={() => router.push("/prospects")} />
      )}
    </div>
  );
}

/**
 * The discovery sheet — Adam's own one-page template with this prospect's slots filled in.
 *
 * Rendered as plain preformatted text on purpose. It's his layout, tabs and all, and the whole point
 * is that what's on screen is exactly what's in the vault note he reads on the call.
 */
function SheetView({ prep }: { prep: CallPrep | null }) {
  const [copied, setCopied] = useState(false);
  const doc = prep?.discovery_doc;

  if (!doc) {
    return (
      <Empty>
        No sheet yet. This fills your own discovery-call template from the vault for this prospect:
        who they sell to, the fact and the statement under Djupare, and the questions only they get.
        Everything else in the template stays exactly as you wrote it.
      </Empty>
    );
  }

  return (
    <Card className="p-3">
      <SectionTitle right={
        <Button size="sm" variant="ghost" onClick={() => {
          void navigator.clipboard.writeText(doc);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}>
          {copied ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy</>}
        </Button>
      }>On the call</SectionTitle>
      <pre className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-[12.5px] leading-relaxed text-[var(--muted)]">
        {doc.trim()}
      </pre>
    </Card>
  );
}

/**
 * Removing a prospect is really two decisions, and skipping the second one is why they kept coming
 * back: the account is deleted here, but /api/prospects rebuilds an account for every LEAD still
 * marked "call booked" on each page load. So the modal asks what was actually true about them —
 * never booked, or not a fit — and that answer is what stops the resurrection.
 */
function RemoveProspectModal({ account, onClose, onRemoved }: {
  account: Account; onClose: () => void; onRemoved: () => void;
}) {
  const [lead, setLead] = useState<"unbook" | "disqualify" | "keep">("unbook");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blockers, setBlockers] = useState<string[] | null>(null);

  const fromFunnel = !!account.outreach_lead_id;

  async function remove(force = false) {
    setBusy(true); setError(null);
    try {
      const res = await fetch(
        `/api/accounts/${account.id}?lead=${lead}${force ? "&force=1" : ""}`, { method: "DELETE" });
      const body = (await res.json()) as { error?: string; blockers?: string[] };
      if (res.status === 409 && body.blockers) { setBlockers(body.blockers); return; }
      if (!res.ok) throw new Error(body.error ?? `remove failed (${res.status})`);
      onRemoved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t remove this prospect.");
    } finally { setBusy(false); }
  }

  const OPTIONS = [
    { key: "unbook" as const, label: "They never booked a call",
      hint: "Back to “message sent” — they stay a lead in the LinkedIn funnel and can be worked again." },
    { key: "disqualify" as const, label: "Not a fit — don’t work them again",
      hint: "Disqualified. Out of the funnel for good, never re-sourced." },
    { key: "keep" as const, label: "Leave the lead exactly as it is",
      hint: "Honest, but they WILL reappear on the next page load — the lead is still marked booked." },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <div className="w-full max-w-lg rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-5" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[var(--text)]">Remove {account.name}</h2>
          <button onClick={onClose} className="text-[var(--faint)] hover:text-[var(--text)]"><X size={16} /></button>
        </div>

        <p className="text-[12px] leading-snug text-[var(--muted)]">
          Deletes the CRM record and everything hanging off it — meetings, to-dos, knowledge base,
          call prep and call notes. Their Obsidian folder is left alone.
        </p>

        {fromFunnel ? (
          <>
            <p className="mt-3 text-[11px] text-[var(--dim)]">
              They came from the LinkedIn funnel, so say what was actually true — otherwise the
              reconcile sweep rebuilds them from the lead.
            </p>
            <div className="mt-2 space-y-1.5">
              {OPTIONS.map((o) => (
                <label key={o.key}
                  className={`flex cursor-pointer items-start gap-2 rounded border p-2.5 ${
                    lead === o.key ? "border-[var(--ember)]/50 bg-[var(--blue)]/5" : "border-[var(--line)] bg-[#0D0D0D]"}`}>
                  <input type="radio" name="lead" checked={lead === o.key} onChange={() => setLead(o.key)}
                    className="mt-0.5 accent-[var(--ember)]" />
                  <span className="text-[11px] leading-snug">
                    <span className="block font-medium text-[var(--text)]">{o.label}</span>
                    <span className={o.key === "keep" ? "text-[#F59E0B]" : "text-[var(--dim)]"}>{o.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </>
        ) : (
          <p className="mt-3 text-[11px] text-[var(--dim)]">Added by hand, so there’s no lead to resolve — this just removes them.</p>
        )}

        {blockers && (
          <div className="mt-3 rounded border border-[#F59E0B]/40 bg-[#F59E0B]/5 p-2.5">
            <p className="text-[11px] text-[#F5C97A]">
              <AlertTriangle size={11} className="mr-1 inline" />
              Held back — {blockers.join(" and ")} attached. Removing is permanent.
            </p>
            <Button size="sm" variant="danger" className="mt-2" busy={busy} onClick={() => void remove(true)}>
              <Trash2 size={12} /> Remove anyway
            </Button>
          </div>
        )}

        {error && <p className="mt-3 text-[11px] text-[#EF4444]">{error}</p>}

        <div className="mt-4 flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          {!blockers && (
            <Button size="sm" variant="danger" busy={busy} onClick={() => void remove(false)}>
              <UserMinus size={13} /> Remove prospect
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Profile ──────────────────────────────────────────────────────────────────

export function ProfileTab({ account, patch, contacts = true, links = true }: { account: Account; patch: (b: Record<string, unknown>) => Promise<void>; contacts?: boolean; links?: boolean }) {
  const s = (account.profile_snapshot ?? {}) as Record<string, unknown>;
  const str = (k: string) => (typeof s[k] === "string" ? (s[k] as string) : null);
  const num = (k: string) => (typeof s[k] === "number" ? (s[k] as number) : null);
  const arr = (k: string) => (Array.isArray(s[k]) ? (s[k] as unknown[]).map(String) : []);
  const posts = arr("recentPostSamples");
  const hasSnapshot = Object.keys(s).length > 0;

  return (
    <div className="space-y-4">
      {/* Sources first. Everything below is what got scraped; this is where Adam decides what the
          call prep is allowed to read — and it has to be reachable BEFORE there's any profile data,
          because "I have her LinkedIn, now let me add her site" is the normal starting point. */}
      {contacts && <ContactCard account={account} patch={patch} />}
      {links && <ResearchLinksCard account={account} />}

      {account.notes && <p className="text-sm text-[var(--muted)]">{account.notes}</p>}

      {!hasSnapshot ? (!contacts ? null :
        <Empty>No scraped profile yet — add a LinkedIn URL above and re-enrich, or import them from the LinkedIn funnel.</Empty>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Fact label="Followers" value={num("followerCount")} />
            <Fact label="Posts found" value={num("postCount")} />
            <Fact label="Posts / week" value={num("postsPerWeek")} />
            <Fact label="Avg engagement" value={num("avgEngagement")} />
            <Fact label="Employees" value={num("companyEmployeeCount")} />
            <Fact label="Location" value={str("locationText")} />
            <Fact label="Company" value={str("currentCompany")} />
            <Fact label="Industry" value={arr("companyIndustries").join(", ") || null} />
          </div>

          {str("headline") && (
            <Card className="p-3">
              <SectionTitle>Headline</SectionTitle>
              <p className="text-sm text-[var(--muted)]">{str("headline")}</p>
            </Card>
          )}
          {str("about") && (
            <Card className="p-3">
              <SectionTitle>About</SectionTitle>
              <p className="whitespace-pre-wrap text-sm text-[var(--muted)]">{str("about")}</p>
            </Card>
          )}
          {str("companyDescription") && (
            <Card className="p-3">
              <SectionTitle>Company</SectionTitle>
              <p className="whitespace-pre-wrap text-sm text-[var(--muted)]">{str("companyDescription")}</p>
            </Card>
          )}
          {posts.length > 0 && (
            <Card className="p-3">
              {/* Their own recent posts — the fastest way to hear how they actually talk before a call. */}
              <SectionTitle>Recent posts</SectionTitle>
              <div className="space-y-2">
                {posts.map((p, i) => (
                  <p key={i} className="whitespace-pre-wrap border-l-2 border-[var(--line)] pl-2 text-[13px] text-[var(--muted)]">{p}</p>
                ))}
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

/** Saves on blur or Enter, not on every keystroke — a PATCH per character would refetch the whole
 *  account each time. The tick is the only confirmation, and it fades. */
function SavedField({ label, value, placeholder, onSave }: {
  label: string; value: string; placeholder?: string; onSave: (v: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState(value);
  const [synced, setSynced] = useState(value);
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  // Adjust-during-render rather than an effect: when the saved value changes underneath (the PATCH
  // came back, or another field's save refetched the account) the box follows it without a second
  // render pass. https://react.dev/learn/you-might-not-need-an-effect
  if (synced !== value) { setSynced(value); setDraft(value); }

  async function commit() {
    if (draft.trim() === (value ?? "").trim()) return;
    setState("saving");
    await onSave(draft.trim());
    setState("saved");
    setTimeout(() => setState("idle"), 1500);
  }

  return (
    <label className="block">
      <span className="mb-1 flex items-center gap-1 text-[10px] uppercase tracking-wide text-[var(--dim)]">
        {label}
        {state === "saving" && <Loader2 size={10} className="animate-spin text-[var(--faint)]" />}
        {state === "saved" && <Check size={10} className="text-[#22C55E]" />}
      </span>
      <input value={draft} placeholder={placeholder} spellCheck={false}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
        className="w-full rounded border border-[var(--line)] bg-[#0D0D0D] px-2 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none" />
    </label>
  );
}

/**
 * Extra research links. Everything about them that isn't LinkedIn or the homepage — a second site,
 * a podcast episode, a press piece. Each is fetched on add and its text cached on the account, and
 * every link with text is folded into the brief that writes the call plan.
 */
export function ResearchLinksCard({ account }: { account: Account }) {
  const [links, setLinks] = useState<ResearchLinkRow[]>(account.research_links ?? []);
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState<"add" | "refetch" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const base = `/api/accounts/${account.id}/links`;

  async function add() {
    if (!url.trim()) return;
    setBusy("add"); setError(null);
    try {
      setLinks(await jpost<ResearchLinkRow[]>(base, { url, label }));
      setUrl(""); setLabel("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t add that link.");
    } finally { setBusy(null); }
  }

  async function refetch() {
    setBusy("refetch"); setError(null);
    try {
      setLinks(await jpost<ResearchLinkRow[]>(base, { refetch: true }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Refetch failed.");
    } finally { setBusy(null); }
  }

  async function remove(target: string) {
    const res = await fetch(`${base}?url=${encodeURIComponent(target)}`, { method: "DELETE" });
    if (res.ok) setLinks((await res.json()) as ResearchLinkRow[]);
  }

  return (
    <Card className="p-3">
      <SectionTitle right={
        links.length ? (
          <Button size="sm" variant="ghost" onClick={() => void refetch()} busy={busy === "refetch"}>
            <RefreshCw size={12} /> Refetch all
          </Button>
        ) : undefined
      }>Research links</SectionTitle>

      <p className="mb-2 text-[11px] text-[var(--dim)]">
        Anything else worth reading before the call. Each one is fetched now and used when the prep is generated.
      </p>

      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-[9rem] flex-[1_1_9rem]">
          <span className="mb-1 block text-[10px] uppercase tracking-wide text-[var(--dim)]">What it is</span>
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="her podcast"
            className="w-full rounded border border-[var(--line)] bg-[#0D0D0D] px-2 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none" />
        </label>
        <label className="min-w-[14rem] flex-[3_1_14rem]">
          <span className="mb-1 block text-[10px] uppercase tracking-wide text-[var(--dim)]">URL</span>
          <input value={url} onChange={(e) => setUrl(e.target.value)} spellCheck={false} placeholder="https://…"
            onKeyDown={(e) => { if (e.key === "Enter") void add(); }}
            className="w-full rounded border border-[var(--line)] bg-[#0D0D0D] px-2 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none" />
        </label>
        <Button size="sm" onClick={() => void add()} busy={busy === "add"} disabled={!url.trim()}>
          <Plus size={12} /> Add
        </Button>
      </div>

      {error && <p className="mt-2 text-[11px] text-[#EF4444]">{error}</p>}

      {links.length > 0 && (
        <div className="mt-3 space-y-1.5">
          {links.map((l) => (
            <div key={l.url} className="flex items-center gap-2 rounded border border-[var(--panel-2)] bg-[#0D0D0D] px-2 py-1.5">
              <Link2 size={12} className="shrink-0 text-[var(--faint)]" />
              <div className="min-w-0 flex-1">
                <a href={l.url} target="_blank" rel="noreferrer"
                  className="block truncate text-xs text-[var(--muted)] hover:text-[var(--ember)]">
                  {l.label ?? l.url}
                </a>
                <span className="block truncate text-[10px] text-[var(--faint)]">{l.url}</span>
              </div>
              {/* Whether the text actually came back is the only thing that matters here — a link
                  that 403s is kept, but it must not look like it's feeding the prep when it isn't. */}
              {l.error ? (
                <span title={l.error} className="inline-flex shrink-0 items-center gap-1 text-[10px] text-[#F59E0B]">
                  <AlertTriangle size={11} /> not read
                </span>
              ) : (
                <span className="shrink-0 text-[10px] text-[#22C55E]">{(l.chars / 1000).toFixed(1)}k chars</span>
              )}
              <button onClick={() => void remove(l.url)} title="Remove"
                className="shrink-0 text-[var(--faint)] hover:text-[#EF4444]"><Trash2 size={12} /></button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function Fact({ label, value }: { label: string; value: string | number | null }) {
  return (
    <div className="rounded-lg border border-[var(--line)] bg-[#0D0D0D] px-3 py-2">
      <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">{label}</div>
      <div className="truncate text-sm text-[var(--text)]">{value ?? "—"}</div>
    </div>
  );
}

// ── Prep ─────────────────────────────────────────────────────────────────────

/** What each `what` value is called in the UI, and what it actually runs. */
const PREP_JOB_LABEL: Record<string, string> = {
  both: "Full call prep",
  catalog: "Question bank",
  plan: "Call plan",
  sheet: "Discovery sheet",
};

export function PrepTab({ account, onChange }: { account: Account; onChange: () => Promise<void> }) {
  const router = useRouter();
  // The sheet is what he reads on the call, so it opens first — the long plan is the preparation
  // behind it, not the thing being used.
  const [view, setView] = useState<"sheet" | "plan" | "catalog">("sheet");
  const [editing, setEditing] = useState(false);
  const prep = account.call_prep as CallPrep | null;
  const cat = account.interview_catalog as InterviewCatalog | null;

  // Generating prep is up to three sequential `claude -p` runs — minutes, not seconds. It runs as a
  // durable job so the Prep tab can show which step is in flight, and so leaving the page (or
  // reloading) doesn’t lose the run: the work finishes server-side and the card rehydrates from
  // `tracking_runs` on the way back.
  const { jobs, start, retry, dismiss } = useDurableJob<{ what: string }>({
    skill: "call-prep",
    endpoint: `/api/accounts/${account.id}/call-prep`,
    accountId: account.id,
    buildBody: (o) => ({ what: o.what }),
    labelOf: (o) => PREP_JOB_LABEL[o.what] ?? "Call prep",
    metaOf: (o) => o,
    onComplete: () => { void onChange(); },
    rehydrate: (row) => {
      const what = String((row.args as { what?: string })?.what ?? "both");
      return { label: PREP_JOB_LABEL[what] ?? "Call prep", meta: { what } };
    },
  });
  const job = jobs[0] ?? null;
  const running = job?.state === "running";

  function generate(what: "sheet" | "plan" | "catalog" | "both") {
    if (running) return;   // one long run at a time — they write the same columns
    start({ what });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex overflow-hidden rounded border border-[var(--line)]">
          {(["sheet", "plan", "catalog"] as const).map((v) => (
            <button key={v} onClick={() => setView(v)}
              className={`px-3 py-1.5 text-[11px] font-medium transition-colors ${
                view === v ? "bg-[var(--blue)] text-[var(--ink-on-blue)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}>
              {v === "sheet" ? "Discovery sheet" : v === "plan" ? "Call plan" : "Question bank"}
            </button>
          ))}
        </div>
        {/* Generating the sheet on a prospect with no plan yet runs the whole chain — the sheet's
            two curiosity questions are PICKED from the question bank, so the bank has to exist. */}
        <Button size="sm" busy={running} disabled={running}
          onClick={() => generate(view === "sheet" && !prep ? "both" : view)}>
          {running
            ? <><Loader2 size={13} className="animate-spin" /> Writing…</>
            : <><Sparkles size={13} /> {(view === "sheet" ? prep?.discovery_doc : view === "plan" ? prep : cat) ? "Regenerate" : "Generate"}</>}
        </Button>
        {/* Editing beats regenerating for almost every change: a plan is usually right except for
            two lines, and regenerating throws away every tweak (and costs a long run). */}
        {view === "plan" && prep && (
          <Button size="sm" variant="ghost" onClick={() => setEditing((e) => !e)}>
            {editing ? <><X size={13} /> Done editing</> : <><Pencil size={13} /> Edit plan</>}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => router.push(`/prospects/${account.id}/call`)}>
          <PhoneCall size={13} /> Call mode
        </Button>
        {!account.language && (
          <span className="text-[11px] text-[#F59E0B]">Set their language first — questions get written in it.</span>
        )}
        {(view === "sheet" ? prep?.discovery_doc_path : view === "plan" ? prep?.vault_path : cat?.vault_path) && (
          <span className="inline-flex items-center gap-1 text-[11px] text-[var(--faint)]">
            <FileText size={12} />
            {(view === "sheet" ? prep?.discovery_doc_path : view === "plan" ? prep?.vault_path : cat?.vault_path)?.split("/").slice(-1)}
          </span>
        )}
      </div>
      {/* The whole point: a run this long has to be visible while it happens, and still be there
          after a reload. */}
      {job && (
        <JobProgress job={job}
          note="Two to six minutes — it reads their site, their profile and your playbook, then writes. You can leave this page; it keeps running and lands on the account when it’s done."
          onRetry={() => retry(job.id)} onDismiss={() => dismiss(job.id)} />
      )}

      {view !== "catalog" && <PastCallsCard account={account} />}

      {view === "sheet" ? <SheetView prep={prep} /> : view === "plan"
        ? (editing && prep
            ? <PlanEditor account={account} prep={prep} onSaved={async () => { await onChange(); setEditing(false); }} />
            : <PlanView prep={prep} />)
        : <CatalogView cat={cat} />}
    </div>
  );
}

/**
 * Calls already taken against this plan.
 *
 * The point of writing notes in the dashboard instead of a notebook is being able to read them back
 * without finding the notebook. The full write-up lives in the vault; this is the index.
 */
function PastCallsCard({ account }: { account: Account }) {
  const sessions = (account.call_notes ?? []).filter((s) => s.ended_at);
  if (!sessions.length) return null;
  return (
    <Card className="p-3">
      <SectionTitle>Calls taken</SectionTitle>
      <div className="space-y-1">
        {[...sessions].reverse().map((s) => {
          const written = Object.values(s.notes).filter((n) => n.trim()).length;
          return (
            <div key={s.id} className="flex flex-wrap items-baseline gap-2 text-[12px]">
              <span className="text-[var(--faint)] tabular-nums">{s.started_at.slice(0, 10)}</span>
              <span className="text-[var(--text)]">{s.title}</span>
              <span className="text-[var(--faint)]">
                {s.asked.length} question{s.asked.length === 1 ? "" : "s"} asked · {written} note{written === 1 ? "" : "s"}
              </span>
              {s.vault_path && (
                <span className="inline-flex items-center gap-1 text-[11px] text-[var(--faint)]">
                  <FileText size={11} /> {s.vault_path.split("/").pop()}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </Card>
  );
}

/**
 * Edit the plan in place.
 *
 * The generated plan is a first draft that is usually 90% right — the fix is to change the two lines
 * that aren't, not to regenerate (which costs a long run and discards every earlier tweak) and not
 * to copy the whole thing into a notebook by hand. Saving rewrites the vault markdown from the
 * edited plan, so the phone copy never drifts from this one.
 *
 * String lists are edited as one-per-line textareas rather than as rows of inputs: spoken lines and
 * standing notes get rewritten wholesale, and a textarea is the fastest thing to rewrite in.
 */
function PlanEditor({ account, prep, onSaved }: {
  account: Account; prep: CallPrep; onSaved: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<CallPrep>(() => structuredClone(prep));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function edit(fn: (d: CallPrep) => void) {
    setDraft((cur) => { const next = structuredClone(cur); fn(next); return next; });
  }

  async function save() {
    setBusy(true); setError(null);
    try {
      const res = await fetch(`/api/accounts/${account.id}/call-prep`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prep: draft }),
      });
      // The hosted hub answers 202 {reason:"worker"} when this route only runs on the Mac: not saved.
      if (res.status === 202) throw new Error("Not saved. The plan is saved on your Mac. Open the hub on the Mac to save it.");
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Save failed (${res.status}).`);
      await onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t save the plan.");
    } finally { setBusy(false); }
  }

  return (
    <div className="space-y-4">
      <Card className="p-3">
        <SectionTitle>Before the call</SectionTitle>
        <div className="space-y-2">
          <EditField label="One impressive thing" value={draft.frame.impressive}
            onChange={(v) => edit((d) => { d.frame.impressive = v; })} />
          <EditField label="Competitor to name" value={draft.frame.competitor}
            onChange={(v) => edit((d) => { d.frame.competitor = v; })} />
          <EditField label="What they can’t buy" value={draft.frame.cant_buy}
            onChange={(v) => edit((d) => { d.frame.cant_buy = v; })} />
          <EditLines label="Already known — don’t ask" value={draft.frame.known_facts ?? []}
            onChange={(v) => edit((d) => { d.frame.known_facts = v; })} />
          <EditArea label="Research" rows={4} value={draft.research_notes}
            onChange={(v) => edit((d) => { d.research_notes = v; })} />
        </div>
      </Card>

      {draft.phases.map((ph, i) => (
        <Card key={i} className="p-3">
          <div className="mb-2 flex items-center gap-2">
            <input value={ph.key} onChange={(e) => edit((d) => { d.phases[i].key = e.target.value; })}
              className="w-14 rounded border border-[var(--line)] bg-[#0D0D0D] px-2 py-1 text-xs text-[var(--dim)] focus:border-[var(--ember)] focus:outline-none" />
            <input value={ph.title} onChange={(e) => edit((d) => { d.phases[i].title = e.target.value; })}
              className="flex-1 rounded border border-[var(--line)] bg-[#0D0D0D] px-2 py-1 text-sm font-medium text-[var(--text)] focus:border-[var(--ember)] focus:outline-none" />
            <button title="Remove phase" onClick={() => edit((d) => { d.phases.splice(i, 1); })}
              className="text-[var(--faint)] hover:text-[#EF4444]"><Trash2 size={13} /></button>
          </div>

          <div className="space-y-2">
            <EditField label="Purpose" value={ph.purpose} onChange={(v) => edit((d) => { d.phases[i].purpose = v; })} />
            <EditLines label="Lines you say" value={ph.spoken} onChange={(v) => edit((d) => { d.phases[i].spoken = v; })} />

            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[10px] uppercase tracking-wide text-[var(--dim)]">Questions</span>
                <button onClick={() => edit((d) => { d.phases[i].questions.push({ question: "", follow_up: "", note: "" }); })}
                  className="inline-flex items-center gap-1 text-[10px] text-[var(--dim)] hover:text-[var(--text)]">
                  <Plus size={11} /> Add question
                </button>
              </div>
              <div className="space-y-2">
                {ph.questions.map((q, j) => (
                  <div key={j} className="rounded border border-[var(--panel-2)] bg-[#0D0D0D] p-2">
                    <div className="flex items-start gap-2">
                      <textarea value={q.question} rows={2}
                        onChange={(e) => edit((d) => { d.phases[i].questions[j].question = e.target.value; })}
                        className="flex-1 resize-y rounded border border-[var(--line)] bg-[var(--bg)] px-2 py-1 text-[13px] text-[var(--text)] focus:border-[var(--ember)] focus:outline-none" />
                      <button title="Remove question" onClick={() => edit((d) => { d.phases[i].questions.splice(j, 1); })}
                        className="mt-1 text-[var(--faint)] hover:text-[#EF4444]"><Trash2 size={12} /></button>
                    </div>
                    <input value={q.follow_up ?? ""} placeholder="Follow-up if they answer shallow"
                      onChange={(e) => edit((d) => { d.phases[i].questions[j].follow_up = e.target.value; })}
                      className="mt-1 w-full rounded border border-[var(--line)] bg-[var(--bg)] px-2 py-1 text-[11px] text-[#9aa] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none" />
                    <input value={q.note ?? ""} placeholder="Note to yourself"
                      onChange={(e) => edit((d) => { d.phases[i].questions[j].note = e.target.value; })}
                      className="mt-1 w-full rounded border border-[var(--line)] bg-[var(--bg)] px-2 py-1 text-[11px] text-[var(--dim)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none" />
                  </div>
                ))}
              </div>
            </div>

            <EditPairs label="If they say → you say" a="Their answer" b="Your response"
              rows={ph.branches.map((b) => [b.answer, b.response] as [string, string])}
              onChange={(rows) => edit((d) => { d.phases[i].branches = rows.map(([answer, response]) => ({ answer, response })); })} />

            <EditLines label="Standing rules here" value={ph.notes} onChange={(v) => edit((d) => { d.phases[i].notes = v; })} />
            <EditField label="Bridge into the next phase" value={ph.bridge ?? ""}
              onChange={(v) => edit((d) => { d.phases[i].bridge = v; })} />
          </div>
        </Card>
      ))}

      <button onClick={() => edit((d) => { d.phases.push({ key: "", title: "New phase", purpose: "", spoken: [], questions: [], branches: [], notes: [] }); })}
        className="inline-flex items-center gap-1 text-[11px] text-[var(--dim)] hover:text-[var(--text)]">
        <Plus size={12} /> Add phase
      </button>

      <Card className="p-3">
        <SectionTitle>If they ask</SectionTitle>
        <EditPairs label="" a="Objection" b="Response"
          rows={(draft.objections ?? []).map((o) => [o.objection, o.response] as [string, string])}
          onChange={(rows) => edit((d) => { d.objections = rows.map(([objection, response]) => ({ objection, response })); })} />
      </Card>

      {error && <p className="text-[11px] text-[#EF4444]">{error}</p>}

      {/* Sticky, because the editor is long and a plan you've edited but not saved is worse than one
          you never touched. */}
      <div className="sticky bottom-0 flex items-center justify-end gap-2 border-t border-[var(--panel-2)] bg-[var(--bg)]/95 py-3 backdrop-blur">
        <span className="mr-auto text-[11px] text-[var(--faint)]">Saving rewrites the markdown plan in the vault too.</span>
        <Button size="sm" onClick={() => void save()} busy={busy}><Check size={13} /> Save plan</Button>
      </div>
    </div>
  );
}

function EditField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[10px] uppercase tracking-wide text-[var(--dim)]">{label}</span>
      <input value={value} onChange={(e) => onChange(e.target.value)}
        className="w-full rounded border border-[var(--line)] bg-[#0D0D0D] px-2 py-1.5 text-[13px] text-[var(--text)] focus:border-[var(--ember)] focus:outline-none" />
    </label>
  );
}

function EditArea({ label, value, rows, onChange }: {
  label: string; value: string; rows: number; onChange: (v: string) => void;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-[10px] uppercase tracking-wide text-[var(--dim)]">{label}</span>
      <textarea value={value} rows={rows} onChange={(e) => onChange(e.target.value)}
        className="w-full resize-y rounded border border-[var(--line)] bg-[#0D0D0D] px-2 py-1.5 text-[13px] text-[var(--text)] focus:border-[var(--ember)] focus:outline-none" />
    </label>
  );
}

/** A string[] as one-per-line text. Blank lines are dropped on the way out, so pressing Enter twice
 *  while thinking doesn't quietly add empty bullets to the plan. */
function EditLines({ label, value, onChange }: {
  label: string; value: string[]; onChange: (v: string[]) => void;
}) {
  return (
    <EditArea label={`${label} (one per line)`} rows={Math.min(8, Math.max(2, value.length + 1))}
      value={value.join("\n")}
      onChange={(v) => onChange(v.split("\n").map((l) => l.trim()).filter(Boolean))} />
  );
}

/** Two-column rows — branches and objections have the same shape, so they share an editor. */
function EditPairs({ label, a, b, rows, onChange }: {
  label: string; a: string; b: string;
  rows: [string, string][]; onChange: (rows: [string, string][]) => void;
}) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        {label ? <span className="text-[10px] uppercase tracking-wide text-[var(--dim)]">{label}</span> : <span />}
        <button onClick={() => onChange([...rows, ["", ""]])}
          className="inline-flex items-center gap-1 text-[10px] text-[var(--dim)] hover:text-[var(--text)]">
          <Plus size={11} /> Add
        </button>
      </div>
      <div className="space-y-1.5">
        {rows.map(([x, y], i) => (
          <div key={i} className="flex items-start gap-2">
            <input value={x} placeholder={a}
              onChange={(e) => onChange(rows.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))}
              className="w-2/5 rounded border border-[var(--line)] bg-[#0D0D0D] px-2 py-1 text-[12px] text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none" />
            <input value={y} placeholder={b}
              onChange={(e) => onChange(rows.map((r, j) => (j === i ? [r[0], e.target.value] : r)))}
              className="flex-1 rounded border border-[var(--line)] bg-[#0D0D0D] px-2 py-1 text-[12px] text-[#9aa] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none" />
            <button title="Remove" onClick={() => onChange(rows.filter((_, j) => j !== i))}
              className="mt-1 text-[var(--faint)] hover:text-[#EF4444]"><Trash2 size={12} /></button>
          </div>
        ))}
      </div>
    </div>
  );
}

function PlanView({ prep }: { prep: CallPrep | null }) {
  if (!prep) {
    return (
      <Empty>
        No plan yet. This takes your own call framework from the vault and instantiates it for this
        prospect — every phase you have, in your order, with the questions rewritten in their
        numbers and the lines you say carrying their specifics.
      </Empty>
    );
  }
  const p = prep;
  return (
    <div className="space-y-4">
      <Card className="p-3">
        <SectionTitle>Before the call</SectionTitle>
        <Row label="One impressive thing" value={p.frame.impressive} />
        <Row label="Competitor to name" value={p.frame.competitor} />
        {/* What they can't buy is what sets the price, so it gets the loudest treatment. */}
        <Row label="What they can't buy" value={p.frame.cant_buy} highlight />
        {p.frame.known_facts?.length > 0 && (
          <div className="mt-2">
            <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">Already known — don’t ask</div>
            <ul className="mt-0.5 space-y-0.5">
              {p.frame.known_facts.map((f, i) => <li key={i} className="text-[12px] text-[var(--muted)]">· {f}</li>)}
            </ul>
          </div>
        )}
      </Card>

      {p.research_notes && (
        <Card className="p-3">
          <SectionTitle>Research</SectionTitle>
          <p className="whitespace-pre-wrap text-sm text-[var(--muted)]">{p.research_notes}</p>
        </Card>
      )}

      {/* One card per phase, in whatever order the framework defines. Nothing about the shape of
          the call is decided here — this renders the process, it doesn't encode it. */}
      {p.phases.map((ph, i) => (
        <Card key={i} className="p-3">
          <SectionTitle>
            {ph.key ? `${ph.key} · ` : ""}{ph.title}
          </SectionTitle>
          {ph.purpose && <p className="mb-2 text-[11px] italic text-[var(--dim)]">{ph.purpose}</p>}

          {ph.spoken.map((s, j) => <Spoken key={j} text={s} />)}

          {ph.questions.length > 0 && (
            <div className="mt-2 space-y-2">
              {ph.questions.map((q, j) => (
                <div key={j}>
                  <div className="text-sm text-[var(--text)]"><CopyLine text={q.question} /></div>
                  {q.follow_up && <p className="mt-0.5 text-[12px] text-[#9aa]">↳ {q.follow_up}</p>}
                  {q.note && <p className="text-[11px] text-[var(--dim)]">{q.note}</p>}
                  {q.clip_angle && <p className="text-[11px] text-[#A78BFA]"><b>Clip:</b> {q.clip_angle}</p>}
                </div>
              ))}
            </div>
          )}

          {ph.branches.length > 0 && (
            <div className="mt-2 space-y-1">
              {ph.branches.map((b, j) => (
                <p key={j} className="text-[12px] text-[#9aa]">
                  <span className="text-[var(--muted)]">“{b.answer}”</span> → {b.response}
                </p>
              ))}
            </div>
          )}

          {ph.notes.length > 0 && (
            <ul className="mt-2 space-y-0.5">
              {ph.notes.map((n, j) => <li key={j} className="text-[11px] text-[#F5C97A]">· {n}</li>)}
            </ul>
          )}

          {ph.bridge && (
            <p className="mt-2 border-t border-[var(--panel-2)] pt-2 text-[12px] italic text-[var(--muted)]">→ {ph.bridge}</p>
          )}
        </Card>
      ))}

      {p.objections?.length > 0 && (
        <Card className="p-3">
          <SectionTitle>If they ask</SectionTitle>
          <div className="space-y-2.5">
            {p.objections.map((o, i) => (
              <div key={i}>
                <p className="text-sm text-[var(--text)]">“{o.objection}”</p>
                <p className="mt-0.5 text-[12px] text-[#9aa]">{o.response}</p>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Which version of the process this came from — so a plan built before you edited the
          framework is obvious rather than quietly stale. */}
      {p.framework?.length > 0 && (
        <p className="text-[10px] text-[var(--faint)]">
          Built from {p.framework.map((f) => `${f.source.split("/").pop()} (edited ${f.updated_at.slice(0, 10)})`).join(" + ")}
        </p>
      )}
    </div>
  );
}

function CatalogView({ cat }: { cat: InterviewCatalog | null }) {
  if (!cat) {
    return (
      <Empty>
        No question bank yet. This writes a wide catalog grouped by topic — each question with what
        it’s for and the clip it produces — then picks the best few for the discovery call. The rest
        is the bank for the real client interview once they sign.
      </Empty>
    );
  }
  return (
    <div className="space-y-4">
      {cat.picks.length > 0 && (
        <Card className="border-[var(--ember)]/40 p-3">
          <SectionTitle>Use these on the call</SectionTitle>
          {cat.picks.map((p, i) => (
            <div key={i} className="mb-2.5 last:mb-0">
              <div className="flex gap-2 text-sm text-[var(--text)]">
                <span className="text-[var(--ember)]">{i + 1}.</span>
                <CopyLine text={p.question} />
              </div>
              <p className="ml-5 mt-0.5 text-[11px] text-[var(--dim)]">{p.reason}{p.category ? ` · ${p.category}` : ""}</p>
            </div>
          ))}
        </Card>
      )}

      {cat.known_quotes.length > 0 && (
        <Card className="p-3">
          {/* Quote these back. Asking them to repeat a public claim gets you the rehearsed version. */}
          <SectionTitle>Already said publicly — quote it back</SectionTitle>
          {cat.known_quotes.map((q, i) => (
            <p key={i} className="border-l-2 border-[var(--line)] pl-2 text-[12px] italic text-[var(--muted)]">{q}</p>
          ))}
        </Card>
      )}

      {cat.avoid.length > 0 && (
        <Card className="p-3">
          <SectionTitle>Don’t ask</SectionTitle>
          {cat.avoid.map((a, i) => <p key={i} className="text-[12px] text-[#9aa]">· {a}</p>)}
        </Card>
      )}

      {cat.categories.map((c) => (
        <Card key={c.key} className="p-3">
          <SectionTitle>{c.key ? `${c.key}. ` : ""}{c.title}</SectionTitle>
          {c.purpose && <p className="mb-2 text-[11px] italic text-[var(--dim)]">{c.purpose}</p>}
          <div className="space-y-2.5">
            {c.questions.map((q, i) => (
              <div key={i}>
                <div className="text-sm text-[var(--muted)]"><CopyLine text={q.question} /></div>
                {q.follow_up && <p className="mt-0.5 text-[12px] text-[#9aa]">↳ {q.follow_up}</p>}
                <p className="text-[11px] text-[var(--faint)]">
                  {q.why}
                  {q.clip_angle && <span className="text-[#A78BFA]"> · Clip: {q.clip_angle}</span>}
                </p>
              </div>
            ))}
          </div>
        </Card>
      ))}
    </div>
  );
}

/** A line Adam says out loud, set apart from the notes about it. */
function Spoken({ text }: { text: string }) {
  if (!text) return null;
  return (
    <div className="mt-1.5 border-l-2 border-[var(--ember)]/40 pl-2.5 text-sm italic text-[var(--muted)]">
      <CopyLine text={text} />
    </div>
  );
}

// ── Concept ──────────────────────────────────────────────────────────────────

interface AssetStatus { key: string; exists: boolean; preview: string | null; chars: number }

export function ConceptTab({ account, onChange }: { account: Account; onChange: () => Promise<void> }) {
  const [assets, setAssets] = useState<AssetStatus[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [urlDraft, setUrlDraft] = useState("");
  const concept = account.concept as ConceptState | null;

  const loadAssets = useCallback(async () => {
    try {
      const res = await fetch(`/api/accounts/${account.id}/brand-assets`);
      // The hosted hub answers 202 {reason:"worker"} here; that is not a list.
      if (res.status === 202) { setError("The value assets are built on your Mac. Open the hub there for this tab."); return; }
      const d: unknown = res.ok ? await res.json() : null;
      if (Array.isArray(d)) setAssets(d as AssetStatus[]);
    } catch { /* the buttons still work */ }
  }, [account.id]);

  useEffect(() => { void loadAssets(); }, [loadAssets]);

  async function run(label: string, fn: () => Promise<unknown>) {
    setBusy(label); setError(null);
    try { await fn(); await loadAssets(); await onChange(); }
    catch (e) { setError(e instanceof Error ? e.message : "Something went wrong."); }
    finally { setBusy(null); }
  }

  const haveBlueprint = assets.find((a) => a.key === "Brand Blueprint")?.exists;

  return (
    <div className="space-y-5">
      {/* Step 1 — the documents. The site is built FROM these, which is why the order is enforced
          in the UI and not just described in a comment somewhere. */}
      <div>
        <SectionTitle right={
          <Button size="sm" busy={busy === "all"} onClick={() => run("all", () => jpost(`/api/accounts/${account.id}/brand-assets`, {}))}>
            <Sparkles size={13} /> {assets.some((a) => a.exists) ? "Regenerate all" : "Generate brand assets"}
          </Button>
        }>
          1 · Brand assets
        </SectionTitle>
        <p className="mb-2 text-[11px] text-[var(--dim)]">
          Researched, not asked. Written in order — each one builds on the last, ending with the
          Brand Blueprint. They land in their Obsidian folder; edit them there and the site follows.
        </p>
        <div className="space-y-1.5">
          {assets.map((a) => (
            <div key={a.key} className="flex items-start gap-3 rounded-lg border border-[var(--line)] bg-[#0D0D0D] px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className={`text-sm ${a.exists ? "text-[var(--text)]" : "text-[var(--faint)]"}`}>{a.key}</span>
                  {a.exists && <span className="text-[10px] text-[var(--faint)]">{Math.round(a.chars / 100) / 10}k chars</span>}
                </div>
                {a.preview && <p className="mt-0.5 line-clamp-2 text-[11px] text-[var(--dim)]">{a.preview}</p>}
              </div>
              <Button size="sm" variant="ghost" busy={busy === a.key}
                onClick={() => run(a.key, () => jpost(`/api/accounts/${account.id}/brand-assets`, { asset: a.key }))}
                title={a.exists ? `Rewrite ${a.key} only` : `Write ${a.key}`}>
                <RefreshCw size={12} />
              </Button>
            </div>
          ))}
        </div>
      </div>

      {/* Step 2 — the page. */}
      <div>
        <SectionTitle right={
          <Button size="sm" busy={busy === "concept"} disabled={!haveBlueprint}
            onClick={() => run("concept", () => jpost(`/api/accounts/${account.id}/concept`, {}))}
            title={haveBlueprint ? "Scaffold the concept site from the blueprint" : "Write the Brand Blueprint first"}>
            <FolderOpen size={13} /> {concept?.dir ? "Rebuild site" : "Build concept site"}
          </Button>
        }>
          2 · Concept site
        </SectionTitle>
        {!haveBlueprint ? (
          <Empty>Write the Brand Blueprint first — the site presents that thinking, it doesn’t invent it.</Empty>
        ) : concept?.dir ? (
          <Card className="space-y-2 p-3">
            <div className="flex items-center gap-2 text-[12px] text-[var(--muted)]">
              <FolderOpen size={13} className="text-[var(--faint)]" />
              <code className="truncate">{concept.dir}</code>
            </div>
            <p className="text-[11px] text-[var(--dim)]">
              Preview it with <code className="text-[#9aa]">npm run dev</code> in that folder (port 4320).
              Deploy by hand — write a local <code className="text-[#9aa]">.netlify/state.json</code> first
              or the folder resolves to the client portal.
            </p>
            <div className="flex items-center gap-2">
              <input value={urlDraft || concept.url || ""} onChange={(e) => setUrlDraft(e.target.value)}
                placeholder="Live URL once deployed" spellCheck={false}
                className="flex-1 rounded border border-[var(--line)] bg-[var(--bg)] px-2 py-1 text-xs text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none" />
              <Button size="sm" variant="ghost" busy={busy === "url"}
                onClick={() => run("url", async () => {
                  const res = await fetch(`/api/accounts/${account.id}/concept`, {
                    method: "PATCH", headers: { "content-type": "application/json" },
                    body: JSON.stringify({ url: urlDraft }),
                  });
                  if (res.status === 202) throw new Error("Not saved. This is saved on your Mac. Open the hub on the Mac to save the link.");
                  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Save failed (${res.status}).`);
                })}>Save</Button>
              {concept.url && (
                <a href={concept.url} target="_blank" rel="noreferrer">
                  <Button size="sm" variant="ghost"><ExternalLink size={12} /></Button>
                </a>
              )}
            </div>
          </Card>
        ) : (
          <Empty>Not built yet.</Empty>
        )}
      </div>

      {error && <p className="text-[11px] text-[#EF4444]">{error}</p>}
    </div>
  );
}

function Row({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  if (!value) return null;
  return (
    <div className="mb-2 last:mb-0">
      <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">{label}</div>
      <p className={`text-sm ${highlight ? "text-[#F5C97A]" : "text-[var(--muted)]"}`}>{value}</p>
    </div>
  );
}

/** Questions get asked out loud, but they also get pasted into notes — one click, no selection. */
function CopyLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button onClick={() => { navigator.clipboard.writeText(text).catch(() => {}); setCopied(true); setTimeout(() => setCopied(false), 1200); }}
      className="group flex flex-1 items-start gap-1.5 text-left">
      <span>{text}</span>
      {copied
        ? <Check size={11} className="mt-1 flex-shrink-0 text-[#22C55E]" />
        : <Copy size={11} className="mt-1 flex-shrink-0 text-[var(--faint)] group-hover:text-[var(--dim)]" />}
    </button>
  );
}
