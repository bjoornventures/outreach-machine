"use client";

// The path a person walks from "someone Adam met" to "client", on their own page, with ONE button
// for whatever comes next. Four steps for a prospect: Info → Questionnaire → Brand assets → Client.
// A client sees the delivery version: Questionnaire → Brand assets → Brand kit → Portal.
//
// Everything here already existed somewhere in the hub (the link button, the Onboarding page's
// Generate concept, the status select). What was missing was the order, in one place.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ClipboardList, Copy, ExternalLink, Loader2, Sparkles, UserCheck } from "lucide-react";
import type { Account } from "@/lib/tracking-types";

type SubStatus = "none" | "submitted" | "generating" | "assets_generated" | "converted" | "other";

interface LinkState { token: string | null; url?: string | null; submittedAt: string | null; linkCreatedAt: string | null; brandKitStatus?: string | null }
interface GenStep { id: string; label: string; status: string; detail?: string }

/** Same window as GET /api/onboarding/assets: a "generating" older than this is a run that died. */
const GENERATE_STALE_MS = 20 * 60 * 1000;
/** Brand kit statuses that mean the kit exists (lib/brand-kit.ts). */
const KIT_BUILT = ["built", "reviewing", "done"];
const KIT_LABEL: Record<string, string> = { built: "Built", reviewing: "In review", done: "Done" };

function when(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "";
}

/**
 * `compact` (11 Nov 2026): the person card's version, one slim row under the deal line instead of a big panel, so the tabs
 * and what's in them sit high on the page. `infoTab` is where "Add their info" goes on that page.
 */
export default function PathStrip({ account, base, onChanged, compact = false, infoTab = "Overview" }: { account: Account; base: string; onChanged: () => Promise<void>; compact?: boolean; infoTab?: string }) {
  const router = useRouter();
  const isClient = account.kind === "client";
  const [link, setLink] = useState<LinkState | null>(null);
  const [sub, setSub] = useState<{ status: SubStatus; blueprint: string | null; files: string[] }>({ status: "none", blueprint: null, files: [] });
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Set when Convert made them a client on the hosted hub: the notice has to be read before leaving.
  const [convertedHosted, setConvertedHosted] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [genSteps, setGenSteps] = useState<GenStep[]>([]);
  // A client whose brand was built before the questionnaire existed (Clientb, Sep 2026) has the brand documents
  // already; without this the strip told Adam to send him a questionnaire (31 Oct 2026).
  const [brandDocs, setBrandDocs] = useState(0);

  const submissionId = account.onboarding_submission_id ?? null;

  const load = useCallback(async () => {
    const r = await fetch(`/api/accounts/${account.id}/onboarding-link`).catch(() => null);
    if (r?.ok) setLink((await r.json()) as LinkState);
    if (isClient) {
      const d = await fetch(`/api/accounts/${account.id}/documents`).catch(() => null);
      if (d?.ok) {
        const docs = ((await d.json()) as { documents?: { kind: string }[] }).documents ?? [];
        setBrandDocs(docs.filter((x) => ["icp", "brand_map", "offer", "storyboard", "communication_guidelines"].includes(x.kind)).length);
      }
    }
    if (!submissionId) { setSub({ status: "none", blueprint: null, files: [] }); setGenerating(false); return; }
    let status: SubStatus = "other";
    let blueprint: string | null = null;
    let files: string[] = [];
    let gen = false;
    const s = await fetch(`/api/onboarding?id=${submissionId}`).catch(() => null);
    if (s?.ok) {
      const d = (await s.json()) as { submission?: { status?: string; drive_folder_url?: string | null; updated_at?: string | null } };
      const st = d.submission?.status ?? "";
      status = (["submitted", "generating", "assets_generated", "converted"] as string[]).includes(st) ? (st as SubStatus) : "other";
      blueprint = d.submission?.drive_folder_url ?? null;
      // "Generating" is read off the submission row: the queue sets it the moment Generate is
      // pressed, on either hub. A run that died leaves it behind, so an old one does not count.
      const since = d.submission?.updated_at ? Date.parse(d.submission.updated_at) : NaN;
      gen = st === "generating" && !(Number.isFinite(since) && Date.now() - since > GENERATE_STALE_MS);
    }
    // The file list (and a finer "still generating") where the assets route answers. A 202 from an
    // older hosted build is skipped; the submission row above is enough.
    const a = await fetch(`/api/onboarding/assets?submission_id=${submissionId}`).catch(() => null);
    if (a && a.ok && a.status !== 202) {
      const d = (await a.json().catch(() => ({}))) as { files?: string[]; blueprintUrl?: string | null; generating?: boolean };
      files = d.files ?? [];
      if (d.blueprintUrl) blueprint = d.blueprintUrl;
      if (typeof d.generating === "boolean") gen = d.generating;
    }
    if (gen) status = "generating";
    else if (status === "generating") status = "other"; // died mid-run: offer Generate again
    setSub({ status, blueprint, files });
    setGenerating(gen);
  }, [account.id, submissionId, isClient]);

  useEffect(() => {
    // Deferred a tick so the state writes happen in a callback, not in the effect body itself.
    const t = setTimeout(() => { void load(); }, 0);
    return () => clearTimeout(t);
  }, [load]);

  // While the Mac is generating, re-read every few seconds so the strip finishes on its own.
  useEffect(() => {
    if (!generating) return;
    const t = setInterval(() => { void load(); }, 6000);
    return () => clearInterval(t);
  }, [generating, load]);

  // A filled questionnaire is more info than any link, so it completes step 1 on its own.
  const questionnaireInEarly = Boolean(link?.submittedAt ?? account.onboarding_submitted_at);
  const hasInfo = questionnaireInEarly || Boolean(account.email || account.website || account.linkedin_url || account.instagram_handle);
  const questionnaireIn = Boolean(link?.submittedAt ?? account.onboarding_submitted_at);
  const assetsDone = Boolean(account.onboarding_assets_at) || sub.status === "assets_generated" || sub.status === "converted" || sub.files.includes("Brand Concept.md");

  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setNotice("Link copied. Send it to them."); setTimeout(() => setNotice(null), 2500); }
    catch { setNotice(text); }
  }

  async function mint() {
    setBusy("mint");
    try {
      const r = await fetch(`/api/accounts/${account.id}/onboarding-link`, { method: "POST" });
      if (!r.ok) { setNotice("Could not create the link."); return; }
      const d = (await r.json()) as { token: string; url?: string };
      const url = d.url ?? `${window.location.origin}/q/${d.token}`;
      setLink((s) => ({ token: d.token, url, submittedAt: s?.submittedAt ?? null, linkCreatedAt: new Date().toISOString() }));
      await copy(url);
    } finally { setBusy(null); }
  }

  async function generate() {
    if (!submissionId) return;
    setBusy("generate"); setGenSteps([]); setNotice(null);
    try {
      // One brand per language answered, each its own run on the Mac: queue them all. On the Mac
      // they start now; on the hosted hub the Mac's 5-minute tick picks them up.
      const q = await fetch(`/api/accounts/${account.id}/brand-assets/queue`, { method: "POST" }).catch(() => null);
      if (!q?.ok) { setNotice("Could not queue the generation."); return; }
      const d = (await q.json()) as { brands?: string[] };
      const n = d.brands?.length ?? 1;
      setSub((s) => ({ ...s, status: "generating" }));
      setGenerating(true); // starts the re-read below; the queue already marked the submission
      setNotice(n > 1
        ? `Queued ${n} brands (${(d.brands ?? []).join(" + ")}). They run one after the other on your Mac, about 20 minutes each.`
        : "Queued. Your Mac starts it within 5 minutes; the assets take about 20 minutes.");
      await onChanged();
    } finally { setBusy(null); }
  }


  /** Moves their brand folder from Business/Onboarding into Business/Clients. Vault work: Mac only. */
  async function moveBrandFolder(): Promise<"done" | "mac" | "failed"> {
    if (!submissionId) return "done";
    const c = await fetch("/api/onboarding/convert", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ submission_id: submissionId, account_id: account.id }),
    }).catch(() => null);
    if (!c) return "failed";
    if (c.status === 202) return "mac";
    return c.ok ? "done" : "failed";
  }

  function openClientPage() {
    router.push(`/accounts/${account.id}`);
    router.refresh();
  }

  async function convert() {
    if (!window.confirm(`Make ${account.name} a client?`)) return;
    setBusy("convert"); setNotice(null);
    try {
      const r = await fetch(`/api/accounts/${account.id}`, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "client", status: "active" }),
      });
      if (!r.ok) { setNotice("Could not convert. Try again."); return; }
      const moved = await moveBrandFolder();
      if (moved === "mac") {
        // Nothing moves the folder by itself later, so say what to press, and stay here until read.
        setNotice("Client created. Press Convert again on the Mac to move their brand folder.");
        setConvertedHosted(true);
        return;
      }
      if (moved === "failed") {
        setNotice("Client created, but their brand folder did not move. Press Convert again on the Mac.");
        setConvertedHosted(true);
        return;
      }
      openClientPage();
    } finally { setBusy(null); }
  }

  /** A client whose brand folder is still under Onboarding (converted on the hosted hub, or brand
   *  assets written after the convert): the "Convert again" the notice above points to. */
  async function convertAgain() {
    setBusy("move"); setNotice(null);
    try {
      const moved = await moveBrandFolder();
      setNotice(moved === "done" ? "Done. Their brand folder is under Business/Clients now."
        : moved === "mac" ? "This runs on your Mac. Open the hub on the Mac and press Convert there."
        : "Their brand folder did not move. Try again on the Mac.");
      if (moved === "done") await load();
    } finally { setBusy(null); }
  }

  const builtBefore = isClient && !questionnaireIn && brandDocs > 0;
  const questionnaireStatus = builtBefore ? "Not needed: brand already written" : questionnaireIn
    ? `In · ${when(link?.submittedAt ?? account.onboarding_submitted_at)}`
    : link?.token ? `Link sent · ${when(link.linkCreatedAt)}` : "No link yet";
  const assetsStatus = assetsDone ? "Ready" : sub.status === "generating" || generating ? "Generating…" : questionnaireIn ? "Ready to generate" : "Needs the questionnaire";

  const steps = isClient
    ? [
        { key: "questionnaire", title: "Questionnaire", done: questionnaireIn || builtBefore, status: questionnaireStatus },
        { key: "assets",        title: "Brand assets",  done: assetsDone || builtBefore, status: builtBefore ? `${brandDocs} brand documents` : assetsStatus },
        { key: "kit",           title: "Brand kit",     done: KIT_BUILT.includes(link?.brandKitStatus ?? ""), status: KIT_LABEL[link?.brandKitStatus ?? ""] ?? "Open to build" },
        { key: "portal",        title: "Client portal", done: Boolean(account.portal_token), status: account.portal_token ? "Live" : "Not set up" },
      ]
    : [
        { key: "info",          title: "Their info",    done: hasInfo,         status: hasInfo ? "Added" : "Add a link, email or site" },
        { key: "questionnaire", title: "Questionnaire", done: questionnaireIn, status: questionnaireStatus },
        { key: "assets",        title: "Brand assets",  done: assetsDone,      status: assetsStatus },
        { key: "client",        title: "Client",        done: false,           status: "When they say yes" },
      ];
  const current = steps.find((s) => !s.done)?.key ?? null;

  const Primary = ({ children, onClick, disabled, title }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; title?: string }) => (
    <button type="button" className="btn primary" onClick={onClick} disabled={disabled || busy !== null} title={title}>
      {busy ? <Loader2 className="animate-spin" /> : null}{children}
    </button>
  );

  function action() {
    switch (current) {
      case "info":
        return <Link className="btn primary" scroll={false} href={`${base}?tab=${encodeURIComponent(infoTab)}`}><ClipboardList /> Add their info</Link>;
      case "questionnaire":
        if (!link?.token) return <Primary onClick={() => void mint()}><ClipboardList /> Create questionnaire link</Primary>;
        return (
          <>
            <button type="button" className="btn primary" onClick={() => void copy(link.url ?? `${window.location.origin}/q/${link.token}`)}><Copy /> Copy questionnaire link</button>
            <a className="btn" href={link.url ?? `/q/${link.token}`} target="_blank" rel="noreferrer" title="Open it as they see it"><ExternalLink /> Open</a>
            <span className="text-[12px] text-[var(--dim)]">Waiting for them to fill it in.</span>
          </>
        );
      case "assets":
        return (
          <>
            <Primary onClick={() => void generate()} disabled={!questionnaireIn || generating}><Sparkles /> {generating ? "Generating…" : "Generate brand assets"}</Primary>
            {!questionnaireIn && <span className="text-[12px] text-[var(--dim)]">Needs their questionnaire first.</span>}
          </>
        );
      case "client":
        return <Primary onClick={() => void convert()}><UserCheck /> Convert to client</Primary>;
      case "kit":
        return <Link className="btn primary" href={`${base}?tab=Brand%20kit`}><Sparkles /> Open Brand kit</Link>;
      case "portal":
        return <Link className="btn primary" href={`${base}?tab=Roadmap`}><ExternalLink /> Set up the portal</Link>;
      default:
        return <span className="text-[13px] text-[var(--good)]">All steps done.</span>;
    }
  }

  if (compact) {
    return (
      <div>
        <div className="flex flex-wrap items-center gap-x-1 gap-y-2">
          {steps.map((s, i) => {
            const isCurrent = s.key === current;
            return (
              <span key={s.key} className="flex items-center gap-1" title={s.status}>
                {i > 0 && <span className="px-1 text-[var(--faint)]">›</span>}
                <span className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                  s.done ? "bg-[var(--blue)] text-[var(--ink-on-blue)]" : isCurrent ? "border border-[var(--ember)] text-[var(--ember-ink)]" : "border border-[var(--line-2)] text-[var(--faint)]"
                }`}>{s.done ? <Check size={11} strokeWidth={3} /> : i + 1}</span>
                <span className={`text-[12.5px] ${isCurrent ? "font-semibold text-[var(--text)]" : s.done ? "text-[var(--muted)]" : "text-[var(--dim)]"}`}>{s.title}</span>
                {isCurrent && <span className="text-[11.5px] text-[var(--dim)]">· {s.status}</span>}
              </span>
            );
          })}
          <span className="ml-auto flex flex-wrap items-center gap-2">
            {convertedHosted
              ? <button type="button" className="btn primary small" onClick={openClientPage}><UserCheck /> Open their client page</button>
              : action()}
            {!isClient && current !== "client" && !convertedHosted && (
              <button type="button" className="btn ghost small" onClick={() => void convert()} disabled={busy !== null} title="Skip ahead: they already said yes">
                <UserCheck /> Convert
              </button>
            )}
            {sub.blueprint && assetsDone && <a className="btn small" href={sub.blueprint} target="_blank" rel="noreferrer"><ExternalLink /> Brand Blueprint</a>}
          </span>
        </div>
        {notice && <p className="mt-2 text-[12.5px] text-[var(--ember-ink)]">{notice}</p>}
        {generating && <p className="mt-2 flex items-center gap-2 text-[12px] text-[var(--dim)]"><Loader2 size={12} className="animate-spin" /> Brand assets are being written on your Mac…</p>}
      </div>
    );
  }

  return (
    <div className="panel mt-6 p-4 sm:p-5">
      <div className="grid gap-2 sm:grid-cols-4">
        {steps.map((s, i) => {
          const isCurrent = s.key === current;
          return (
            <div key={s.key} className={`flex items-start gap-3 rounded-[10px] px-3 py-2.5 ${isCurrent ? "bg-[var(--ember-soft)]" : ""}`}>
              <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                s.done ? "bg-[var(--blue)] text-[var(--ink-on-blue)]" : isCurrent ? "border border-[var(--ember)] text-[var(--ember-ink)]" : "border border-[var(--line-2)] text-[var(--faint)]"
              }`}>{s.done ? <Check size={13} strokeWidth={3} /> : i + 1}</span>
              <div className="min-w-0">
                <div className={`text-[13px] font-semibold ${s.done || isCurrent ? "text-[var(--text)]" : "text-[var(--dim)]"}`}>{s.title}</div>
                <div className="text-[11.5px] text-[var(--dim)]">{s.status}</div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {convertedHosted
          ? <button type="button" className="btn primary" onClick={openClientPage}><UserCheck /> Open their client page</button>
          : action()}
        {isClient && submissionId && sub.status === "assets_generated" && (
          <button type="button" className="btn ghost small" onClick={() => void convertAgain()} disabled={busy !== null}
            title="Moves their brand folder from Business/Onboarding into Business/Clients. Runs on your Mac.">
            <UserCheck /> Convert
          </button>
        )}
        {/* 24 Nov 2026: the terms, the agreement and the invoices are prepared BEFORE the yes, and that page had no link from a prospect's card
            (its address had to be typed) */}
        {!isClient && (
          <Link className="btn ghost small" href={`/onboarding-flow/${account.id}`} title="Fill in the terms, their company, the agreement and the invoices before they say yes"><ClipboardList /> Terms and agreement</Link>
        )}
        {!isClient && current !== "client" && !convertedHosted && (
          <button type="button" className="btn ghost small ml-auto" onClick={() => void convert()} disabled={busy !== null} title="Skip ahead: they already said yes">
            <UserCheck /> Convert to client
          </button>
        )}
        {isClient && assetsDone && sub.blueprint && (
          <a className="btn ml-auto" href={sub.blueprint} target="_blank" rel="noreferrer"><ExternalLink /> Brand Blueprint</a>
        )}
        {!isClient && sub.blueprint && assetsDone && (
          <a className="btn" href={sub.blueprint} target="_blank" rel="noreferrer"><ExternalLink /> Brand Blueprint</a>
        )}
      </div>
      {notice && <p className="mt-3 text-[12.5px] text-[var(--ember-ink)]">{notice}</p>}

      {(generating || genSteps.length > 0) && (
        <ul className="mt-4 space-y-1 border-t border-[var(--line)] pt-3 text-[12px]">
          {genSteps.map((s) => (
            <li key={s.id} className="flex items-center gap-2">
              {s.status === "done" ? <Check size={12} className="text-[var(--good)]" /> : s.status === "error" ? <span className="text-[var(--bad)]">×</span> : <Loader2 size={12} className="animate-spin text-[var(--ember-ink)]" />}
              <span className={s.status === "error" ? "text-[var(--bad)]" : "text-[var(--muted)]"}>{s.label}</span>
              {s.detail && <span className="text-[var(--faint)]">· {s.detail}</span>}
            </li>
          ))}
          {generating && genSteps.length === 0 && <li className="text-[var(--dim)]">Working on your Mac…</li>}
        </ul>
      )}
    </div>
  );
}
