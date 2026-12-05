"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "@/components/content/ClientContext";
import { extractScript } from "@/components/content/GenerationContext";
import { useBackdropDismiss } from "@/lib/content/use-backdrop-dismiss";
import { fetchJson, fetchArray } from "@/lib/content/fetch-json";
import {
  Plus, X, FileText, Video, Loader2, GripVertical,
  Type, Sparkles, Save, Check, Copy, ExternalLink, Clapperboard, RefreshCw, CalendarCheck, ArrowRight, Pencil, Download
} from "lucide-react";
import { whenVisible } from "@/lib/content/when-visible";

const LENGTHS = [
  { value: "30s", label: "30s", sub: "~75 words"  },
  { value: "60s", label: "60s", sub: "~150 words" },
  { value: "90s", label: "90s", sub: "~225 words" },
] as const;

const CTAS = ["__none__", "Follow for more", "DM me", "Comment below", "Link in bio", "Book a call", "Save this"];

type Stage = "ideas" | "review" | "scripting" | "editing" | "scheduled" | "published";
type Format = "short-form" | "youtube" | "data-post" | "news-post" | "quote-post";

interface Card {
  id: string;
  account_id: string;
  title: string;
  stage: Stage;
  script_id: string | null;
  position: number;
  notes: string | null;
  created_at: string;
  client_status?: "pending" | "approved" | "changes_requested" | null;
  client_feedback?: string | null;
}

// The board only covers the content-creation funnel up to a recordable asset.
// Everything after Record (editing / scheduling / publishing) is owned by the
// dedicated Editing and Scheduler tabs — the single source of truth for those —
// so the board doesn't mirror them (a mirror always drifts). Cards still advance
// through editing/scheduled/published in the DB; they just leave the board once
// recorded and show up in those tabs. To bring a column back, re-add it here.
// Record  = stage "scripting" — the cards the client portal still shows. A card marked
//           "done" (in the portal or here) keeps sitting in Record with a "Recorded" badge,
//           because it's still in the client dashboard.
// Recorded = stage "editing", talking-head cards — Adam moves a card here once he's satisfied.
//           Leaving the scripting stage removes it from the client portal (which only serves
//           scripting cards). The stage check constraint allows "editing", and recorded
//           footage is exactly what's ready to edit.
// B-roll   = stage "editing", b-roll cards — same stage as Recorded, split out by card type so
//           recorded b-roll clips get their OWN reminder column to edit + publish, instead of
//           getting lost among the recorded talking-heads.
type ColKey = "ideas" | "review" | "record" | "recorded" | "broll";
type Column = { key: ColKey; label: string; color: string; accent: string; stage: Stage; brollFilter?: "only" | "exclude" };
const COLUMNS: Column[] = [
  { key: "ideas",    label: "Ideas",    color: "border-[#F59E0B]/30", accent: "#F59E0B", stage: "ideas" },
  { key: "review",   label: "Review",   color: "border-[var(--ember)]/30", accent: "var(--ember)", stage: "review" },
  { key: "record",   label: "Record",   color: "border-[#22C55E]/30", accent: "#22C55E", stage: "scripting" },
  { key: "recorded", label: "Recorded Talking-head", color: "border-[#A855F7]/30", accent: "#A855F7", stage: "editing", brollFilter: "exclude" },
  { key: "broll",    label: "Recorded B-roll",       color: "border-[#EC4899]/30", accent: "#EC4899", stage: "editing", brollFilter: "only" },
];
const isRecorded = (c: Card) => !!getMeta(c.notes).recorded;
const isScheduled = (c: Card) => !!getMeta(c.notes).scheduled;
const isBroll = (c: Card) => getMeta(c.notes).type === "b-roll";

const FORMATS: { value: Format; label: string; short: string }[] = [
  { value: "short-form",  label: "Short-Form Video", short: "Short-Form" },
  { value: "youtube",     label: "YouTube Script",   short: "YouTube"    },
  { value: "data-post",   label: "Data Post",        short: "Data"       },
  { value: "news-post",   label: "News Post",        short: "News"       },
  { value: "quote-post",  label: "Quote / Facts",    short: "Quote"      },
];

function isUrl(s: string | null | undefined) { return /^https?:\/\//i.test((s ?? "").trim()); }
function sourcePlatform(s: string) {
  if (/instagram\.com/i.test(s)) return "Instagram";
  if (/tiktok\.com/i.test(s)) return "TikTok";
  if (/youtube\.com|youtu\.be/i.test(s)) return "YouTube";
  if (isUrl(s)) return "URL";
  return null;
}
function getMeta(notes: string | null) {
  try { return JSON.parse(notes ?? "{}"); } catch { return {}; }
}

// A server-side generation marks notes.generating + generatingAt. If the dev server
// dies mid-run the flag is orphaned — without a staleness cutoff the card stayed
// "Generating…" forever: not clickable, not draggable, not deletable, DB-edit-only
// recovery. The route's maxDuration is 800s, so anything past 20 min (or a legacy
// flag with no timestamp) is provably dead and the card is handed back to the user.
const GENERATING_STALE_MS = 20 * 60 * 1000;
function generatingState(meta: Record<string, unknown>): "active" | "stale" | "none" {
  if (meta.generating !== true) return "none";
  const at = typeof meta.generatingAt === "string" ? Date.parse(meta.generatingAt) : NaN;
  return Number.isNaN(at) || Date.now() - at > GENERATING_STALE_MS ? "stale" : "active";
}


// ─── Card creation modal ──────────────────────────────────────────────────────

function CardModal({ stage, accountId, onSave, onClose }: {
  stage: Stage; accountId: string;
  onSave: (card: Card) => void; onClose: () => void;
}) {
  const [ideaType, setIdeaType] = useState<"talking-head"|"b-roll"|"ready-script">("talking-head");
  const [title, setTitle] = useState("");
  const [source, setSource] = useState("");
  const [script, setScript] = useState("");
  const [format, setFormat] = useState<Format>("short-form");
  const [length, setLength] = useState<"30s"|"60s"|"90s">("60s");
  const [cta, setCta] = useState("Follow for more");
  // B-roll fields — just the reference link + optional notes. Shots are planned in Review.
  const [inspirationLink, setInspirationLink] = useState("");
  const [brollNotes, setBrollNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const backdrop = useBackdropDismiss(onClose);
  useEffect(() => { titleRef.current?.focus(); }, []);

  // A finished script Adam just wants to record — skip Ideas/Review, drop it straight
  // into Record (the "scripting" stage) with a real scripts row attached. Nothing is generated.
  const [saveErr, setSaveErr] = useState<string | null>(null);

  async function saveReadyScript() {
    const text = script.trim();
    if (!text || saving) return;
    setSaving(true); setSaveErr(null);
    try {
      const firstSentence = text.match(/^[^.!?\n]+[.!?]?/)?.[0]?.trim() ?? "Ready script";
      const cardTitle = (title.trim() || firstSentence).slice(0, 80);
      // 1) Create the scripts row so it shows up in Scriptwriter and can be edited/copied
      const created = await fetchJson<{ id: string }>("/api/content/scripts", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ account_id: accountId, title: cardTitle, format, content: text }),
      });
      if (!created?.id) throw new Error("script wasn't created");
      // 2) Create the pipeline card directly in Record, with the script attached
      const notes = JSON.stringify({ type: "talking-head", source: "", sourceType: "text", format, length, cta, generatedScript: text });
      const card = await fetchJson<Card>("/api/content/pipeline", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ account_id: accountId, title: cardTitle, stage: "scripting", script_id: created.id, notes }),
      });
      if (!card?.id) throw new Error("card wasn't created");
      onSave(card);
    } catch (e) { setSaveErr(String(e instanceof Error ? e.message : e)); }
    finally { setSaving(false); }
  }

  async function save() {
    if (ideaType === "ready-script") return saveReadyScript();
    if (!title.trim() || saving) return;
    setSaving(true); setSaveErr(null);
    try {
      const notes = ideaType === "b-roll"
        // Store the reference link as source + sourceUrl so it's clickable everywhere AND the
        // Generate button can read the on-screen text off it. Shots are planned later in Review.
        ? { type: "b-roll", source: inspirationLink.trim(), sourceUrl: inspirationLink.trim(), inspirationLink: inspirationLink.trim(), sourceType: "url", brollNotes: brollNotes.trim(), format, length, cta }
        : { type: "talking-head", source: source.trim(), sourceType: isUrl(source) ? "url" : "text", format, length, cta };
      // Both types start where the card was created (Ideas by default) so b-roll can be generated first.
      const card = await fetchJson<Card>("/api/content/pipeline", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ account_id: accountId, title: title.trim(), stage, notes: JSON.stringify(notes) }),
      });
      // A failed insert used to push null into the board and crash the page.
      if (!card?.id) throw new Error("card wasn't created");
      onSave(card);
    } catch (e) { setSaveErr(String(e instanceof Error ? e.message : e)); }
    finally { setSaving(false); }
  }

  const platform = sourcePlatform(ideaType === "b-roll" ? inspirationLink : source);
  const isBroll = ideaType === "b-roll";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" {...backdrop}>
      <div className="w-full max-w-md rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-5 shadow-2xl fade-in" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-semibold text-[var(--text)]">New idea</h3>
          <button onClick={onClose} className="text-[var(--faint)] hover:text-[var(--text)] transition-colors"><X size={15} /></button>
        </div>
        <div className="space-y-3">
          {/* Idea type */}
          <div className="flex gap-1.5">
            {([["talking-head", "Talking head"], ["b-roll", "B-roll"], ["ready-script", "Ready script"]] as const).map(([t, label]) => (
              <button key={t} onClick={() => setIdeaType(t)}
                className={`flex-1 rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${ideaType === t ? "border-[var(--ember)] bg-[var(--blue)]/10 text-[var(--ember)]" : "border-[var(--line)] text-[var(--faint)] hover:text-[var(--muted)]"}`}>
                {label}
              </button>
            ))}
          </div>
          <div>
            <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">
              {ideaType === "ready-script" ? <>Title <span className="text-[var(--faint)] normal-case">(optional — first line if blank)</span></> : "Idea / Hook"}
            </label>
            <input ref={titleRef} value={title} onChange={e => setTitle(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter" && e.metaKey) save(); if (e.key === "Escape") onClose(); }}
              placeholder={ideaType === "ready-script" ? "Give it a name (optional)" : "What's the idea or hook?"}
              className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none" />
          </div>

          {ideaType === "ready-script" ? (
            <>
              {/* Finished script — pasted as-is, dropped straight into Record */}
              <div>
                <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">Script</label>
                <textarea value={script} onChange={e => setScript(e.target.value)}
                  placeholder="Paste your finished script here — it goes straight to Record, untouched."
                  rows={9} className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none resize-none leading-relaxed" />
              </div>
              <div>
                <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">Format</label>
                <div className="flex flex-wrap gap-1.5">
                  {FORMATS.map(f => (
                    <button key={f.value} onClick={() => setFormat(f.value)}
                      className={`rounded-md border px-2.5 py-1 text-[11px] transition-colors ${format === f.value ? "border-[var(--ember)] bg-[var(--blue)]/10 text-[var(--ember)]" : "border-[var(--line)] text-[var(--faint)] hover:text-[var(--muted)]"}`}>
                      {f.short}
                    </button>
                  ))}
                </div>
              </div>
            </>
          ) : isBroll ? (
            <>
              {/* Inspiration link */}
              <div>
                <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">
                  Inspiration link {platform && <span className="ml-1 text-[var(--ember)] normal-case">{platform} detected</span>}
                </label>
                <input value={inspirationLink} onChange={e => setInspirationLink(e.target.value)}
                  placeholder="Paste the reference b-roll reel URL (optional — kept for your reference)"
                  className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none" />
                <p className="mt-1.5 text-[10px] text-[var(--dim)]">Lands in Ideas. Hit Generate for the value caption, then write the on-screen text + plan shots in Review.</p>
              </div>
              {/* Notes */}
              <div>
                <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">Notes <span className="text-[var(--faint)] normal-case">(optional)</span></label>
                <textarea value={brollNotes} onChange={e => setBrollNotes(e.target.value)} rows={2}
                  placeholder="Anything else — angles, pacing, what made the original work…"
                  className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-[11px] text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none resize-none" />
              </div>
            </>
          ) : (
          <>
          <div>
            <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">
              Content source {platform && <span className="ml-1 text-[var(--ember)] normal-case">{platform} detected</span>}
            </label>
            <textarea value={source} onChange={e => setSource(e.target.value)}
              placeholder="Paste an Instagram / YouTube / TikTok URL, or dump notes here…"
              rows={4} className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none resize-none" />
          </div>
          <div>
            <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">Format</label>
            <div className="flex flex-wrap gap-1.5">
              {FORMATS.map(f => (
                <button key={f.value} onClick={() => setFormat(f.value)}
                  className={`rounded-md border px-2.5 py-1 text-[11px] transition-colors ${format === f.value ? "border-[var(--ember)] bg-[var(--blue)]/10 text-[var(--ember)]" : "border-[var(--line)] text-[var(--faint)] hover:text-[var(--muted)]"}`}>
                  {f.short}
                </button>
              ))}
            </div>
          </div>
          {(format === "short-form" || format === "youtube") && (
            <div>
              <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">Length</label>
              <div className="flex gap-1.5">
                {LENGTHS.map(l => (
                  <button key={l.value} onClick={() => setLength(l.value)}
                    className={`rounded-md border px-2.5 py-1 text-[11px] transition-colors text-left ${length === l.value ? "border-[var(--ember)] bg-[var(--blue)]/10 text-[var(--ember)]" : "border-[var(--line)] text-[var(--faint)] hover:text-[var(--muted)]"}`}>
                    {l.label}<span className="block text-[9px] opacity-60">{l.sub}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          <div>
            <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">CTA</label>
            <div className="flex flex-wrap gap-1.5">
              {CTAS.map(c => (
                <button key={c} onClick={() => setCta(c)}
                  className={`rounded-md border px-2.5 py-1 text-[11px] transition-colors ${cta === c ? "border-[var(--ember)] bg-[var(--blue)]/10 text-[var(--ember)]" : "border-[var(--line)] text-[var(--faint)] hover:text-[var(--muted)]"}`}>
                  {c === "__none__" ? "No CTA" : c}
                </button>
              ))}
            </div>
          </div>
          </>
          )}
        </div>
        {saveErr && <p className="mt-3 text-[11px] text-[#EF4444]">Couldn&apos;t save: {saveErr}</p>}
        <div className="flex gap-2 mt-5">
          <button onClick={save} disabled={saving || (ideaType === "ready-script" ? !script.trim() : !title.trim())}
            className="flex-1 flex items-center justify-center gap-1.5 rounded-lg bg-[var(--blue)] py-2 text-sm font-medium text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] disabled:opacity-40 transition-colors">
            {saving ? <Loader2 size={13} className="animate-spin" /> : ideaType === "ready-script" ? <Video size={13} /> : <Plus size={13} />} {ideaType === "ready-script" ? "Add to Record" : "Add to pipeline"}
          </button>
          <button onClick={onClose} className="rounded-lg border border-[var(--line)] px-4 py-2 text-sm text-[var(--faint)] hover:text-[var(--text)] transition-colors">Cancel</button>
        </div>
      </div>
    </div>
  );
}

// ─── Discard-changes confirmation ──────────────────────────────────────────────

function ConfirmDelete({ title, onCancel, onDelete }: { title: string; onCancel: () => void; onDelete: () => void }) {
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 backdrop-blur-sm" onClick={onCancel}>
      <div className="w-full max-w-sm rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-5 shadow-2xl fade-in" onClick={e => e.stopPropagation()}>
        <p className="text-sm font-semibold text-[var(--text)]">Delete this card?</p>
        <p className="text-xs text-[var(--dim)] mt-2 leading-relaxed">
          &ldquo;<span className="text-[var(--muted)]">{title}</span>&rdquo; will be removed for good. This can&apos;t be undone.
        </p>
        <div className="flex gap-2 mt-5">
          <button onClick={onCancel}
            className="flex-1 rounded-lg bg-[var(--blue)] py-2 text-sm font-medium text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] transition-colors">
            Keep it
          </button>
          <button onClick={onDelete}
            className="rounded-lg border border-[#EF4444]/40 px-4 py-2 text-sm text-[#EF4444] hover:bg-[#EF4444]/10 transition-colors">
            Delete
          </button>
        </div>
      </div>
    </div>
  );
}

function ConfirmDiscard({ onKeepEditing, onDiscard }: { onKeepEditing: () => void; onDiscard: () => void }) {
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 backdrop-blur-sm" onClick={onKeepEditing}>
      <div className="w-full max-w-sm rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-5 shadow-2xl fade-in" onClick={e => e.stopPropagation()}>
        <p className="text-sm font-semibold text-[var(--text)]">Discard your changes?</p>
        <p className="text-xs text-[var(--dim)] mt-2 leading-relaxed">
          You have unsaved changes. If you close now, they&apos;ll be lost and you&apos;ll have to redo them.
        </p>
        <div className="flex gap-2 mt-5">
          <button onClick={onKeepEditing}
            className="flex-1 rounded-lg bg-[var(--blue)] py-2 text-sm font-medium text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] transition-colors">
            Keep editing
          </button>
          <button onClick={onDiscard}
            className="rounded-lg border border-[#EF4444]/40 px-4 py-2 text-sm text-[#EF4444] hover:bg-[#EF4444]/10 transition-colors">
            Discard &amp; close
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Review editor modal ───────────────────────────────────────────────────────

// Per-source accent for hook tags (own / competitor / format / generated).
const HOOK_SOURCE_COLOR: Record<string, string> = {
  own: "var(--ember)", competitor: "#A855F7", format: "#F59E0B", generated: "#22C55E",
};

function ReviewModal({ card, accountId, clientName, onSave, onClose }: {
  card: Card; accountId: string; clientName: string; onSave: (card: Card, content: string) => void; onClose: () => void;
}) {
  const meta = getMeta(card.notes);
  // Apply extractScript to clean the raw output before showing
  const initial = useRef(extractScript(meta.generatedScript ?? ""));
  const [content, setContent] = useState(() => initial.current);
  const [showNotes, setShowNotes] = useState(true);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const dirty = content !== initial.current;
  function attemptClose() { if (dirty) setConfirmDiscard(true); else onClose(); }
  const backdrop = useBackdropDismiss(attemptClose);

  // Hooks ranked for THIS video (best-fit first) — click one to swap the opening line in place.
  const [candidates, setCandidates] = useState<{ text: string; source: string }[]>([]);
  const [hookOutput, setHookOutput] = useState("");
  const [scoringHook, setScoringHook] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch("/api/content/hooks/match", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ account_id: accountId, client_name: clientName, source: meta.source || card.title }),
    }).then(r => r.json()).then(r => {
      if (alive && Array.isArray(r)) setCandidates(r.slice(0, 8).map((h: { text: string; source: string }) => ({ text: h.text, source: h.source })));
    }).catch(() => {});
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function swapHook(text: string) {
    setContent(prev => {
      const lines = prev.split("\n");
      const i = lines.findIndex(l => l.trim().length > 0);
      if (i === -1) return `${text}\n\n${prev}`;
      lines[i] = text;
      return lines.join("\n");
    });
  }

  async function scoreHook() {
    const firstLines = content.trim().split("\n").slice(0, 3).join(" ").slice(0, 200);
    if (!firstLines) return;
    setScoringHook(true); setHookOutput("");
    try {
      const res = await fetch("/api/content/agent/run", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ skill: "hook-engine", clientName, source: firstLines }),
      });
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      let buf = ""; let full = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n"); buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          try { const chunk = JSON.parse(line.slice(6)) as { type: string; text: string }; if (chunk.type === "output") { full += chunk.text; setHookOutput(full); } } catch {}
        }
      }
      if (!full.trim()) setHookOutput("Hook scoring returned nothing — try again.");
    } catch (e) {
      // Without this, a network failure was an unhandled rejection and the button just
      // silently flipped back with no output at all.
      setHookOutput(`Couldn't score the hook: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setScoringHook(false); }
  }

  // The actual save (scripts row + card move) runs at the board level so this popup
  // can close INSTANTLY — the card shows "Saving…" in the pipeline while it lands.
  function saveAndMove() {
    if (!content.trim()) return;
    onSave(card, content);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-6 bg-black/70 backdrop-blur-sm" {...backdrop}>
      <div className="w-full max-w-3xl h-[90vh] flex flex-col rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] shadow-2xl fade-in" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--panel-2)] flex-shrink-0">
          <div>
            <p className="text-xs font-semibold text-[var(--text)] truncate max-w-[400px]">{card.title}</p>
            {/* Same top as every other card: format + the ONE clickable link to the original. */}
            <p className="text-[10px] text-[var(--faint)] mt-0.5 flex items-center gap-1.5 flex-wrap">
              <span>Review · {FORMATS.find(f => f.value === meta.format)?.label ?? meta.format}</span>
              {(meta.sourceUrl || meta.inspirationLink || (isUrl(meta.source) ? meta.source : "")) && (
                <a href={meta.sourceUrl || meta.inspirationLink || meta.source} target="_blank" rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 text-[var(--ember)] hover:underline">
                  <ExternalLink size={9} /> Original
                </a>
              )}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button onClick={scoreHook} disabled={scoringHook}
              className="flex items-center gap-1 text-[11px] text-[#F59E0B] hover:text-[#fbbf24] transition-colors disabled:opacity-40">
              {scoringHook ? <Loader2 size={10} className="animate-spin" /> : "⚡"}
              {scoringHook ? "Scoring…" : "Score hook"}
            </button>
            <button onClick={attemptClose} className="text-[var(--faint)] hover:text-[var(--text)] transition-colors"><X size={15} /></button>
          </div>
        </div>
        {/* Context coverage — confirmation the script pulled the brand assets (short-form skill) */}
        {meta.contextManifest && (() => {
          const M = meta.contextManifest as Record<string, boolean>;
          const items: [string, boolean][] = [
            ["Brand Map", !!M.brandMap], ["ICP", !!M.icp], ["Knowledge Base", !!M.knowledgeBase],
            ["Story", !!M.story], ["Comms", !!M.comms], ["Blacklist", !!M.blacklist], ["Offers", !!M.offers],
          ];
          const missing = items.filter(([, ok]) => !ok).map(([l]) => l);
          return (
            <div className="px-5 pt-2.5 pb-2 border-b border-[var(--panel-2)] flex-shrink-0">
              <p className="text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">Context grabbed</p>
              <div className="flex flex-wrap gap-1.5">
                {items.map(([label, ok]) => (
                  <span key={label} className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${ok ? "bg-[#22C55E]/10 text-[#4ADE80] border border-[#22C55E]/25" : "bg-[#EF4444]/10 text-[#FCA5A5] border border-[#EF4444]/30"}`}>
                    {ok ? <Check size={9} /> : <X size={9} />} {label}
                  </span>
                ))}
              </div>
              {missing.length > 0 && (
                <p className="mt-1.5 text-[10px] text-[#FCA5A5]">⚠ Missing for this client: {missing.join(", ")} — add to their _context folder.</p>
              )}
              {typeof meta.contextReport === "string" && meta.contextReport.trim() && (
                <p className="mt-1.5 text-[10px] text-[var(--dim)] leading-snug"><span className="text-[var(--faint)]">Drew from:</span> {meta.contextReport}</p>
              )}
            </div>
          );
        })()}
        {/* Your original notes — keep the good phrases while editing the script. A bare reel
            URL is NOT shown here: it's already the clickable link at the top of the modal. */}
        {meta.source?.trim() && !isUrl(meta.source) && (
          <div className="px-5 pt-2.5 pb-2 border-b border-[var(--panel-2)] flex-shrink-0">
            <button onClick={() => setShowNotes(s => !s)} className="flex items-center gap-1.5 text-[10px] text-[var(--faint)] uppercase tracking-wider hover:text-[var(--dim)] transition-colors">
              <span className={`inline-block transition-transform ${showNotes ? "rotate-90" : ""}`}>›</span> Your notes
            </button>
            {showNotes && (
              <div className="mt-1.5 max-h-28 overflow-y-auto rounded-lg border border-[var(--panel-2)] bg-[var(--bg)] px-3 py-2 text-[11px] text-[var(--dim)] leading-relaxed whitespace-pre-wrap">
                {meta.source}
              </div>
            )}
          </div>
        )}
        {/* Full-height editor, no border/outline */}
        <textarea value={content} onChange={e => setContent(e.target.value)} autoFocus
          className="flex-1 min-h-0 w-full bg-transparent px-6 py-5 text-sm text-[var(--muted)] leading-loose resize-none font-sans outline-none border-none"
          style={{ outline: "none", boxShadow: "none" }} />

        {/* Hooks matched to THIS video — click to swap the opening line (no regen) */}
        {candidates.length > 0 && (
          <div className="border-t border-[var(--panel-2)] flex-shrink-0">
            <div className="px-5 py-2 flex items-center gap-2">
              <p className="text-[10px] text-[#22C55E] uppercase tracking-wider">Hooks matched to this video</p>
              <p className="text-[9px] text-[var(--faint)]">click one to swap the opening line</p>
            </div>
            <div className="px-5 pb-3 flex flex-col gap-1.5 max-h-40 overflow-y-auto">
              {candidates.map((h, i) => (
                <button key={i} onClick={() => swapHook(h.text)}
                  className="group flex items-start gap-2 text-left rounded-lg border border-[var(--panel-2)] bg-[var(--panel-2)] px-3 py-2 hover:border-[#22C55E]/40 transition-colors">
                  <span className="text-[8px] uppercase tracking-wider px-1.5 py-0.5 rounded flex-shrink-0 mt-0.5"
                    style={{ color: HOOK_SOURCE_COLOR[h.source] ?? "var(--dim)", background: `${HOOK_SOURCE_COLOR[h.source] ?? "var(--dim)"}1A` }}>
                    {h.source}
                  </span>
                  <span className="text-[11px] text-[var(--muted)] leading-snug group-hover:text-[#eee]">{h.text}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Hook score output */}
        {hookOutput && (
          <div className="border-t border-[var(--panel-2)] flex-shrink-0 max-h-40 overflow-y-auto">
            <div className="px-5 py-2 bg-[#F59E0B]/5 border-b border-[#F59E0B]/10">
              <p className="text-[10px] text-[#F59E0B] uppercase tracking-wider">⚡ Hook score</p>
            </div>
            <pre className="px-5 py-3 text-xs text-[var(--muted)] whitespace-pre-wrap font-sans leading-relaxed">{hookOutput}</pre>
          </div>
        )}

        <div className="px-5 pb-5 flex-shrink-0 border-t border-[var(--panel-2)] pt-4">
          <div className="flex gap-2">
            <button onClick={saveAndMove} disabled={!content.trim()}
              className="flex-1 flex items-center justify-center gap-2 rounded-lg bg-[var(--blue)] py-2.5 text-sm font-medium text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] disabled:opacity-40 transition-colors">
              <Save size={13} /> Save & move to Scripted
            </button>
            <button onClick={attemptClose} className="rounded-lg border border-[var(--line)] px-4 py-2 text-sm text-[var(--faint)] hover:text-[var(--text)] transition-colors">Close</button>
          </div>
        </div>
      </div>
      {confirmDiscard && <ConfirmDiscard onKeepEditing={() => setConfirmDiscard(false)} onDiscard={onClose} />}
    </div>
  );
}


function cleanScript(raw: string): string {
  let text = raw;
  text = text.replace(/<script_development>[\s\S]*?<\/script_development>/gi, "");
  const dashIdx = text.lastIndexOf("\n---");
  if (dashIdx !== -1) text = text.slice(0, dashIdx);
  text = text.replace(/^\*{0,2}SCRIPT\*{0,2}\s*\(.*?\)\s*$/gim, "");
  text = text.replace(/^\(Input Source:.*?\)\s*$/gim, "");
  text = text.replace(/^-{3,}\s*/gm, "");
  return text.trim();
}

// ─── Card detail modal ────────────────────────────────────────────────────────

function CardDetailModal({ card, onGenerate, onUpdate, onError, trackSave, resolvePosition, onClose }: {
  card: Card;
  onGenerate: (card: Card, notesOverride?: string) => void;
  onUpdate: (card: Card) => void;
  onError: (msg: string) => void;
  /** Shields this card from background-poll clobber while a write is in flight; call the returned fn when it lands. */
  trackSave: (cardId: string) => () => void;
  resolvePosition: (stage: Stage, broll: boolean) => number;
  onClose: () => void;
}) {
  const meta = getMeta(card.notes);
  const isIdea = card.stage === "ideas";
  const isBrollCard = meta.type === "b-roll";
  // Stage-based: the card has advanced past Ideas. But a card DRAGGED past Ideas without
  // ever generating has no script_id — so `hasRealScript` (content-based) drives whether we
  // show the finished-script view vs. the normal editable idea form. This is what stops a
  // skipped card from opening as a broken "No script content found" pane in Record/Recorded —
  // every not-yet-generated card looks the same wherever Adam drags it.
  const hasScript = ["scripting", "editing", "scheduled", "published"].includes(card.stage);
  const hasRealScript = hasScript && !!card.script_id;
  // True until the card has produced its output (a real script or b-roll on-screen text).
  // Such a card shows the editable idea form + a Generate button in ANY column, so a card
  // Adam drags forward and skips generating on still looks/behaves like a fresh idea.
  const hasBrollOutput = (meta.brollOutput?.blocks?.length ?? 0) > 0 || !!meta.brollOutput?.caption;
  const notGenerated = !hasRealScript && !hasBrollOutput;

  // B-roll state
  const [inspirationLink] = useState(meta.inspirationLink ?? "");
  const [checklist, setChecklist] = useState<{ text: string; done: boolean }[]>(meta.checklist ?? []);
  const [newShot, setNewShot] = useState("");
  const [brollNotes, setBrollNotes] = useState(meta.brollNotes ?? "");

  const [source, setSource] = useState(meta.source ?? "");
  const [sourceType, setSourceType] = useState<"url"|"text"|"topic">(meta.sourceType ?? "url");
  const [format, setFormat] = useState<Format>(meta.format ?? "short-form");
  const [length, setLength] = useState<"30s"|"60s"|"90s">(meta.length ?? "60s");
  // Format-specific inputs (ported from Scriptwriter): stat=data-post, angle=news-post, attribution=quote-post.
  const [stat, setStat] = useState(meta.stat ?? "");
  const [angle, setAngle] = useState(meta.angle ?? "");
  const [attribution, setAttribution] = useState(meta.attribution ?? "");
  // CTA: stored as the effective string in notes ("" = none, a label, or a custom line). Map back to
  // the button state on load so a custom CTA re-opens in the Custom… field.
  const savedCta: string = meta.cta ?? "Follow for more";
  const [cta, setCta] = useState(savedCta === "" ? "__none__" : (CTAS.includes(savedCta) ? savedCta : "__custom__"));
  const [customCta, setCustomCta] = useState(CTAS.includes(savedCta) || savedCta === "" ? "" : savedCta);
  const effectiveCta = cta === "__custom__" ? customCta.trim() : cta === "__none__" ? "" : cta;
  const [scriptContent, setScriptContent] = useState<string | null>(null);
  const [loadingScript, setLoadingScript] = useState(false);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editingScript, setEditingScript] = useState(false);
  const [savedScript, setSavedScript] = useState(false);
  const [savedNotes, setSavedNotes] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const initialScript = useRef<string | null>(null);

  // Viral-modelled idea: deconstruction carried from Research + generated shot list
  const sourceAnalysis: string = meta.sourceAnalysis ?? "";
  const conceptBrief: string = meta.conceptBrief ?? "";
  const sourceUrl: string = meta.sourceUrl ?? (isUrl(meta.source) ? meta.source : "");
  const [shotList, setShotList] = useState<{ text: string; done: boolean }[]>(meta.shotList ?? []);
  const [editingShotIdx, setEditingShotIdx] = useState<number | null>(null); // which shot row is open for editing
  const [genShots, setGenShots] = useState(false);
  const [showBreakdown, setShowBreakdown] = useState(false);

  // Video type — talking-head (spoken script) vs b-roll (on-screen text + caption).
  // Reactive so toggling on an Ideas card switches the panel + the Generate button live.
  const [videoType, setVideoType] = useState<"talking-head"|"b-roll">(meta.type === "b-roll" ? "b-roll" : "talking-head");
  const isBroll = videoType === "b-roll";
  // B-roll on-screen text (editable): { blocks:[{index,text}], caption }. Adam writes the
  // on-screen text by hand — seed one empty block so there's always a box to type into.
  const [brollBlocks, setBrollBlocks] = useState<{ index: number; text: string }[]>(
    meta.brollOutput?.blocks?.length ? meta.brollOutput.blocks : [{ index: 0, text: "" }]
  );
  const [brollCaption, setBrollCaption] = useState<string>(meta.brollOutput?.caption ?? "");
  const [copiedField, setCopiedField] = useState<string | null>(null);
  function copyField(text: string, key: string) {
    navigator.clipboard.writeText(text);
    setCopiedField(key);
    setTimeout(() => setCopiedField(null), 1500);
  }
  // The reference reel link Adam pasted in Ideas — for grabbing the footage to edit as b-roll.
  const reelUrl: string = meta.sourceUrl || meta.inspirationLink || (isUrl(meta.source) ? meta.source : "");
  // Copy the reel link and open SnapInsta so Adam just pastes to download the footage.
  function openSnapInsta() {
    navigator.clipboard.writeText(reelUrl);
    setCopiedField("snap");
    window.open("https://snapinsta.to/en42", "_blank", "noopener,noreferrer");
    setTimeout(() => setCopiedField(null), 2000);
  }

  // Persist a video-type switch immediately so it sticks even if Adam closes without generating.
  // ONLY the type key is written (server merges) — persisting the whole form here silently
  // saved edits the discard prompt later claimed were thrown away.
  function persistVideoType(t: "talking-head"|"b-roll") {
    setVideoType(t);
    onUpdate({ ...card, notes: JSON.stringify({ ...meta, type: t }) });
    const end = trackSave(card.id);
    void fetchJson("/api/content/pipeline", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: card.id, notes: JSON.stringify({ type: t }) }),
    }).catch((e) => onError(`Couldn't save the video-type switch for "${card.title}": ${e instanceof Error ? e.message : String(e)}`))
      .finally(end);
  }

  // The current on-screen text + shots as clean note keys. Empty rows are dropped so a
  // seeded-but-untouched block never persists as junk.
  function brollChanges() {
    const blocks = brollBlocks.map(b => b.text.trim()).filter(Boolean).map((text, index) => ({ index, text }));
    const cleanShots = shotList.map(s => ({ text: s.text.trim(), done: s.done })).filter(s => s.text);
    return { brollOutput: { blocks, caption: brollCaption }, shotList: cleanShots };
  }

  // Persist on-screen text + caption + shots (and optionally advance the stage) in ONE write.
  // IMPORTANT: the PATCH body carries ONLY the changed keys (never a spread of the stale `meta`
  // snapshot) — the API merges them over the row's CURRENT notes, so a save can't clobber a key
  // written elsewhere (this was wiping shots). There's no manual Save button: edits are saved
  // on close and on "Move to…", so nothing is ever lost.
  //
  // The board updates and the popup closes INSTANTLY — the PATCH lands in the background.
  // If it fails, the card snaps back and a toast explains why.
  function persistBroll(stage?: Stage) {
    const changes = brollChanges();
    // When advancing the stage, also set the landing position (b-roll → bottom of its column).
    const move = stage ? { stage, position: resolvePosition(stage, isBrollCard) } : {};
    onUpdate({ ...card, notes: JSON.stringify({ ...meta, ...changes }), ...move });
    const end = trackSave(card.id);
    void fetchJson("/api/content/pipeline", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: card.id, notes: JSON.stringify(changes), ...move }),
    }).catch((e) => {
      onUpdate(card); // snap back to the pre-save card
      onError(`Couldn't save "${card.title}": ${e instanceof Error ? e.message : String(e)}`);
    }).finally(end);
  }

  // Advance a b-roll card to the next board column (review → Record, Record → B-roll),
  // saving the on-screen text + caption + shots in the same write so nothing is lost.
  function moveToStage(stage: Stage) {
    persistBroll(stage);
    onClose();
  }

  // Save any edits, then close — the reason no explicit Save button is needed.
  function saveBrollAndClose() {
    persistBroll();
    onClose();
  }

  function persistShots(next: { text: string; done: boolean }[]) {
    setShotList(next);
    onUpdate({ ...card, notes: JSON.stringify({ ...meta, shotList: next }) });
    const end = trackSave(card.id);
    // Only the shotList key — merged server-side, so it never overwrites the caption/blocks.
    void fetchJson("/api/content/pipeline", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: card.id, notes: JSON.stringify({ shotList: next }) }),
    }).catch((e) => onError(`Couldn't save shots for "${card.title}": ${e instanceof Error ? e.message : String(e)}`))
      .finally(end);
  }

  // Commit a shot row (Enter or the Save button): trim it, drop it if empty, close the editor,
  // and persist — so a committed shot becomes a clean checkbox row, saved just like before.
  function commitShot(i: number) {
    const next = shotList
      .map((s, j) => (j === i ? { ...s, text: s.text.trim() } : s))
      .filter((s, j) => j !== i || s.text.length > 0);
    setEditingShotIdx(null);
    void persistShots(next);
  }

  // Add a new empty shot and drop straight into editing it (the textarea autofocuses).
  function addShot() {
    setEditingShotIdx(shotList.length);
    setShotList(prev => [...prev, { text: "", done: false }]);
  }

  async function generateShotList() {
    setGenShots(true);
    try {
      const j = await fetchJson<{ shotList?: { text: string; done: boolean }[] }>("/api/content/pipeline/shotlist", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ cardId: card.id }),
      });
      if (j.shotList) {
        setShotList(j.shotList);
        onUpdate({ ...card, notes: JSON.stringify({ ...meta, shotList: j.shotList }) });
      }
    } catch (e) {
      // A 500 ({error:"empty shot list"} is a real response) used to just stop the
      // spinner with zero feedback.
      onError(`Couldn't generate the shot list: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setGenShots(false); }
  }

  // Baseline of the saved idea fields — set on mount, updated on save, so closing only
  // warns about UNSAVED edits (and "Save notes" clears the warning).
  const baseline = useRef({
    source: meta.source ?? "", sourceType: meta.sourceType ?? "url",
    format: meta.format ?? "short-form", length: meta.length ?? "60s", cta: savedCta,
    stat: meta.stat ?? "", angle: meta.angle ?? "", attribution: meta.attribution ?? "", brollNotes: meta.brollNotes ?? "",
  });
  const ideaDirty = !hasRealScript && (
    source !== baseline.current.source || sourceType !== baseline.current.sourceType ||
    format !== baseline.current.format || length !== baseline.current.length ||
    effectiveCta !== baseline.current.cta ||
    stat !== baseline.current.stat || angle !== baseline.current.angle || attribution !== baseline.current.attribution ||
    brollNotes !== baseline.current.brollNotes
  );
  const scriptDirty = editingScript && scriptContent !== null && initialScript.current !== null && scriptContent !== initialScript.current;
  const dirty = ideaDirty || scriptDirty;
  function attemptClose() {
    if (hasBrollOutput) { void saveBrollAndClose(); return; } // b-roll auto-saves; no discard prompt
    if (dirty) setConfirmDiscard(true); else onClose();
  }
  const backdrop = useBackdropDismiss(attemptClose);

  async function saveScriptEdit() {
    if (!card.script_id || scriptContent === null) return;
    setSaving(true);
    try {
      // fetchJson (not raw fetch): a 4xx/5xx used to still flash "Saved" and close the
      // editor while the edit never landed. On failure, stay in the editor.
      await fetchJson("/api/content/scripts", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: card.script_id, account_id: card.account_id, title: card.title, format: meta.format ?? "short-form", content: scriptContent }),
      });
      initialScript.current = scriptContent;
      setSavedScript(true);
      setEditingScript(false);
      setTimeout(() => setSavedScript(false), 2000);
    } catch (e) {
      onError(`Couldn't save the script edit: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setSaving(false); }
  }

  // Load script text for scripted+ cards
  useEffect(() => {
    if (!hasScript || !card.script_id || isBrollCard) return;
    setLoadingScript(true);
    fetch(`/api/content/scripts/${card.script_id}`)
      .then(r => r.json())
      .then(s => { const c = cleanScript(s.content ?? ""); initialScript.current = c; setScriptContent(c); })
      .catch(() => setScriptContent(""))
      .finally(() => setLoadingScript(false));
  }, [card.script_id, hasScript]);

  // The card's notes serialized from the CURRENT form state. Shared by the Save-notes button
  // and the Generate button so generation always runs on exactly what's on screen.
  function buildNotes(): string {
    return (isBrollCard && !isIdea)
      ? JSON.stringify({ ...meta, inspirationLink, checklist, brollNotes })
      : JSON.stringify({ ...meta, source, sourceType, format, length, cta: effectiveCta, stat, angle, attribution, type: videoType, ...(isBroll ? { brollNotes } : {}) });
  }

  // Optimistic: the board and the dirty-baseline update INSTANTLY (with a brief "Saved"
  // flash); the PATCH lands in the background. On failure the baseline is restored (so the
  // unsaved-changes warning comes back) and a toast explains why.
  function saveNotes() {
    const updatedNotes = buildNotes();
    const prevBaseline = { ...baseline.current };
    baseline.current = { source, sourceType, format, length, cta: effectiveCta, stat, angle, attribution, brollNotes }; // clears the unsaved-changes warning
    setSavedNotes(true);
    setTimeout(() => setSavedNotes(false), 1500);

    // B-roll in Record: once every shot is ticked off, auto-advance to Editing (same write)
    const advance = isBrollCard && checklist.length > 0 && checklist.every(s => s.done) && card.stage === "scripting";
    onUpdate({ ...card, notes: updatedNotes, ...(advance ? { stage: "editing" as Stage } : {}) });
    if (advance) onClose();

    const end = trackSave(card.id);
    void fetchJson("/api/content/pipeline", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: card.id, notes: updatedNotes, ...(advance ? { stage: "editing" } : {}) }),
    }).catch((e) => {
      baseline.current = prevBaseline;
      if (advance) onUpdate(card); // snap the card back to Record
      onError(`Couldn't save notes for "${card.title}": ${e instanceof Error ? e.message : String(e)}`);
    }).finally(end);
  }

  function copy() {
    const text = scriptContent ?? source;
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-6 bg-black/70 backdrop-blur-sm" {...backdrop}>
      <div className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] shadow-2xl fade-in" onClick={e => e.stopPropagation()}>
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--panel-2)] flex-shrink-0">
          <div>
            <p className="text-sm font-semibold text-[var(--text)]">{card.title}</p>
            <p className="text-[10px] text-[var(--faint)] mt-0.5 flex items-center gap-1.5 flex-wrap">
              <span className={`inline-flex items-center gap-0.5 ${isBroll ? "text-[#A855F7]" : "text-[var(--ember)]"}`}>
                {isBroll ? <Clapperboard size={9} /> : <Video size={9} />} {isBroll ? "B-roll" : "Talking-head"}
              </span>
              <span className="capitalize">· {card.stage}{!isBroll && meta.format ? ` · ${meta.format}` : ""}</span>
              {(meta.sourceUrl || meta.inspirationLink || (isUrl(meta.source) ? meta.source : "")) && (
                <a href={meta.sourceUrl || meta.inspirationLink || meta.source} target="_blank" rel="noopener noreferrer"
                  className={`inline-flex items-center gap-0.5 hover:underline ${isBroll ? "text-[#A855F7]" : "text-[var(--ember)]"}`}>
                  <ExternalLink size={9} /> Original
                </a>
              )}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {hasRealScript && scriptContent !== null && (
              editingScript ? (
                <button onClick={saveScriptEdit} disabled={saving}
                  className="flex items-center gap-1.5 rounded-full bg-[var(--blue)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] transition-colors">
                  {saving ? <Loader2 size={11} className="animate-spin" /> : <Save size={11} />} Save
                </button>
              ) : (
                <button onClick={() => setEditingScript(true)}
                  className="flex items-center gap-1.5 rounded-md border border-[var(--line)] px-2.5 py-1 text-[11px] text-[var(--dim)] hover:text-[var(--text)] transition-colors">
                  {savedScript ? <><Check size={11} className="text-[#22C55E]" /> Saved</> : <>✎ Edit</>}
                </button>
              )
            )}
            {(hasScript || source) && !editingScript && (
              <button onClick={copy} className="flex items-center gap-1.5 rounded-md border border-[var(--line)] px-2.5 py-1 text-[11px] text-[var(--dim)] hover:text-[var(--text)] transition-colors">
                {copied ? <><Check size={11} className="text-[#22C55E]" /> Copied</> : <><Copy size={11} /> Copy</>}
              </button>
            )}
            <button onClick={attemptClose} className="text-[var(--faint)] hover:text-[var(--text)] transition-colors"><X size={15} /></button>
          </div>
        </div>

        {/* Content */}
        <div className="flex-1 min-h-0 overflow-y-auto">
          {(hasRealScript && !isBrollCard) ? (
            // Scripted+ cards: show script content
            loadingScript ? (
              <div className="flex items-center justify-center h-32">
                <Loader2 size={16} className="animate-spin text-[var(--faint)]" />
              </div>
            ) : editingScript ? (
              <textarea value={scriptContent ?? ""} onChange={e => setScriptContent(e.target.value)} autoFocus
                className="w-full h-full min-h-[50vh] bg-transparent px-5 py-5 text-sm text-[var(--muted)] leading-loose resize-none font-sans outline-none border-none"
                style={{ outline: "none", boxShadow: "none" }} />
            ) : (
              <pre className="px-5 py-5 text-sm text-[var(--muted)] leading-loose whitespace-pre-wrap font-sans">
                {scriptContent || "No script content found."}
              </pre>
            )
          ) : hasBrollOutput ? (
            // B-roll: hand-written on-screen text blocks + value caption + shot plan
            <div className="p-5 space-y-4">
              {/* Reference reel — ONLY in the editing (Recorded / B-roll) stage, where Adam actually
                  downloads the footage. In Review + Record the link already sits at the top of the
                  modal (the "Original" link), and SnapInsta isn't needed until it's time to edit. */}
              {reelUrl && card.stage === "editing" && (
                <div className="rounded-lg border border-[var(--panel-2)] bg-[var(--panel-2)] px-3 py-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1">Reference reel</p>
                      <a href={reelUrl} target="_blank" rel="noopener noreferrer" className="text-[11px] text-[#A855F7] hover:underline break-all">{reelUrl}</a>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <button onClick={() => copyField(reelUrl, "reel")} title="Copy reel link"
                        className="flex items-center gap-1 text-[11px] text-[var(--dim)] hover:text-[var(--text)] transition-colors">
                        {copiedField === "reel" ? <><Check size={11} className="text-[#22C55E]" /> Copied</> : <><Copy size={11} /> Copy link</>}
                      </button>
                      <button onClick={openSnapInsta} title="Copy link + open SnapInsta to download the reel"
                        className="flex items-center gap-1 rounded-md border border-[#A855F7]/40 bg-[#A855F7]/10 px-2 py-1 text-[11px] text-[#A855F7] hover:bg-[#A855F7]/20 transition-colors">
                        {copiedField === "snap" ? <><Check size={11} /> Copied — paste it</> : <><Download size={11} /> SnapInsta</>}
                      </button>
                    </div>
                  </div>
                  <p className="mt-1.5 text-[10px] text-[var(--dim)]">Grab the reel&apos;s footage to edit as b-roll — the link is copied, just paste it into SnapInsta.</p>
                </div>
              )}
              {/* Idea-stage notes carried into Review — the thoughts you jotted when you added the
                  card. Notes can live in brollNotes (the "Notes" field) or source (free-text "Content
                  source", when it isn't just the reel URL); show whichever you filled in. Review only —
                  the idea stage shows them as editable fields, and Record/B-roll don't need them. */}
              {card.stage === "review" && (brollNotes.trim() || (source.trim() && !isUrl(source))) && (
                <div className="rounded-lg border border-[var(--panel-2)] bg-[var(--panel-2)] px-3 py-2.5 space-y-1.5">
                  <p className="text-[10px] text-[var(--faint)] uppercase tracking-wider">Your notes</p>
                  {brollNotes.trim() && <p className="text-[11px] text-[var(--dim)] leading-relaxed whitespace-pre-wrap">{brollNotes}</p>}
                  {source.trim() && !isUrl(source) && <p className="text-[11px] text-[var(--dim)] leading-relaxed whitespace-pre-wrap">{source}</p>}
                </div>
              )}
              <div>
                <label className="flex items-center justify-between text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">
                  <span className="flex items-center gap-1.5"><Type size={11} /> On-screen text · copy into CapCut</span>
                  <span className="flex items-center gap-2.5 normal-case">
                    <button onClick={() => copyField(brollBlocks.map(b => b.text).join("\n"), "ost")}
                      className="flex items-center gap-1 text-[#A855F7] hover:underline">
                      {copiedField === "ost" ? <><Check size={10} /> Copied</> : <><Copy size={10} /> Copy all</>}
                    </button>
                    <button onClick={() => setBrollBlocks(prev => [...prev, { index: prev.length, text: "" }])}
                      className="flex items-center gap-1 text-[#A855F7] hover:underline"><Plus size={10} /> Block</button>
                  </span>
                </label>
                <div className="space-y-2">
                  {brollBlocks.map((b, i) => (
                    <div key={i} className="flex items-start gap-2 group">
                      <span className="mt-2.5 text-[10px] text-[var(--faint)] w-4 text-right flex-shrink-0">{i + 1}</span>
                      <textarea value={b.text} rows={5}
                        onChange={e => setBrollBlocks(prev => prev.map((x, j) => j === i ? { ...x, text: e.target.value } : x))}
                        placeholder="Type an on-screen text block…"
                        className="flex-1 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2.5 text-sm text-[var(--muted)] placeholder:text-[var(--faint)] focus:border-[#A855F7] focus:outline-none resize-y leading-relaxed min-h-[5rem]" />
                      <button onClick={() => copyField(b.text, `b${i}`)} title="Copy this block"
                        className="mt-2.5 text-[var(--faint)] hover:text-[#A855F7]">
                        {copiedField === `b${i}` ? <Check size={12} className="text-[#22C55E]" /> : <Copy size={12} />}
                      </button>
                      <button onClick={() => setBrollBlocks(prev => prev.filter((_, j) => j !== i))}
                        className="mt-2.5 text-[var(--faint)] hover:text-[#EF4444] opacity-0 group-hover:opacity-100"><X size={12} /></button>
                    </div>
                  ))}
                </div>
                <p className="mt-2 text-[10px] text-[var(--dim)]">Write the on-screen text you&apos;ll add in CapCut — one block per text change. Hit Save when done.</p>
              </div>
              <div>
                <label className="flex items-center justify-between text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">
                  <span>Value caption</span>
                  <button onClick={() => copyField(brollCaption, "cap")} className="flex items-center gap-1 text-[#A855F7] hover:underline normal-case">
                    {copiedField === "cap" ? <><Check size={10} /> Copied</> : <><Copy size={10} /> Copy</>}
                  </button>
                </label>
                <textarea value={brollCaption} rows={8}
                  onChange={e => setBrollCaption(e.target.value)}
                  className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--muted)] focus:border-[#A855F7] focus:outline-none resize-none leading-relaxed" />
              </div>
              {/* Shots to shoot — type a shot, Enter (or Save) commits it to a clean row; the pencil
                  reopens it for editing. "+ Add shot" sits below the list. */}
              <div>
                <label className="flex items-center gap-1.5 text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">
                  <Clapperboard size={11} /> Shots to shoot <span className="text-[var(--faint)] normal-case">{shotList.filter(s => s.done).length}/{shotList.length}</span>
                </label>
                <div className="space-y-1.5">
                  {shotList.map((s, i) => {
                    const editing = editingShotIdx === i;
                    return (
                      <div key={i} className="flex items-start gap-2 group">
                        <button onClick={() => persistShots(shotList.map((x, j) => j === i ? { ...x, done: !x.done } : x))}
                          title="Mark shot as captured"
                          className={`mt-1.5 h-4 w-4 rounded border flex items-center justify-center flex-shrink-0 ${s.done ? "bg-[#22C55E] border-[#22C55E]" : "border-[var(--line)]"}`}>
                          {s.done && <Check size={10} className="text-[var(--ink-on-blue)]" />}
                        </button>
                        {editing ? (
                          <>
                            <textarea value={s.text} rows={1} autoFocus
                              onChange={e => setShotList(prev => prev.map((x, j) => j === i ? { ...x, text: e.target.value } : x))}
                              onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); commitShot(i); } }}
                              placeholder="Describe a shot to capture…"
                              className="flex-1 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-1.5 text-sm text-[var(--muted)] placeholder:text-[var(--faint)] focus:border-[#A855F7] focus:outline-none resize-none leading-relaxed" />
                            <button onClick={() => commitShot(i)} title="Save shot" className="mt-1.5 text-[#22C55E] hover:text-[#16A34A] flex-shrink-0"><Check size={14} /></button>
                          </>
                        ) : (
                          <>
                            <button onClick={() => setEditingShotIdx(i)} title="Edit shot"
                              className={`flex-1 text-left text-sm py-1 leading-relaxed ${s.done ? "text-[var(--faint)] line-through" : "text-[var(--muted)]"}`}>
                              {s.text || <span className="text-[var(--faint)]">(empty — click to edit)</span>}
                            </button>
                            <button onClick={() => setEditingShotIdx(i)} title="Edit shot"
                              className="mt-1 text-[var(--faint)] hover:text-[#A855F7] opacity-0 group-hover:opacity-100 flex-shrink-0"><Pencil size={12} /></button>
                          </>
                        )}
                        <button onClick={() => { setEditingShotIdx(null); persistShots(shotList.filter((_, j) => j !== i)); }}
                          title="Delete shot"
                          className="mt-1.5 text-[var(--faint)] hover:text-[#EF4444] opacity-0 group-hover:opacity-100 flex-shrink-0"><X size={12} /></button>
                      </div>
                    );
                  })}
                </div>
                <button onClick={addShot}
                  className="mt-2 flex items-center gap-1.5 text-[11px] text-[#A855F7] hover:underline"><Plus size={11} /> Add shot</button>
                <p className="mt-2 text-[10px] text-[var(--dim)]">Type a shot and press Enter (or hit Save) to add it. Tick it off once you&apos;ve captured it.</p>
              </div>
            </div>
          ) : (isBrollCard && !isIdea) ? (
            // B-roll card (legacy manual plan): shot checklist + notes. The reel link lives at
            // the top of the modal (the "Original" link) — no duplicate clickable link here.
            <div className="p-5 space-y-4">
              <div>
                <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">
                  Shot checklist <span className="text-[var(--faint)] normal-case">{checklist.filter(s => s.done).length}/{checklist.length}</span>
                </label>
                <div className="space-y-1 mb-1.5">
                  {checklist.map((s, i) => (
                    <div key={i} className="flex items-center gap-2 group">
                      <button onClick={() => setChecklist(prev => prev.map((x, j) => j === i ? { ...x, done: !x.done } : x))}
                        className={`h-4 w-4 rounded border flex items-center justify-center flex-shrink-0 ${s.done ? "bg-[#22C55E] border-[#22C55E]" : "border-[var(--line)]"}`}>
                        {s.done && <Check size={10} className="text-[var(--ink-on-blue)]" />}
                      </button>
                      <span className={`text-xs flex-1 ${s.done ? "text-[var(--faint)] line-through" : "text-[var(--muted)]"}`}>{s.text}</span>
                      <button onClick={() => setChecklist(prev => prev.filter((_, j) => j !== i))} className="text-[var(--faint)] hover:text-[#EF4444] opacity-0 group-hover:opacity-100"><X size={11} /></button>
                    </div>
                  ))}
                </div>
                <input value={newShot} onChange={e => setNewShot(e.target.value)}
                  onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); const t = newShot.trim(); if (t) { setChecklist(prev => [...prev, { text: t, done: false }]); setNewShot(""); } } }}
                  placeholder="Add a shot + Enter…"
                  className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-1.5 text-[11px] text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none" />
              </div>
              <div>
                <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">Notes</label>
                <textarea value={brollNotes} onChange={e => setBrollNotes(e.target.value)} rows={3}
                  placeholder="Angles, pacing, what made the original work…"
                  className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--muted)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none resize-none" />
              </div>
            </div>
          ) : (
            // Ideas / Review cards: show editable notes
            <div className="p-5 space-y-4">
              {/* Video type — talking-head (spoken script) vs b-roll (on-screen text + caption) */}
              <div>
                <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">Video type</label>
                <div className="flex gap-1.5">
                  {([["talking-head", "Talking-head"], ["b-roll", "B-roll"]] as const).map(([v, lbl]) => (
                    <button key={v} onClick={() => persistVideoType(v)}
                      className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] transition-colors ${videoType === v ? (v === "b-roll" ? "border-[#A855F7] bg-[#A855F7]/10 text-[#A855F7]" : "border-[var(--ember)] bg-[var(--blue)]/10 text-[var(--ember)]") : "border-[var(--line)] text-[var(--faint)] hover:text-[var(--muted)]"}`}>
                      {v === "b-roll" ? <Clapperboard size={11} /> : <Video size={11} />} {lbl}
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 text-[10px] text-[var(--dim)]">{isBroll ? "Generates a value caption. You write the on-screen text + plan shots yourself in Review." : "Transcribes the reference and writes a spoken script in your voice."}</p>
              </div>
              {/* Chosen concept — the specific angle the script will execute (from Research) */}
              {conceptBrief && (
                <div className="rounded-lg border border-[var(--ember)]/30 bg-[var(--blue)]/5 p-3">
                  <p className="flex items-center gap-1.5 text-[10px] text-[var(--ember)] uppercase tracking-wider"><Sparkles size={11} /> Concept</p>
                  <p className="mt-2 text-[11px] text-[var(--muted)] leading-relaxed whitespace-pre-wrap">{conceptBrief}</p>
                  <p className="mt-2 text-[10px] text-[var(--dim)]">The generated script executes this concept in your brand voice.</p>
                </div>
              )}
              {/* Viral breakdown — what this idea is modelled on (from Research) */}
              {sourceAnalysis && (
                <div className="rounded-lg border border-[#A855F7]/30 bg-[#A855F7]/5 p-3">
                  <div className="flex items-center justify-between">
                    <button onClick={() => setShowBreakdown(s => !s)} className="flex items-center gap-1.5 text-[10px] text-[#A855F7] uppercase tracking-wider">
                      <Sparkles size={11} /> Viral breakdown
                      <span className={`inline-block transition-transform ${showBreakdown ? "rotate-90" : ""}`}>›</span>
                    </button>
                    {sourceUrl && (
                      <a href={sourceUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-[10px] text-[var(--ember)] hover:underline">
                        <ExternalLink size={9} /> Original
                      </a>
                    )}
                  </div>
                  {showBreakdown && (
                    <p className="mt-2 text-[11px] text-[var(--muted)] leading-relaxed whitespace-pre-wrap">{sourceAnalysis}</p>
                  )}
                  <p className="mt-2 text-[10px] text-[var(--dim)]">The generated script replicates this structure for your topic — it won&apos;t copy the original.</p>
                </div>
              )}
              {/* Shot list */}
              {(shotList.length > 0 || sourceAnalysis) && (
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-[10px] text-[var(--faint)] uppercase tracking-wider">Shot list</label>
                    <button onClick={generateShotList} disabled={genShots}
                      className="flex items-center gap-1 text-[10px] text-[var(--ember)] hover:underline disabled:opacity-40">
                      {genShots ? <Loader2 size={9} className="animate-spin" /> : <Sparkles size={9} />} {shotList.length ? "Regenerate" : "Generate shot list"}
                    </button>
                  </div>
                  {shotList.length > 0 && (
                    <div className="space-y-1">
                      {shotList.map((s, i) => (
                        <div key={i} className="flex items-start gap-2 group">
                          <button onClick={() => persistShots(shotList.map((x, j) => j === i ? { ...x, done: !x.done } : x))}
                            className={`mt-0.5 h-4 w-4 rounded border flex items-center justify-center flex-shrink-0 ${s.done ? "bg-[#22C55E] border-[#22C55E]" : "border-[var(--line)]"}`}>
                            {s.done && <Check size={10} className="text-[var(--ink-on-blue)]" />}
                          </button>
                          <span className={`text-xs flex-1 ${s.done ? "text-[var(--faint)] line-through" : "text-[var(--muted)]"}`}>{s.text}</span>
                          <button onClick={() => persistShots(shotList.filter((_, j) => j !== i))} className="text-[var(--faint)] hover:text-[#EF4444] opacity-0 group-hover:opacity-100"><X size={11} /></button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div>
                <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">Content source</label>
                <div className="flex gap-1.5 mb-2">
                  {(["url","text","topic"] as const).map(st => (
                    <button key={st} onClick={() => setSourceType(st)}
                      className={`rounded-md border px-2.5 py-1 text-[11px] capitalize transition-colors ${sourceType === st ? "border-[var(--ember)] bg-[var(--blue)]/10 text-[var(--ember)]" : "border-[var(--line)] text-[var(--faint)] hover:text-[var(--muted)]"}`}>
                      {st === "url" ? "Video URL" : st}
                    </button>
                  ))}
                </div>
                {sourceType === "url" ? (
                  <input
                    value={source}
                    onChange={e => setSource(e.target.value)}
                    placeholder={isBroll ? "Paste the reference b-roll reel link (optional — kept for your reference)…" : "Paste the video link (it gets transcribed as inspiration)…"}
                    className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--muted)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none"
                  />
                ) : (
                  <textarea
                    value={source}
                    onChange={e => setSource(e.target.value)}
                    rows={sourceType === "topic" ? 2 : 7}
                    placeholder={sourceType === "topic" ? "The topic to write about…" : "Paste your transcript or raw notes…"}
                    className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--muted)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none resize-none leading-relaxed"
                  />
                )}
              </div>
              {isBroll && (
                <div>
                  <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">Notes <span className="text-[var(--faint)] normal-case">(shapes the caption)</span></label>
                  <textarea value={brollNotes} onChange={e => setBrollNotes(e.target.value)} rows={3}
                    placeholder="What's this video about? The angle, the point, anything the caption should get across…"
                    className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--muted)] placeholder:text-[var(--faint)] focus:border-[#A855F7] focus:outline-none resize-none leading-relaxed" />
                </div>
              )}
              {!isBroll && (
                <div>
                  <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">Format</label>
                  <div className="flex flex-wrap gap-1.5">
                    {FORMATS.map(f => (
                      <button key={f.value} onClick={() => setFormat(f.value)}
                        className={`rounded-md border px-2.5 py-1 text-[11px] transition-colors ${format === f.value ? "border-[var(--ember)] bg-[var(--blue)]/10 text-[var(--ember)]" : "border-[var(--line)] text-[var(--faint)] hover:text-[var(--muted)]"}`}>
                        {f.short}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {!isBroll && format === "data-post" && (
                <div>
                  <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">Stat or claim</label>
                  <input value={stat} onChange={e => setStat(e.target.value)}
                    placeholder="e.g. 93% of buyers research before purchasing"
                    className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--muted)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none" />
                </div>
              )}
              {!isBroll && format === "news-post" && (
                <div>
                  <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">News angle / hook</label>
                  <input value={angle} onChange={e => setAngle(e.target.value)}
                    placeholder="e.g. AI is replacing junior marketers"
                    className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--muted)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none" />
                </div>
              )}
              {!isBroll && format === "quote-post" && (
                <div>
                  <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">Speaker attribution</label>
                  <input value={attribution} onChange={e => setAttribution(e.target.value)}
                    placeholder="e.g. Alex Hormozi, or leave blank for original"
                    className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--muted)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none" />
                </div>
              )}
              {!isBroll && (format === "short-form" || format === "youtube") && (
                <div>
                  <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">Length</label>
                  <div className="flex gap-1.5">
                    {LENGTHS.map(l => (
                      <button key={l.value} onClick={() => setLength(l.value)}
                        className={`rounded-md border px-2.5 py-1 text-[11px] transition-colors text-left ${length === l.value ? "border-[var(--ember)] bg-[var(--blue)]/10 text-[var(--ember)]" : "border-[var(--line)] text-[var(--faint)] hover:text-[var(--muted)]"}`}>
                        {l.label}<span className="block text-[9px] opacity-60">{l.sub}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div>
                <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">Call to action</label>
                <div className="flex flex-wrap gap-1.5">
                  {CTAS.map(c => (
                    <button key={c} onClick={() => setCta(c)}
                      className={`rounded-md border px-2.5 py-1 text-[11px] transition-colors ${cta === c ? "border-[var(--ember)] bg-[var(--blue)]/10 text-[var(--ember)]" : "border-[var(--line)] text-[var(--faint)] hover:text-[var(--muted)]"}`}>
                      {c === "__none__" ? "No CTA" : c}
                    </button>
                  ))}
                  <button onClick={() => setCta("__custom__")}
                    className={`rounded-md border px-2.5 py-1 text-[11px] transition-colors ${cta === "__custom__" ? "border-[var(--ember)] bg-[var(--blue)]/10 text-[var(--ember)]" : "border-[var(--line)] text-[var(--faint)] hover:text-[var(--muted)]"}`}>
                    Custom…
                  </button>
                </div>
                {cta === "__custom__" && (
                  <input value={customCta} onChange={e => setCustomCta(e.target.value)}
                    placeholder="e.g. Join the free challenge"
                    className="mt-1.5 w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--muted)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none" />
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        {(!hasRealScript || isBrollCard || hasBrollOutput) && (
          <div className="flex gap-2 px-5 pb-5 pt-4 border-t border-[var(--panel-2)] flex-shrink-0">
            {hasBrollOutput ? (
              <>
                {card.stage === "review" && (
                  <button onClick={() => moveToStage("scripting")} disabled={saving}
                    className="flex items-center justify-center gap-1.5 rounded-lg bg-[#22C55E] px-4 py-2 text-sm font-medium text-[var(--ink-on-blue)] hover:bg-[#16A34A] transition-colors disabled:opacity-40">
                    <ArrowRight size={13} /> Move to Record
                  </button>
                )}
                {card.stage === "scripting" && (
                  <button onClick={() => moveToStage("editing")} disabled={saving}
                    className="flex items-center justify-center gap-1.5 rounded-lg bg-[#EC4899] px-4 py-2 text-sm font-medium text-[var(--text)] hover:bg-[#DB2777] transition-colors disabled:opacity-40">
                    <ArrowRight size={13} /> Move to B-roll
                  </button>
                )}
                <button onClick={() => {
                  // Carry the CURRENT on-screen text/caption/shots — a plain buildNotes()
                  // snapshot silently discarded blocks typed since the modal opened.
                  const notes = JSON.stringify({ ...getMeta(buildNotes()), ...brollChanges() });
                  onGenerate({ ...card, notes }, notes); onClose();
                }}
                  className="flex items-center justify-center gap-1.5 rounded-lg border border-[var(--line)] px-4 py-2 text-sm text-[var(--dim)] hover:text-[var(--text)] transition-colors">
                  <RefreshCw size={13} /> Regenerate
                </button>
              </>
            ) : notGenerated ? (
              // Any not-yet-generated card (idea, or one dragged forward without generating)
              // offers Generate — so it looks/behaves the same wherever it sits on the board.
              <button
                onClick={() => { const notes = buildNotes(); onGenerate({ ...card, notes }, notes); onClose(); }}
                className={`flex items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-sm font-medium transition-colors ${isBroll ? "bg-[#A855F7] text-[var(--text)] hover:bg-[#9333EA]" : "bg-[var(--blue)] text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)]"}`}>
                <Sparkles size={13} /> {isBroll ? "Generate b-roll" : "Generate script"}
              </button>
            ) : null}
            {!hasBrollOutput && (
              <button onClick={saveNotes}
                className={`flex items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-sm transition-colors ${(isBrollCard && !isIdea) ? "bg-[var(--blue)] text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] font-medium" : "border border-[var(--line)] text-[var(--dim)] hover:text-[var(--text)]"}`}>
                {savedNotes ? <Check size={13} className="text-[#22C55E]" /> : <Save size={13} />} {savedNotes ? "Saved" : (isBrollCard && !isIdea) ? "Save" : "Save notes"}
              </button>
            )}
            <button onClick={attemptClose} className="rounded-lg border border-[var(--line)] px-4 py-2 text-sm text-[var(--faint)] hover:text-[var(--text)] transition-colors ml-auto">
              Close
            </button>
          </div>
        )}
        {hasRealScript && !hasBrollOutput && (
          <div className="flex justify-end px-5 pb-5 pt-4 border-t border-[var(--panel-2)] flex-shrink-0">
            <button onClick={attemptClose} className="rounded-lg border border-[var(--line)] px-4 py-2 text-sm text-[var(--faint)] hover:text-[var(--text)] transition-colors">
              Close
            </button>
          </div>
        )}
      </div>
      {confirmDiscard && <ConfirmDiscard onKeepEditing={() => setConfirmDiscard(false)} onDiscard={onClose} />}
    </div>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function PipelineView() {
  const { client } = useClient();
  const [cards, setCards] = useState<Card[]>([]);
  const [loading, setLoading] = useState(false);
  const [addingStage, setAddingStage] = useState<Stage | null>(null);
  const [reviewCard, setReviewCard] = useState<Card | null>(null);
  const [detailCard, setDetailCard] = useState<Card | null>(null);
  const [generating, setGenerating] = useState<Set<string>>(new Set());
  // Cards with a background save in flight (Review "Save & move") — popup closes
  // instantly, the card shows "Saving…" until the write lands.
  const [savingIds, setSavingIds] = useState<Set<string>>(new Set());
  // Background-save failures surface here as a dismissible toast (the popup that
  // started the save is already closed by then).
  const [bgError, setBgError] = useState<string | null>(null);
  // Cards with ANY background write in flight (save & move, notes, shots, toggles, delete),
  // ref-counted so overlapping writes on one card stay protected. `load` consults this so a
  // poll response can't clobber (or resurrect) a card whose write hasn't landed in the DB yet.
  const savingRef = useRef<Map<string, number>>(new Map());
  const beginBgSave = useCallback((id: string) => {
    savingRef.current.set(id, (savingRef.current.get(id) ?? 0) + 1);
    return () => {
      const n = (savingRef.current.get(id) ?? 1) - 1;
      if (n <= 0) savingRef.current.delete(id); else savingRef.current.set(id, n);
    };
  }, []);
  // The client the board is CURRENTLY showing — `load`'s closure guard compared the same
  // binding to itself (always true), letting a slow fetch paint client A's cards under B.
  const clientIdRef = useRef<string | null>(null);
  clientIdRef.current = client?.id ?? null;
  const [dragging, setDragging] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<ColKey | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; below: boolean } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Card | null>(null);
  const [showRecorded, setShowRecorded] = useState(false);
  const [copiedReel, setCopiedReel] = useState<string | null>(null); // b-roll column: reel-link copy feedback

  const load = useCallback(async (silent = false) => {
    if (!client) return;
    const loadingFor = client.id;
    if (!silent) setLoading(true);
    try {
      const next = await fetchArray<Card>(`/api/content/pipeline?account_id=${client.id}`);
      // Drop a stale response if the user switched clients mid-fetch — otherwise
      // client A's cards render (and get dragged/edited) under client B.
      // Cards with a background write in flight keep their optimistic local state (the
      // server row is stale until the write lands); a locally-deleted card mid-DELETE
      // must not be resurrected by the poll.
      if (loadingFor === clientIdRef.current) setCards(prev => next.flatMap(n => {
        if (!savingRef.current.has(n.id)) return [n];
        const mine = prev.find(p => p.id === n.id);
        return mine ? [mine] : [];
      }));
    } catch { /* keep current board on transient failure; 401 already redirected */ }
    finally { if (!silent) setLoading(false); }
  }, [client]);

  // Clear the board the moment the client switches — the old client's cards must not
  // stay interactive (draggable/editable) while the new client's fetch is in flight.
  useEffect(() => { setCards([]); }, [client?.id]);
  useEffect(() => { load(); }, [load]);

  // A card is generating if the server flagged it (survives navigation) OR this session kicked
  // it off. Stale orphaned flags don't count — they'd keep the 6s poll alive forever.
  const anyGenerating = cards.some(c => generatingState(getMeta(c.notes)) === "active") || generating.size > 0;

  // Poll SILENTLY while a background generation is in flight (no full-screen reload)
  useEffect(() => {
    if (!anyGenerating) return;
    const t = setInterval(whenVisible(() => { load(true); }), 6000);
    return () => clearInterval(t);
  }, [anyGenerating, load]);

  // Cards for a board column — stage filter, plus the b-roll split for the editing stage
  // (Recorded excludes b-roll; B-roll shows only b-roll).
  function colCards(col: Column) {
    return cards
      .filter(c => c.stage === col.stage && (
        col.brollFilter === "only" ? isBroll(c)
          : col.brollFilter === "exclude" ? !isBroll(c)
          : true
      ))
      // Scheduled b-roll cards sink to the bottom of the column (they're "parked" —
      // already queued to post), keeping position order within each group. Marking a
      // card scheduled flips the flag and re-sorts it down immediately.
      // Record mixes both types: talking-head scripts ALWAYS group on top, b-roll on the
      // bottom, whatever their raw positions — so a new card can never land "in the middle"
      // of the other type.
      .sort((a, b) => {
        if (col.key === "broll") {
          const sa = isScheduled(a) ? 1 : 0, sb = isScheduled(b) ? 1 : 0;
          if (sa !== sb) return sa - sb;
        }
        if (col.key === "record") {
          const ba = isBroll(a) ? 1 : 0, bb = isBroll(b) ? 1 : 0;
          if (ba !== bb) return ba - bb;
        }
        return a.position - b.position;
      });
  }

  // Fire-and-forget per card — multiple can run simultaneously
  async function generateScript(card: Card, notesOverride?: string) {
    if (!client) return;
    // Server-side generation: the DB write happens on the server, so it finishes
    // even if the page is closed or the user switches windows. We just kick it off.
    // notesOverride carries the modal's current form values so generation never has to
    // wait on a separate "save notes" round-trip — the generate route persists them itself.
    setGenerating(prev => new Set(prev).add(card.id));
    if (notesOverride) onCardUpdated({ ...card, notes: notesOverride });
    try {
      await fetchJson("/api/content/pipeline/generate", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ cardId: card.id, clientName: client.name, notes: notesOverride }),
      });
    } catch (e) {
      // Server failures land on the card as notes.generateError (picked up by the reload
      // below); this toast catches the request-never-landed case, which otherwise left the
      // card silently un-generated.
      setBgError(`Generation failed for "${card.title}": ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setGenerating(prev => { const n = new Set(prev); n.delete(card.id); return n; });
      load(true); // silently pull the now-updated card (moved to review)
    }
  }

  function onCardSaved(card: Card) { setCards(prev => [...prev, card]); setAddingStage(null); }

  // Review "Save & move": closes the popup INSTANTLY, moves the card to Scripted
  // optimistically, and lands the writes (scripts row + card move) in the background
  // while the card shows "Saving…". On failure the card snaps back to Review (with the
  // edited script kept locally in its notes) and a toast explains what happened.
  function saveReviewAndMove(card: Card, content: string) {
    setReviewCard(null);
    const meta = getMeta(card.notes);
    const firstSentence = content.trim().match(/^[^.!?\n]+[.!?]?/)?.[0]?.trim().slice(0, 80) ?? card.title;
    const title = firstSentence.length > 80 ? firstSentence.slice(0, 80) + "…" : firstSentence;
    const pos = positionForStage("scripting", false);
    const updatedNotes = JSON.stringify({ ...meta, generatedScript: content });

    setCards(cs => cs.map(c => c.id === card.id ? { ...c, stage: "scripting", position: pos, notes: updatedNotes } : c));
    const endBgSave = beginBgSave(card.id);
    setSavingIds(s => new Set(s).add(card.id));
    void (async () => {
      try {
        // Create the scripts row so it appears in Scriptwriter. Without a real script id
        // the card would open later as "No script content found" — snap back instead.
        const script = await fetchJson<{ id: string }>("/api/content/scripts", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ account_id: card.account_id, title, format: meta.format ?? "short-form", content }),
        });
        if (!script?.id) throw new Error("script wasn't saved");
        await fetchJson("/api/content/pipeline", {
          method: "PATCH", headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: card.id, stage: "scripting", position: pos, script_id: script.id, notes: JSON.stringify({ generatedScript: content }) }),
        });
        setCards(cs => cs.map(c => c.id === card.id ? { ...c, script_id: script.id } : c));
      } catch (e) {
        // Back to Review, but KEEP the edited script in local notes so reopening the
        // popup shows the edit instead of losing it.
        setCards(cs => cs.map(c => c.id === card.id ? { ...c, stage: "review", position: card.position, notes: updatedNotes } : c));
        setBgError(`Couldn't save "${title}": ${e instanceof Error ? e.message : String(e)} — the card is back in Review, your edit is still on it.`);
      } finally {
        endBgSave();
        setSavingIds(s => { const n = new Set(s); n.delete(card.id); return n; });
      }
    })();
  }

  function onCardUpdated(updated: Card) {
    setCards(prev => prev.map(c => c.id === updated.id ? updated : c));
  }

  // NOTE on rollbacks: every failure path below restores ONLY its own card (functional
  // update), never a whole-board snapshot — a snapshot revert would clobber/resurrect
  // other cards whose own optimistic writes were in flight at the same time.
  async function deleteCard(id: string) {
    const original = cards.find(c => c.id === id);
    setCards(cs => cs.filter(c => c.id !== id));
    const end = beginBgSave(id);
    try { await fetchJson("/api/content/pipeline", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) }); }
    catch (e) {
      if (original) setCards(cs => cs.some(c => c.id === id) ? cs : [...cs, original]); // restore the card if the delete didn't land
      setBgError(`Couldn't delete "${original?.title ?? id}": ${e instanceof Error ? e.message : String(e)}`);
    }
    finally { end(); }
  }

  // Client asked for changes; once Adam has fixed the script, clear the flag so
  // the card stops showing red.
  async function clearChanges(card: Card) {
    setCards(cs => cs.map(c => c.id === card.id ? { ...c, client_status: "pending", client_feedback: null } : c));
    const end = beginBgSave(card.id);
    try { await fetchJson("/api/content/pipeline", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: card.id, client_status: "pending", client_feedback: null }) }); }
    catch { setCards(cs => cs.map(c => c.id === card.id ? card : c)); }
    finally { end(); }
  }

  // Where a card lands when it enters a stage. Into Record (scripting) and the editing stage
  // (Recorded / B-roll columns): talking-head SCRIPTS go to the TOP (newest ready first),
  // b-roll goes to the BOTTOM. Everywhere else, append to the end. Columns render sorted by
  // position ascending (Record additionally groups scripts above b-roll).
  function positionForStage(stage: Stage, broll: boolean): number {
    const positions = cards.filter(c => c.stage === stage).map(c => c.position);
    if (!positions.length) return 0;
    if ((stage === "editing" || stage === "scripting") && !broll) return Math.min(...positions) - 1; // script → top
    return Math.max(...positions) + 1; // b-roll (and every other stage) → bottom
  }

  // Move a card to a board column (sets the db stage). Moving INTO Recorded (editing stage)
  // takes it out of the client portal, which only serves scripting-stage cards.
  async function moveToColumn(id: string, col: Column) {
    const card = cards.find(c => c.id === id);
    if (!card || card.stage === col.stage) return;
    const pos = positionForStage(col.stage, isBroll(card));
    setCards(cs => cs.map(c => c.id === id ? { ...c, stage: col.stage, position: pos } : c));
    const end = beginBgSave(id);
    try { await fetchJson("/api/content/pipeline", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, stage: col.stage, position: pos }) }); }
    catch (e) {
      setCards(cs => cs.map(c => c.id === id ? card : c)); // snap the card back to its old column on failure
      setBgError(`Couldn't move "${card.title}": ${e instanceof Error ? e.message : String(e)}`);
    }
    finally { end(); }
  }

  // Flag a card as recorded (badge) WITHOUT moving it — it stays in Record (scripting) so it's
  // still in the client portal. Adam clicks this (or the client marks Done in the portal).
  async function setRecorded(card: Card, recorded: boolean) {
    const notes = JSON.stringify({ ...getMeta(card.notes), recorded });
    setCards(cs => cs.map(c => c.id === card.id ? { ...c, notes } : c));
    const end = beginBgSave(card.id);
    try { await fetchJson("/api/content/pipeline", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: card.id, notes: JSON.stringify({ recorded }) }) }); }
    catch { setCards(cs => cs.map(c => c.id === card.id ? card : c)); }
    finally { end(); }
  }

  // Flag a b-roll card as scheduled (badge) WITHOUT moving it — it stays in the B-roll
  // column. Adam toggles this once the clip is queued in the scheduler/publishing flow.
  async function setScheduled(card: Card, scheduled: boolean) {
    const notes = JSON.stringify({ ...getMeta(card.notes), scheduled });
    setCards(cs => cs.map(c => c.id === card.id ? { ...c, notes } : c));
    const end = beginBgSave(card.id);
    try { await fetchJson("/api/content/pipeline", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: card.id, notes: JSON.stringify({ scheduled }) }) }); }
    catch { setCards(cs => cs.map(c => c.id === card.id ? card : c)); }
    finally { end(); }
  }

  function onDragStart(e: React.DragEvent, id: string) { setDragging(id); e.dataTransfer.effectAllowed = "move"; }
  function onDragOver(e: React.DragEvent, key: ColKey) { e.preventDefault(); setDragOver(key); }
  function onDrop(e: React.DragEvent, col: Column) { e.preventDefault(); if (dragging) moveToColumn(dragging, col); setDragging(null); setDragOver(null); setDropTarget(null); }

  // Drop a card onto another card → insert it there (reorder within a column, or move into
  // another column at that exact spot). Reassigns positions for that column and persists.
  async function reorderOnto(draggedId: string, targetCard: Card, placeBelow: boolean) {
    if (draggedId === targetCard.id) return;
    const dragged = cards.find(c => c.id === draggedId);
    if (!dragged) return;
    const stage = targetCard.stage;
    const col = cards.filter(c => c.stage === stage && c.id !== draggedId).sort((a, b) => a.position - b.position);
    const idx = col.findIndex(c => c.id === targetCard.id);
    col.splice(placeBelow ? idx + 1 : idx, 0, dragged);
    const updates = col.map((c, i) => ({ id: c.id, stage, position: i }));
    const prev = cards;
    setCards(cs => cs.map(c => {
      const u = updates.find(x => x.id === c.id);
      return u ? { ...c, stage, position: u.position } : c;
    }));
    const ends = updates.map(u => beginBgSave(u.id)); // shield the whole column from poll clobber mid-write
    try {
      await Promise.all(updates.map(u =>
        fetchJson("/api/content/pipeline", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(u) })
      ));
    } catch {
      // A partial reorder leaves the board out of sync with the DB — restore, then
      // pull the authoritative order so nothing is left half-moved. (The shields drop
      // in finally before the reload's response lands — load() isn't awaited.)
      setCards(prev); load(true);
    } finally {
      ends.forEach(e => e());
    }
  }

  function onCardDrop(e: React.DragEvent, targetCard: Card) {
    e.preventDefault(); e.stopPropagation();
    if (dragging) {
      const rect = e.currentTarget.getBoundingClientRect();
      reorderOnto(dragging, targetCard, e.clientY > rect.top + rect.height / 2);
    }
    setDragging(null); setDragOver(null); setDropTarget(null);
  }

  if (!client) return (
    <div className="flex items-center justify-center h-48 fade-in">
      <p className="text-[var(--faint)] text-sm">Select a client to view the pipeline.</p>
    </div>
  );

  const generatingCount = generating.size;
  // Everything the client filmed (notes.recorded === true), newest stage-progress first so the
  // ones still sitting in Record (awaiting Adam's move to Recorded) surface at the top.
  const stageRank: Record<Stage, number> = { ideas: 0, review: 1, scripting: 2, editing: 3, scheduled: 4, published: 5 };
  const recordedCards = cards.filter(isRecorded).sort((a, b) => stageRank[a.stage] - stageRank[b.stage]);

  return (
    <div className="fade-in h-full flex flex-col gap-4">
      <div className="flex items-center justify-between flex-shrink-0">
        <div>
          <h2 className="text-sm font-semibold text-[var(--text)]">Content Pipeline</h2>
          <p className="text-[11px] text-[var(--faint)] mt-0.5 flex items-center gap-2">
            {client.name} · {cards.length} cards
            {generatingCount > 0 && (
              <span className="flex items-center gap-1 text-[var(--ember)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--blue)] live-dot" />
                Generating {generatingCount} script{generatingCount > 1 ? "s" : ""}…
              </span>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {/* Load + surface every card the client has marked recorded ("Done" in the portal),
              across all stages — a recorded card otherwise only shows as a badge in Record
              and is easy to miss. Re-fetches first so the list is never stale. */}
          <button onClick={async () => { await load(); setShowRecorded(true); }}
            className="flex items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-3 py-1.5 text-xs text-[var(--dim)] hover:border-[#A855F7] hover:text-[var(--text)] transition-colors">
            {loading ? <RefreshCw size={12} className="animate-spin" /> : <Clapperboard size={12} />} Recorded
            {recordedCards.length > 0 && (
              <span className="ml-0.5 rounded bg-[#A855F7]/15 text-[#A855F7] px-1.5 py-0.5 text-[10px] leading-none">{recordedCards.length}</span>
            )}
          </button>
          <button onClick={() => setAddingStage("ideas")}
            className="flex items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-3 py-1.5 text-xs text-[var(--dim)] hover:border-[var(--ember)] hover:text-[var(--text)] transition-colors">
            <Plus size={12} /> New idea
          </button>
        </div>
      </div>

      {loading && cards.length === 0 ? (
        <div className="flex items-center justify-center h-64"><Loader2 size={20} className="animate-spin text-[var(--faint)]" /></div>
      ) : (
        <div className="flex gap-2 flex-1 min-h-0 pb-2">
          {COLUMNS.map((col) => {
            const { key, label, color, accent } = col;
            const cardsHere = colCards(col);
            const isOver = dragOver === key;
            const colIdx = COLUMNS.findIndex(c => c.key === key);

            return (
              <div key={key}
                className={`flex flex-col flex-1 min-w-0 rounded-[14px] border ${color} bg-[var(--panel-2)] transition-colors ${isOver ? "bg-[var(--panel-2)]" : ""}`}
                onDragOver={e => onDragOver(e, key)} onDragLeave={() => setDragOver(null)} onDrop={e => onDrop(e, col)}
              >
                <div className="flex items-center justify-between px-3 py-2.5 border-b border-[var(--panel-2)]">
                  <div className="flex items-center gap-2">
                    <div className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: accent }} />
                    <span className="text-xs font-medium text-[var(--muted)]">{label}</span>
                    <span className="text-[10px] text-[var(--faint)] bg-[var(--panel-2)] rounded px-1.5 py-0.5">{cardsHere.length}</span>
                  </div>
                  <button onClick={() => setAddingStage(col.stage)} className="text-[var(--faint)] hover:text-[var(--dim)] transition-colors"><Plus size={13} /></button>
                </div>

                <div className="flex flex-col gap-2 p-2 flex-1 overflow-y-auto min-h-[80px]">
                  {cardsHere.map(card => {
                    const meta = getMeta(card.notes);
                    const genState = generating.has(card.id) ? "active" : generatingState(meta);
                    const isGenerating = genState === "active";
                    const isSaving = savingIds.has(card.id);
                    const genStale = genState === "stale";
                    const hasSrc = meta.source?.trim();
                    const isBr = meta.type === "b-roll";
                    const scheduledBr = isBr && key === "broll" && isScheduled(card);
                    const needsChanges = card.client_status === "changes_requested";
                    // Original reference reel — clickable on every card, whatever the stage/type.
                    const ideaLink: string | null = meta.sourceUrl || meta.inspirationLink || (isUrl(meta.source) ? meta.source : null);
                    const shots: { text: string; done: boolean }[] = meta.shotList ?? meta.checklist ?? [];

                    return (
                      <div key={card.id} draggable={!isGenerating && !isSaving}
                        onDragStart={e => onDragStart(e, card.id)}
                        onDragEnd={() => { setDragging(null); setDragOver(null); setDropTarget(null); }}
                        onDragOver={e => {
                          if (!dragging || dragging === card.id) return;
                          e.preventDefault(); e.stopPropagation();
                          const rect = e.currentTarget.getBoundingClientRect();
                          setDropTarget({ id: card.id, below: e.clientY > rect.top + rect.height / 2 });
                        }}
                        onDrop={e => onCardDrop(e, card)}
                        className={`group rounded-lg border p-2.5 transition-opacity ${scheduledBr ? "bg-[var(--blue)]/[0.07]" : "bg-[var(--panel-2)]"} ${dragging === card.id ? "opacity-40" : ""} ${isGenerating ? "cursor-wait" : "cursor-pointer"} ${
                          dropTarget?.id === card.id ? (dropTarget.below ? "border-[var(--panel-2)] shadow-[0_2px_0_0_var(--ember)]" : "border-[var(--panel-2)] shadow-[0_-2px_0_0_var(--ember)]") : needsChanges ? "border-[#EF4444]" : scheduledBr ? "border-[var(--ember)]/50" : "border-[var(--panel-2)]"
                        }`}
                        onClick={(isGenerating || isSaving) ? undefined : () => (key === "review" && !isBr) ? setReviewCard(card) : setDetailCard(card)}
                      >
                        <div className="flex items-start gap-1.5">
                          <GripVertical size={12} className={`mt-0.5 flex-shrink-0 ${isGenerating ? "text-[var(--ember)] live-dot" : "text-[var(--faint)] group-hover:text-[var(--faint)]"}`} />
                          <div className="flex-1 min-w-0">
                            <p className="text-[11px] text-[var(--muted)] leading-snug">{card.title}</p>
                            {isGenerating && <p className="text-[10px] text-[var(--ember)] mt-0.5 pulse-soft">Generating…</p>}
                            {isSaving && <p className="text-[10px] text-[var(--ember)] mt-0.5 pulse-soft">Saving…</p>}
                            {genStale && <p className="text-[10px] text-[#F59E0B] mt-0.5">⚠ Generation interrupted (server restarted) — generate again</p>}
                            {!isGenerating && ideaLink && (
                              <a href={ideaLink} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}
                                className={`inline-flex items-center gap-0.5 text-[10px] hover:underline mt-0.5 max-w-full truncate ${isBr ? "text-[#A855F7]" : "text-[var(--ember)]"}`}>
                                <ExternalLink size={8} className="flex-shrink-0" /> {sourcePlatform(ideaLink) ?? "Open link"}
                              </a>
                            )}
                            {!isGenerating && !ideaLink && hasSrc && !isBr && (
                              <p className="text-[10px] text-[var(--faint)] mt-0.5 truncate"><Type size={8} className="inline mr-0.5" />Text note</p>
                            )}
                            {!isGenerating && (
                              <div className="flex items-center gap-1 mt-1 flex-wrap">
                                {meta.recorded && key !== "broll" && (
                                  <span className="text-[9px] text-[#22C55E] bg-[#22C55E]/10 border border-[#22C55E]/30 rounded px-1 py-0.5 flex items-center gap-0.5">
                                    <Check size={8} /> Recorded
                                  </span>
                                )}
                                {meta.scheduled && key !== "broll" && (
                                  <span className="text-[9px] text-[var(--ember)] bg-[var(--blue)]/10 border border-[var(--ember)]/30 rounded px-1 py-0.5 flex items-center gap-0.5">
                                    <CalendarCheck size={8} /> Scheduled
                                  </span>
                                )}
                                {/* Type pill — always visible so b-roll vs talking-head is obvious at a glance */}
                                <span className={`text-[9px] rounded px-1 py-0.5 flex items-center gap-0.5 border ${isBr ? "text-[#A855F7] border-[#A855F7]/30 bg-[#A855F7]/10" : "text-[var(--ember)] border-[var(--ember)]/30 bg-[var(--blue)]/10"}`}>
                                  {isBr ? <Clapperboard size={8} /> : <Video size={8} />} {isBr ? "B-roll" : "Talking-head"}
                                  {isBr && shots.length > 0 ? ` · ${shots.filter(s => s.done).length}/${shots.length}` : ""}
                                </span>
                                {meta.format && !isBr && key !== "broll" && (
                                  <span className="text-[9px] text-[var(--faint)] border border-[var(--line)] rounded px-1 py-0.5">
                                    {FORMATS.find(f => f.value === meta.format)?.short ?? meta.format}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                          {!isGenerating && !isSaving && (
                            <button onClick={e => { e.stopPropagation(); setConfirmDelete(card); }}
                              className="text-[var(--faint)] hover:text-[#EF4444] transition-colors flex-shrink-0 opacity-0 group-hover:opacity-100">
                              <X size={11} />
                            </button>
                          )}
                        </div>

                        {needsChanges && (
                          <div className="mt-2 rounded border border-[#EF4444]/40 bg-[#EF4444]/10 p-1.5" onClick={e => e.stopPropagation()}>
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-[9px] font-semibold uppercase tracking-wide text-[#EF4444]">⚠ Changes requested</span>
                              <button onClick={e => { e.stopPropagation(); clearChanges(card); }} className="text-[9px] text-[var(--dim)] hover:text-[var(--text)] transition-colors">Mark fixed</button>
                            </div>
                            {card.client_feedback && <p className="mt-1 text-[10px] leading-snug text-[#FCA5A5] whitespace-pre-wrap">{card.client_feedback}</p>}
                          </div>
                        )}

                        {/* The server stores WHY a generation failed on the card — show it, so a
                            failed run isn't just a card silently sitting in Ideas. */}
                        {!isGenerating && typeof meta.generateError === "string" && meta.generateError && (
                          <div className="mt-2 rounded border border-[#EF4444]/40 bg-[#EF4444]/10 p-1.5">
                            <span className="text-[9px] font-semibold uppercase tracking-wide text-[#EF4444]">⚠ Generation failed</span>
                            <p className="mt-1 text-[10px] leading-snug text-[#FCA5A5] line-clamp-3">{meta.generateError}</p>
                          </div>
                        )}

                        {!isGenerating && (
                          <div className="flex gap-1.5 mt-2 flex-wrap">
                            {/* Ideas: generate for BOTH types (talking-head → script, b-roll → on-screen text + caption) */}
                            {key === "ideas" && (
                              <button onClick={e => { e.stopPropagation(); setDetailCard(card); }}
                                className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition-colors font-medium ${isBr ? "bg-[#A855F7]/10 text-[#A855F7] hover:bg-[#A855F7]/20" : "bg-[var(--blue)]/10 text-[var(--ember)] hover:bg-[var(--blue)]/20"}`}>
                                <Sparkles size={9} /> Generate
                              </button>
                            )}
                            {/* B-roll shot planning lives in Review (plan) + Record (check off) */}
                            {isBr && (key === "review" || key === "record") && (
                              <button onClick={e => { e.stopPropagation(); setDetailCard(card); }}
                                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] bg-[#A855F7]/10 text-[#A855F7] hover:bg-[#A855F7]/20 transition-colors font-medium">
                                <Check size={9} /> {key === "review" ? "Plan shots" : "Check off shots"}
                              </button>
                            )}
                            {/* B-roll review → explicit move to Record once shots are planned */}
                            {isBr && key === "review" && (
                              <button onClick={e => { e.stopPropagation(); moveToColumn(card.id, COLUMNS.find(c => c.key === "record")!); }}
                                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] bg-[#22C55E]/10 text-[#22C55E] hover:bg-[#22C55E]/20 transition-colors font-medium">
                                Move to Record →
                              </button>
                            )}
                            {key === "review" && !isBr && (
                              <button onClick={() => setReviewCard(card)}
                                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] bg-[var(--blue)]/10 text-[var(--ember)] hover:bg-[var(--blue)]/20 transition-colors font-medium">
                                <FileText size={9} /> Review & save
                              </button>
                            )}
                            {/* Record column. A marked-recorded card STAYS here (still in the
                                client portal) — the badge just tells Adam it's shot. He then
                                moves it to Recorded, which removes it from the client portal. */}
                            {key === "record" && !isRecorded(card) && (
                              <button onClick={e => { e.stopPropagation(); setRecorded(card, true); }}
                                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] bg-[#22C55E]/10 text-[#22C55E] hover:bg-[#22C55E]/20 transition-colors font-medium ml-auto">
                                <Check size={9} /> Mark recorded
                              </button>
                            )}
                            {/* Marked-recorded card in Record → undo the mark, or move it out of the
                                portal. B-roll routes to the B-roll column, talking-head to Recorded
                                (same editing stage, split by card type). */}
                            {key === "record" && isRecorded(card) && (
                              <button onClick={e => { e.stopPropagation(); setRecorded(card, false); }}
                                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-[var(--faint)] hover:text-[var(--dim)] hover:bg-[var(--panel-2)] transition-colors ml-auto"
                                title="Undo — back to not recorded">↩ Unmark</button>
                            )}
                            {key === "record" && isRecorded(card) && (
                              <button onClick={e => { e.stopPropagation(); moveToColumn(card.id, COLUMNS.find(c => c.key === "recorded")!); }}
                                className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${isBr ? "bg-[#EC4899]/10 text-[#EC4899] hover:bg-[#EC4899]/20" : "bg-[#A855F7]/10 text-[#A855F7] hover:bg-[#A855F7]/20"}`}
                                title={`Move to ${isBr ? "B-roll" : "Recorded"} — removes it from the client portal`}>
                                {isBr ? "Move to B-roll →" : "Move to Recorded →"}
                              </button>
                            )}
                            {/* B-roll column → grab the reel to download in SnapInsta (for the sound). */}
                            {key === "broll" && ideaLink && (
                              <>
                                <button onClick={e => { e.stopPropagation(); navigator.clipboard.writeText(ideaLink); setCopiedReel(card.id); setTimeout(() => setCopiedReel(null), 1500); }}
                                  className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] bg-[#A855F7]/10 text-[#A855F7] hover:bg-[#A855F7]/20 transition-colors font-medium">
                                  {copiedReel === card.id ? <><Check size={9} /> Copied</> : <><Copy size={9} /> Copy reel</>}
                                </button>
                                <a href="https://snapinsta.to/en40" target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}
                                  className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] border border-[var(--line)] text-[var(--dim)] hover:text-[var(--text)] hover:border-[#A855F7]/50 transition-colors" title="Open SnapInsta to download the reel">
                                  <ExternalLink size={9} /> SnapInsta
                                </a>
                              </>
                            )}
                            {/* B-roll column → manual scheduled toggle (badge only, card stays put).
                                Filled when scheduled so it's obvious at a glance which clips are done. */}
                            {key === "broll" && (
                              <button onClick={e => { e.stopPropagation(); setScheduled(card, !isScheduled(card)); }}
                                className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium ml-auto transition-colors ${isScheduled(card) ? "bg-[var(--blue)] text-[var(--text)] hover:bg-[var(--blue)]/85" : "text-[var(--faint)] hover:text-[var(--ember)] hover:bg-[var(--blue)]/10"}`}
                                title={isScheduled(card) ? "Unmark scheduled" : "Mark scheduled"}>
                                <CalendarCheck size={9} /> {isScheduled(card) ? "Scheduled" : "Mark scheduled"}
                              </button>
                            )}
                            {(key === "ideas" || (key === "review" && !isBr)) && (
                              <button onClick={e => { e.stopPropagation(); moveToColumn(card.id, COLUMNS[colIdx + 1]); }}
                                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-[var(--faint)] hover:text-[var(--dim)] hover:bg-[var(--panel-2)] transition-colors ml-auto"
                                title={`Move to ${COLUMNS[colIdx + 1].label}`}>→</button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {cardsHere.length === 0 && (
                    <div className="flex items-center justify-center h-12 rounded-lg border border-dashed border-[var(--panel-2)] cursor-pointer hover:border-[var(--line)] transition-colors" onClick={() => setAddingStage(col.stage)}>
                      <p className="text-[10px] text-[var(--faint)]">Drop here or +</p>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {addingStage && <CardModal stage={addingStage} accountId={client.id} onSave={onCardSaved} onClose={() => setAddingStage(null)} />}
      {detailCard && <CardDetailModal card={detailCard} onGenerate={(c, notesOverride) => { setDetailCard(null); generateScript(c, notesOverride); }} onUpdate={onCardUpdated} onError={setBgError} trackSave={beginBgSave} resolvePosition={positionForStage} onClose={() => setDetailCard(null)} />}
      {reviewCard && <ReviewModal card={reviewCard} accountId={client.id} clientName={client.name} onSave={saveReviewAndMove} onClose={() => setReviewCard(null)} />}
      {confirmDelete && <ConfirmDelete title={confirmDelete.title} onCancel={() => setConfirmDelete(null)} onDelete={() => { deleteCard(confirmDelete.id); setConfirmDelete(null); }} />}

      {showRecorded && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 backdrop-blur-sm" onClick={() => setShowRecorded(false)}>
          <div className="w-full max-w-md max-h-[80vh] flex flex-col rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] shadow-2xl fade-in" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--panel-2)] flex-shrink-0">
              <div className="flex items-center gap-2">
                <Clapperboard size={14} className="text-[#A855F7]" />
                <span className="text-sm font-semibold text-[var(--text)]">Recorded by client</span>
                <span className="text-[10px] text-[var(--faint)] bg-[var(--panel-2)] rounded px-1.5 py-0.5">{recordedCards.length}</span>
              </div>
              <button onClick={() => setShowRecorded(false)} className="text-[var(--faint)] hover:text-[var(--text)] transition-colors"><X size={15} /></button>
            </div>
            <div className="flex flex-col gap-1.5 p-3 overflow-y-auto">
              {recordedCards.length === 0 ? (
                <p className="text-[12px] text-[var(--faint)] text-center py-8">Nothing marked recorded yet. When the client taps &ldquo;Done&rdquo; in their portal, it shows up here.</p>
              ) : recordedCards.map(card => {
                const inRecord = card.stage === "scripting"; // still in Record, not yet moved to the Recorded column
                // Same guard as the board: opening a generating/saving card here could fire a
                // second Generate on top of a running one.
                const busy = generating.has(card.id) || savingIds.has(card.id) || generatingState(getMeta(card.notes)) === "active";
                return (
                  <button key={card.id} disabled={busy}
                    onClick={() => { setShowRecorded(false); setDetailCard(card); }}
                    className="flex items-center justify-between gap-2 text-left rounded-lg border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 hover:border-[#A855F7]/50 transition-colors">
                    <span className="text-[12px] text-[var(--muted)] truncate flex-1">{card.title}</span>
                    {inRecord ? (
                      <span className="flex-shrink-0 rounded bg-[#22C55E]/10 border border-[#22C55E]/30 px-1.5 py-0.5 text-[10px] text-[#22C55E]">in Record</span>
                    ) : (
                      <span className="flex-shrink-0 rounded bg-[#A855F7]/10 border border-[#A855F7]/30 px-1.5 py-0.5 text-[10px] text-[#A855F7] capitalize">{card.stage}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Background-save failure toast — the popup that started the save is long closed */}
      {bgError && (
        <div className="fixed bottom-5 right-5 z-[70] max-w-sm rounded-lg border border-[#EF4444]/40 bg-[#1A1010] px-4 py-3 shadow-2xl fade-in">
          <p className="text-[11px] text-[#FCA5A5] leading-snug">{bgError}</p>
          <button onClick={() => setBgError(null)} className="mt-1.5 text-[10px] text-[var(--dim)] hover:text-[var(--text)] transition-colors">Dismiss</button>
        </div>
      )}
    </div>
  );
}
