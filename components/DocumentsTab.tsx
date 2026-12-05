"use client";

// The client's documents — the screen that replaced typing into the vault.
//
// This is the writing surface now. Everything a client's brand is described by — brand map, ICP,
// knowledge base, research, proposals, call notes — is a row in `documents`, edited here, and
// mirrored back into Obsidian read-only by scripts/mirror-vault.mts.
//
// Two deliberate choices, both about trust:
//
// 1. VERSION HISTORY IS ONE CLICK AWAY, always visible, never behind a menu. Adam gave up files he
//    could recover from Time Machine. If the replacement's undo is hard to find, the trade is a bad
//    one — so every document shows "v7" as a button, and every save is recoverable.
// 2. THE VAULT PATH IS PRINTED ON THE DOCUMENT. He still knows where the file is, which is the
//    thing that makes the vault feel like it still works rather than like it was taken away.

import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, ExternalLink, FileText, History, Plus, RefreshCw, Save, Search, Trash2, X } from "lucide-react";

type Summary = {
  id: string; kind: string; title: string; lang: "sv" | "en";
  status: "draft" | "current" | "archived"; version: number;
  source: string; vault_path: string | null; updated_at: string;
};
type Full = Summary & { body: string; account_id: string };
type Version = { id: string; version: number; title: string | null; body: string; saved_at: string };

const KIND_LABELS: Record<string, string> = {
  brand_map: "Brand Map", brand_blueprint: "Brand Blueprint", icp: "ICP",
  knowledge_base: "Knowledge Base", communication_guidelines: "Communication Guidelines",
  storyboard: "Storyboard", common_enemy: "Common Enemy", never_say: "Never Say",
  strategy: "Strategy", offer: "Offer", life_story: "Life Story", brand_assets: "Brand Assets",
  profile: "Profile", research: "Research", proposal: "Proposal", sales_call: "Sales Call",
  call_prep: "Call Prep", meeting_note: "Meeting Note", analysis: "Analysis",
  script: "Script", caption: "Caption", other: "Other",
};
const KIND_ORDER = Object.keys(KIND_LABELS);

type Review = { folderUrl: string | null; email: string | null; docs: { id: string; kind: string; title: string; must: boolean; googleDocUrl: string | null }[] };

function download(name: string, body: string) {
  const url = URL.createObjectURL(new Blob([body], { type: "text/markdown;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: `${name.replace(/[\\/:*?"<>|]+/g, "-")}.md` });
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Client review: the brand documents as Google Docs, shared with the client's email so they can edit, then
 * "Update from Google Docs" brings their edits back into these documents and the vault .md files
 * their Claude Code reads. ICP and Brand Map are the ones they must check.
 */
function ReviewPanel({ accountId, onPulled }: { accountId: string; onPulled: () => Promise<void> }) {
  const [state, setState] = useState<Review | null>(null);
  const [busy, setBusy] = useState<"publish" | "pull" | "share" | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch(`/api/accounts/${accountId}/documents/review`);
    if (r.ok) setState((await r.json()) as Review);
  }, [accountId]);
  useEffect(() => { void load(); }, [load]);

  async function run(action: "publish" | "pull" | "share") {
    setBusy(action); setNote(null);
    try {
      const r = await fetch(`/api/accounts/${accountId}/documents/review`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }),
      });
      const d = (await r.json()) as { queued?: boolean; error?: string; result?: { created?: number; updated?: string[]; unchanged?: number; email?: string } };
      if (!r.ok) { setNote(d.error ?? "That did not work."); return; }
      if (d.queued) setNote("Queued for your Mac: done within 5 minutes. Refresh this tab then.");
      else if (action === "publish") setNote(`${d.result?.created ?? 0} Google Doc(s) created. Share them with the client, then send the folder link.`);
      else if (action === "share") setNote(`${d.result?.email} can now edit the folder. No email went out: send them the folder link.`);
      else setNote(d.result?.updated?.length ? `Updated from the Google Docs: ${d.result.updated.join(", ")}. The .md files are rewritten.` : "No changes in the Google Docs.");
      await load();
      if (action === "pull") await onPulled();
    } finally { setBusy(null); }
  }

  if (!state || !state.docs.length) return null;
  const published = state.docs.some((d) => d.googleDocUrl);
  const btn = "flex items-center gap-1 rounded border border-[var(--line)] bg-[var(--panel-2)] px-2 py-1 text-xs text-[#AAA] hover:border-[var(--faint)] disabled:opacity-50";
  return (
    <div className="mt-6 rounded border border-[var(--line)] bg-[var(--panel-2)] p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-[#EEE]">Client review</span>
        <span className="text-[11px] text-[var(--faint)]">Google Docs the client edits; their edits come back into these documents and the .md files.</span>
        <div className="ml-auto flex items-center gap-2">
          {state.folderUrl && <a href={state.folderUrl} target="_blank" rel="noreferrer" className={btn}><ExternalLink size={12} /> Folder to send</a>}
          <button onClick={() => void run("publish")} disabled={busy !== null} className={btn}>
            <FileText size={12} /> {busy === "publish" ? "Creating…" : published ? "Create missing Google Docs" : "Create Google Docs"}
          </button>
          {published && state.email && (
            <button onClick={() => void run("share")} disabled={busy !== null} className={btn} title="Edit access for this email only; no Google email is sent">
              <ExternalLink size={12} /> {busy === "share" ? "Sharing…" : `Share with ${state.email}`}
            </button>
          )}
          {published && (
            <button onClick={() => void run("pull")} disabled={busy !== null} className={btn}>
              <RefreshCw size={12} /> {busy === "pull" ? "Updating…" : "Update from Google Docs"}
            </button>
          )}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        {state.docs.map((d) => (
          <span key={d.id} className="text-[11px] text-[var(--dim)]">
            {d.googleDocUrl ? <a href={d.googleDocUrl} target="_blank" rel="noreferrer" className="hover:text-[#EEE] underline decoration-[var(--line)]">{d.title}</a> : d.title}
            {d.must && <span className="ml-1 text-[var(--ember)]">must review</span>}
          </span>
        ))}
      </div>
      {note && <p className="mt-2 text-[11px] text-[var(--muted)]">{note}</p>}
    </div>
  );
}

/** The brand documents, in the order a client reads them. The Brand assets tab shows only these. */
export const BRAND_KINDS = ["icp", "brand_map", "offer", "storyboard", "knowledge_base", "communication_guidelines", "analysis"];

export default function DocumentsTab({ accountId, kinds }: { accountId: string; kinds?: string[] }) {
  const [docs, setDocs] = useState<Summary[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [doc, setDoc] = useState<Full | null>(null);
  const [draft, setDraft] = useState({ title: "", body: "" });
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [q, setQ] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/accounts/${accountId}/documents`);
    if (res.ok) setDocs(((await res.json()) as { documents: Summary[] }).documents);
  }, [accountId]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!openId) { setDoc(null); setVersions(null); return; }
    void (async () => {
      const res = await fetch(`/api/documents/${openId}`);
      if (!res.ok) return;
      const d = (await res.json()) as Full;
      setDoc(d);
      setDraft({ title: d.title, body: d.body });
      setVersions(null);
    })();
  }, [openId]);

  const dirty = doc !== null && (draft.title !== doc.title || draft.body !== doc.body);

  async function save() {
    if (!doc || !dirty || saving) return;
    setSaving(true); setErr(null);
    try {
      const res = await fetch(`/api/documents/${doc.id}`, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: draft.title, body: draft.body }),
      });
      if (!res.ok) { setErr(((await res.json()) as { error?: string }).error ?? "Save failed."); return; }
      const updated = (await res.json()) as Full;
      setDoc(updated); setDraft({ title: updated.title, body: updated.body });
      setVersions(null); // the version list just gained a row
      await load();
    } finally { setSaving(false); }
  }

  async function create(kind: string) {
    setErr(null);
    const res = await fetch(`/api/accounts/${accountId}/documents`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind, title: KIND_LABELS[kind] }),
    });
    if (!res.ok) { setErr(((await res.json()) as { error?: string }).error ?? "Could not create."); return; }
    const d = (await res.json()) as Full;
    setCreating(false);
    await load();
    setOpenId(d.id);
  }

  async function remove(id: string) {
    await fetch(`/api/documents/${id}`, { method: "DELETE" });
    if (openId === id) setOpenId(null);
    await load();
  }

  async function showVersions() {
    if (!doc) return;
    if (versions) { setVersions(null); return; }
    const res = await fetch(`/api/documents/${doc.id}/versions`);
    if (res.ok) setVersions(((await res.json()) as { versions: Version[] }).versions);
  }

  const grouped = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const rows = (docs ?? []).filter((d) => (!kinds || kinds.includes(d.kind)) && (!needle || d.title.toLowerCase().includes(needle) || d.kind.includes(needle)));
    const map = new Map<string, Summary[]>();
    for (const d of rows) map.set(d.kind, [...(map.get(d.kind) ?? []), d]);
    return [...map.entries()].sort((a, b) => KIND_ORDER.indexOf(a[0]) - KIND_ORDER.indexOf(b[0]));
  }, [docs, q, kinds]);

  if (!docs) return <p className="mt-8 text-sm text-[var(--faint)] pulse-soft">Loading…</p>;

  return (
    <>
    <ReviewPanel accountId={accountId} onPulled={async () => { await load(); if (openId) { const r = await fetch(`/api/documents/${openId}`); if (r.ok) { const d = (await r.json()) as Full; setDoc(d); setDraft({ title: d.title, body: d.body }); } } }} />
    <div className="mt-6 grid gap-6" style={{ gridTemplateColumns: "300px minmax(0,1fr)" }}>
      {/* ── list ── */}
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-[var(--faint)]" />
            <input
              value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter…"
              className="w-full rounded border border-[var(--line)] bg-[var(--panel-2)] py-1.5 pl-7 pr-2 text-xs text-[var(--muted)] outline-none focus:border-[var(--faint)]"
            />
          </div>
          <button
            onClick={() => setCreating((v) => !v)}
            className="flex items-center gap-1 rounded border border-[var(--line)] bg-[var(--panel-2)] px-2 py-1.5 text-xs text-[#AAA] hover:border-[var(--faint)]"
          >
            <Plus size={12} /> New
          </button>
        </div>

        {creating && (
          <div className="mt-2 max-h-64 overflow-y-auto rounded border border-[var(--line)] bg-[#111] p-1">
            {KIND_ORDER.map((k) => (
              <button key={k} onClick={() => void create(k)}
                className="block w-full rounded px-2 py-1 text-left text-xs text-[#AAA] hover:bg-[#1C1C1C] hover:text-[var(--muted)]">
                {KIND_LABELS[k]}
              </button>
            ))}
          </div>
        )}

        {err && <p className="mt-2 rounded border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-2 py-1.5 text-xs text-[#F59E0B]">{err}</p>}

        <div className="mt-3 space-y-4">
          {grouped.map(([kind, rows]) => (
            <div key={kind}>
              <p className="mb-1 text-[10px] uppercase tracking-wider text-[var(--faint)]">{KIND_LABELS[kind] ?? kind}</p>
              {rows.map((d) => (
                <button key={d.id} onClick={() => setOpenId(d.id)}
                  className={`group flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs ${
                    openId === d.id ? "bg-[#1C1C1C] text-[#EEE]" : "text-[var(--dim)] hover:bg-[var(--panel-2)] hover:text-[var(--muted)]"}`}>
                  <FileText size={12} className="shrink-0 text-[var(--faint)]" />
                  <span className="min-w-0 flex-1 truncate">{d.title}</span>
                  <span className="shrink-0 text-[10px] text-[var(--faint)]">v{d.version}</span>
                </button>
              ))}
            </div>
          ))}
          {!grouped.length && <p className="text-xs text-[var(--faint)]">No documents{q ? " match that filter" : " yet"}.</p>}
        </div>
      </div>

      {/* ── editor ── */}
      <div className="min-w-0">
        {!doc && <p className="mt-8 text-sm text-[var(--faint)]">Pick a document, or create one.</p>}
        {doc && (
          <>
            <div className="flex items-center gap-2">
              <input
                value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                className="min-w-0 flex-1 rounded border border-transparent bg-transparent px-1 py-1 text-sm text-[#EEE] outline-none hover:border-[var(--line)] focus:border-[var(--faint)]"
              />
              <button onClick={() => void showVersions()} title="Version history"
                className="flex items-center gap-1 rounded border border-[var(--line)] px-2 py-1 text-xs text-[#AAA] hover:border-[var(--faint)]">
                <History size={12} /> v{doc.version}
              </button>
              <button onClick={() => void save()} disabled={!dirty || saving}
                className={`flex items-center gap-1 rounded px-2 py-1 text-xs ${
                  dirty ? "border border-[var(--ember)]/40 text-[var(--ember)] hover:bg-[var(--blue)]/10" : "border border-[var(--line)] text-[var(--faint)]"}`}>
                <Save size={12} /> {saving ? "Saving…" : dirty ? "Save" : "Saved"}
              </button>
              <button onClick={() => download(draft.title, draft.body)} title="Download as .md"
                className="flex items-center gap-1 rounded border border-[var(--line)] px-2 py-1 text-xs text-[#AAA] hover:border-[var(--faint)]">
                <Download size={12} /> .md
              </button>
              <button onClick={() => void remove(doc.id)} title="Delete"
                className="rounded border border-[var(--line)] px-2 py-1 text-[var(--faint)] hover:border-[#F87171]/40 hover:text-[#F87171]">
                <Trash2 size={12} />
              </button>
            </div>

            {/* Where the mirrored file sits. Printed because knowing the vault still has it is
                most of what makes this feel like a move rather than a removal. */}
            <p className="mt-1 px-1 text-[10px] text-[var(--faint)]">
              {doc.vault_path ? <>mirrored to <span className="text-[var(--dim)]">{doc.vault_path}</span> · read-only there</>
                             : <>born in the hub · mirrored on the next run</>}
              {" · "}{doc.lang.toUpperCase()} · {doc.source.replace("_", " ")}
            </p>

            {versions && (
              <div className="mt-3 max-h-56 overflow-y-auto rounded border border-[var(--line)] bg-[#111]">
                <div className="flex items-center justify-between border-b border-[var(--line)] px-3 py-1.5">
                  <span className="text-[10px] uppercase tracking-wider text-[var(--faint)]">History</span>
                  <button onClick={() => setVersions(null)} className="text-[var(--faint)] hover:text-[var(--dim)]"><X size={12} /></button>
                </div>
                {!versions.length && <p className="px-3 py-2 text-xs text-[var(--faint)]">No earlier versions — this document has not been edited since it was imported.</p>}
                {versions.map((v) => (
                  <button key={v.id} onClick={() => setDraft({ title: v.title ?? draft.title, body: v.body })}
                    className="block w-full border-b border-[#1A1A1A] px-3 py-1.5 text-left text-xs text-[var(--dim)] last:border-0 hover:bg-[var(--panel-2)] hover:text-[var(--muted)]">
                    <span className="text-[var(--faint)]">v{v.version}</span> · {new Date(v.saved_at).toLocaleString()} · {v.body.length.toLocaleString()} chars
                    <span className="ml-2 text-[10px] text-[var(--faint)]">load into editor</span>
                  </button>
                ))}
              </div>
            )}

            <textarea
              value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })}
              spellCheck={false}
              className="mt-3 h-[calc(100vh-260px)] w-full resize-none rounded border border-[var(--line)] bg-[var(--panel-2)] p-3 font-mono text-xs leading-relaxed text-[var(--muted)] outline-none focus:border-[var(--faint)]"
            />
          </>
        )}
      </div>
    </div>
    </>
  );
}
