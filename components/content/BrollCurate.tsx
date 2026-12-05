"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Loader2, Check, X, RefreshCw, Trash2, RotateCcw, Sparkles, Scissors, ChevronRight, Plus, CalendarClock, Download,
} from "lucide-react";

const ACCENT = "#F59E0B";

interface Clip {
  id: string; tags: string[]; description: string; folder: string;
  duration: number; inSec: number; outSec: number; sourceDuration: number;
  status: string; sourcePath: string; qualityNotes: string;
}
interface Counts { pending: number; approved: number; trashed: number; total: number; untagged: number; noPunch: number }

// Minimal dual-handle range (in seconds) for the in/out trim.
function DualRange({ min, max, a, b, onChange }: { min: number; max: number; a: number; b: number; onChange: (a: number, b: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<null | "a" | "b">(null);
  const span = Math.max(0.001, max - min);
  const pct = (v: number) => ((v - min) / span) * 100;
  const st = useRef({ a, b }); st.current = { a, b };
  useEffect(() => {
    const val = (x: number) => { const r = ref.current!.getBoundingClientRect(); return min + Math.min(1, Math.max(0, (x - r.left) / r.width)) * span; };
    const move = (e: PointerEvent) => {
      if (!drag.current) return;
      const v = val(e.clientX); const { a, b } = st.current;
      if (drag.current === "a") onChange(Math.max(min, Math.min(v, b - 0.5)), b);
      else onChange(a, Math.min(max, Math.max(v, a + 0.5)));
    };
    const up = () => { drag.current = null; };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
  }, [min, max, span, onChange]);
  return (
    <div ref={ref} className="relative h-6 select-none touch-none">
      <div className="absolute top-1/2 -translate-y-1/2 h-1.5 w-full rounded bg-[var(--line)]" />
      <div className="absolute top-1/2 -translate-y-1/2 h-1.5 rounded" style={{ left: `${pct(a)}%`, width: `${Math.max(0, pct(b) - pct(a))}%`, background: ACCENT }} />
      {(["a", "b"] as const).map(w => (
        <div key={w} onPointerDown={e => { (e.target as HTMLElement).setPointerCapture(e.pointerId); drag.current = w; }}
          className="absolute top-1/2 h-4 w-3 -translate-x-1/2 -translate-y-1/2 rounded-sm cursor-ew-resize border border-black/50 shadow"
          style={{ left: `${pct(w === "a" ? a : b)}%`, background: ACCENT }} />
      ))}
    </div>
  );
}

export default function BrollCurate({ onCounts }: { onCounts?: (c: Counts) => void }) {
  const [status, setStatus] = useState<"pending" | "approved" | "trashed" | "all">("pending");
  const [clips, setClips] = useState<Clip[]>([]);
  const [counts, setCounts] = useState<Counts>({ pending: 0, approved: 0, trashed: 0, total: 0, untagged: 0, noPunch: 0 });
  const [idx, setIdx] = useState(0);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pv, setPv] = useState(0); // preview cache-buster after re-cut
  const [tagging, setTagging] = useState(false);
  const [tagLog, setTagLog] = useState("");
  const [tagError, setTagError] = useState("");
  const [lastImport, setLastImport] = useState<{ iso: string; file: string } | null>(null);
  const [ingesting, setIngesting] = useState(false);
  const [ingestLog, setIngestLog] = useState("");

  const load = useCallback(async (st: string) => {
    setLoading(true);
    try {
      const r = await fetch(`/api/content/broll/curate?status=${st}`);
      const d = await r.json();
      setClips(d.clips ?? []);
      setCounts(d.counts); onCounts?.(d.counts);
      setLastImport(d.lastImport ?? null);
      setIdx(0);
    } finally { setLoading(false); }
  }, [onCounts]);
  useEffect(() => { load(status); }, [status, load]);

  const clip = clips[idx];
  const [draftTags, setDraftTags] = useState("");
  const [draftDesc, setDraftDesc] = useState("");
  const [inSec, setInSec] = useState(0);
  const [outSec, setOutSec] = useState(0);
  useEffect(() => {
    if (!clip) return;
    setDraftTags(clip.tags.join(", "));
    setDraftDesc(clip.description);
    setInSec(clip.inSec); setOutSec(clip.outSec || clip.inSec + clip.duration);
  }, [clip?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Live in/out preview: while the trim differs from the saved cut, the preview
  // streams the SOURCE clip looping [inSec, outSec] so Adam sees the trim before
  // committing the re-cut (instead of guessing then re-cutting to find out).
  const trimmed = !!clip && (Math.abs(inSec - clip.inSec) > 0.05 || Math.abs(outSec - (clip.outSec || clip.inSec + clip.duration)) > 0.05);
  const vRef = useRef<HTMLVideoElement>(null);
  const ioRef = useRef({ inSec, outSec });
  ioRef.current = { inSec, outSec };
  useEffect(() => {
    const v = vRef.current;
    if (!v || !clip || !trimmed) return;
    try { v.currentTime = ioRef.current.inSec; } catch {}
    const onTime = () => {
      const { inSec: a, outSec: b } = ioRef.current;
      if (v.currentTime >= b || v.currentTime < a - 0.2) { try { v.currentTime = a; } catch {} }
    };
    v.addEventListener("timeupdate", onTime);
    return () => v.removeEventListener("timeupdate", onTime);
  }, [trimmed, clip?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const next = (d: number) => setIdx(i => Math.min(Math.max(0, i + d), Math.max(0, clips.length - 1)));

  const act = async (action: "approve" | "trash" | "reset") => {
    if (!clip) return;
    setBusy(true);
    try {
      // If the handles were dragged but Re-cut wasn't clicked, apply the trim
      // before approving — so approving can never ship the un-recut clip.
      if (action === "approve" && trimmed) {
        const ok = await applyRecut();
        if (!ok) return; // re-cut failed — don't approve a mis-cut clip
      }
      await fetch("/api/content/broll/curate/action", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: clip.id, action }) });
      // remove from the current (filtered) list and advance
      setClips(prev => {
        const nx = prev.filter(c => c.id !== clip.id);
        setIdx(i => Math.min(i, Math.max(0, nx.length - 1)));
        return nx;
      });
      setCounts(c => {
        const n = { ...c };
        if (action === "approve") n.approved++;
        if (action === "trash") n.trashed++;
        if (status === "pending") n.pending = Math.max(0, n.pending - 1);
        onCounts?.(n); return n;
      });
    } finally { setBusy(false); }
  };

  const saveEdits = async () => {
    if (!clip) return;
    const tags = draftTags.split(",").map(t => t.trim().toLowerCase()).filter(Boolean);
    await fetch("/api/content/broll/curate/edit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: clip.id, tags, description: draftDesc }) });
    setClips(prev => prev.map(c => c.id === clip.id ? { ...c, tags, description: draftDesc } : c));
  };

  // The actual re-cut network call. Returns true on success. Does NOT toggle
  // `busy` so callers (the button, and approve) can manage it themselves.
  const applyRecut = async (): Promise<boolean> => {
    if (!clip) return false;
    const r = await fetch("/api/content/broll/curate/adjust", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: clip.id, inSec: +inSec.toFixed(2), outSec: +outSec.toFixed(2) }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { alert(`Re-cut failed: ${d.error}`); return false; }
    setPv(v => v + 1); // bust the proxy cache
    setClips(prev => prev.map(c => c.id === clip.id ? { ...c, inSec, outSec, duration: +(outSec - inSec).toFixed(2) } : c));
    return true;
  };

  const recut = async () => {
    setBusy(true);
    try { await applyRecut(); } finally { setBusy(false); }
  };

  // Durable tagging: the job runs DETACHED on the server (pid + log file), so we
  // just poll its status. It survives navigating away or reloading — on mount we
  // re-attach to any running job below.
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startPolling = useCallback(() => {
    if (pollRef.current) return;
    pollRef.current = setInterval(async () => {
      try {
        const r = await fetch("/api/content/broll/curate/tag");
        const d = await r.json();
        setTagLog(d.log || "");
        if (!d.running) {
          if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
          setTagging(false);
          if (d.failed) {
            setTagError((d.log || "").split("\n").filter(Boolean).slice(-6).join("\n"));
          } else {
            setTagError("");
            setStatus("pending"); load("pending"); // newly-tagged clips show up as pending
          }
        }
      } catch {}
    }, 5000);
  }, [load]);

  // Re-attach to a running tag job on mount (survives navigation / reload).
  useEffect(() => {
    fetch("/api/content/broll/curate/tag").then(r => r.json()).then(d => {
      if (d.running) { setTagging(true); setTagLog(d.log || ""); startPolling(); }
    }).catch(() => {});
    return () => { if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; } };
  }, [startPolling]);

  // Both "Add all clips" (manual) and "AI tag" run as the same detached durable
  // job (shared pid/log), so they survive navigation/reload and use one poller.
  const runJob = async (route: string) => {
    setTagging(true); setTagLog(""); setTagError("");
    try { await fetch(route, { method: "POST" }); } catch {}
    startPolling();
  };
  const tagNew = () => runJob("/api/content/broll/curate/tag");
  const addAll = () => runJob("/api/content/broll/curate/add-all");

  // Pull new b-roll from iCloud into _new-raw, then refresh so the new clips show up to curate.
  const ingestBroll = async () => {
    setIngesting(true); setIngestLog("");
    try {
      const res = await fetch("/api/content/broll/ingest", { method: "POST" });
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n"); buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const chunk = JSON.parse(line.slice(6)) as { type: string; text?: string };
          if (chunk.type === "phase" || chunk.type === "output" || chunk.type === "error") {
            setIngestLog(l => (l + (chunk.text ?? "")).slice(-3000));
          }
        }
      }
    } catch (e) {
      setIngestLog(l => l + `\n${String(e)}`);
    } finally {
      setIngesting(false);
      load(status); // picks up the freshly-ingested _new-raw clips (noPunch/untagged counts)
    }
  };

  // Add another punch from the SAME clip (for 2+ b-roll moments). Fast → sync.
  const [adding, setAdding] = useState(false);
  const [focusId, setFocusId] = useState<string | null>(null);
  const addFrom = async () => {
    if (!clip) return;
    setAdding(true);
    try {
      const r = await fetch("/api/content/broll/curate/add-from", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: clip.id }) });
      const d = await r.json();
      if (r.ok && d.added?.[0]) { setStatus("pending"); await load("pending"); setFocusId(d.added[0]); }
    } finally { setAdding(false); }
  };
  // Focus a just-added punch once the reloaded list contains it.
  useEffect(() => {
    if (!focusId) return;
    const i = clips.findIndex(c => c.id === focusId);
    if (i >= 0) { setIdx(i); setFocusId(null); }
  }, [clips, focusId]);

  // Category folders + filing: move the source out of _new-raw into a category
  // so it's organized and _new-raw stays clean.
  const [folders, setFolders] = useState<string[]>([]);
  useEffect(() => { fetch("/api/content/broll/curate/folders").then(r => r.json()).then(d => setFolders(d.folders ?? [])).catch(() => {}); }, []);
  const organize = async (folder: string) => {
    if (!clip || !folder) return;
    setBusy(true);
    try {
      const r = await fetch("/api/content/broll/curate/organize", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: clip.id, folder }) });
      const d = await r.json();
      if (!r.ok) { alert(`Move failed: ${d.error}`); return; }
      setClips(prev => prev.map(c => c.id === clip.id ? { ...c, folder } : c));
      if (!folders.includes(folder)) setFolders(f => [...f, folder].sort((a, b) => a.localeCompare(b)));
    } finally { setBusy(false); }
  };

  // keyboard
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT" || (e.target as HTMLElement)?.tagName === "TEXTAREA") return;
      if (e.key === "j") { e.preventDefault(); next(1); }
      else if (e.key === "k") { e.preventDefault(); next(-1); }
      else if (e.key === "a") { e.preventDefault(); act(status === "trashed" ? "reset" : "approve"); }
      else if (e.key === "t") { e.preventDefault(); act("trash"); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [clip, status]); // eslint-disable-line react-hooks/exhaustive-deps


  return (
    <div className="flex flex-col h-full">
      {/* Header: status tabs + tag button */}
      <div className="flex items-center justify-between px-1 pb-3">
        <div className="flex items-center gap-1">
          {(["pending", "approved", "trashed", "all"] as const).map(s => (
            <button key={s} onClick={() => setStatus(s)}
              className={`rounded-md px-2.5 py-1.5 text-xs capitalize transition-colors ${status === s ? "bg-[#F59E0B]/15 text-[#F59E0B]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}>
              {s}{s !== "all" && <span className="ml-1 text-[10px] opacity-70">{counts[s]}</span>}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          {lastImport && (
            <span title={`Most recent import: ${lastImport.file}`}
              className="flex items-center gap-1.5 rounded-md border border-[var(--panel-2)] bg-[var(--panel-2)] px-2.5 py-1.5 text-[11px] text-[var(--dim)]">
              <CalendarClock size={12} className="text-[#F59E0B]" />
              <span className="text-[var(--faint)]">Last import</span>
              <span className="text-[var(--muted)] tabular-nums">
                {new Date(lastImport.iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
              </span>
            </span>
          )}
          <button onClick={() => load(status)} className="text-[var(--faint)] hover:text-[var(--dim)] transition-colors p-1.5"><RefreshCw size={12} className={loading ? "animate-spin" : ""} /></button>
          {/* Ingest new b-roll from iCloud → _new-raw, then curate below */}
          <button onClick={ingestBroll} disabled={ingesting || tagging} title="Pull new b-roll from the iCloud B-Roll folder"
            className="flex items-center gap-1.5 rounded-md border border-[var(--line)] px-2.5 py-1.5 text-xs text-[var(--dim)] hover:text-[var(--text)] disabled:opacity-40 transition-colors">
            {ingesting ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />} {ingesting ? "Ingesting…" : "Ingest from iCloud"}
          </button>
          {/* AI tag (secondary) — only when AI hasn't tried a clip yet */}
          {counts.untagged > 0 && (
            <button onClick={tagNew} disabled={tagging} title="AI-tag — finds moments + tags (uses your Claude subscription)"
              className="flex items-center gap-1.5 rounded-md border border-[var(--line)] px-2.5 py-1.5 text-xs text-[var(--dim)] hover:text-[var(--text)] disabled:opacity-40 transition-colors">
              {tagging ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />} AI tag
            </button>
          )}
          {/* Add all clips (manual — one punch per clip, Adam trims + tags) */}
          <button onClick={addAll} disabled={tagging || counts.noPunch === 0}
            title={counts.noPunch === 0 ? "All clips already added" : `${counts.noPunch} clip(s) without a punch`}
            className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium text-[var(--ink-on-blue)] disabled:opacity-40 transition-colors" style={{ background: ACCENT }}>
            {tagging ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}
            {tagging ? "Working…" : counts.noPunch > 0 ? `Add ${counts.noPunch} clip${counts.noPunch === 1 ? "" : "s"}` : "Add clips"}
          </button>
        </div>
      </div>

      {!tagging && tagError && (
        <div className="mb-3 rounded-lg border border-[#EF4444]/30 bg-[#EF4444]/5 px-3 py-2 text-xs text-[#EF4444]">
          <p className="font-semibold mb-1">Tagging failed</p>
          <pre className="text-[10px] whitespace-pre-wrap text-[#EF4444]/80 max-h-24 overflow-y-auto">{tagError}</pre>
        </div>
      )}
      {!tagging && counts.noPunch > 0 && (
        <div className="mb-3 rounded-lg border border-[#F59E0B]/25 bg-[#F59E0B]/5 px-3 py-2 text-xs text-[#F59E0B] flex items-center gap-2">
          <Plus size={13} className="flex-shrink-0" />
          <span><span className="font-semibold">{counts.noPunch} clip{counts.noPunch === 1 ? "" : "s"}</span> in <span className="font-mono">_new-raw</span> not added yet — hit &ldquo;Add {counts.noPunch} clip{counts.noPunch === 1 ? "" : "s"}&rdquo;, then trim &amp; tag each.</span>
        </div>
      )}
      {tagging && (
        <div className="mb-3">
          <div className="flex items-center gap-2 text-xs text-[#F59E0B] mb-1.5">
            <Loader2 size={12} className="animate-spin" />
            <span>Tagging in progress — keep this running; it survives navigating away or reloading.</span>
          </div>
          {tagLog && <pre className="rounded-lg border border-[var(--panel-2)] bg-[var(--bg)] px-3 py-2 text-[10px] text-[var(--dim)] font-mono whitespace-pre-wrap max-h-28 overflow-y-auto">{tagLog}</pre>}
        </div>
      )}
      {(ingesting || ingestLog) && (
        <div className="mb-3">
          {ingesting && (
            <div className="flex items-center gap-2 text-xs text-[#F59E0B] mb-1.5">
              <Loader2 size={12} className="animate-spin" /> <span>Ingesting b-roll from iCloud…</span>
            </div>
          )}
          {ingestLog && <pre className="rounded-lg border border-[var(--panel-2)] bg-[var(--bg)] px-3 py-2 text-[10px] text-[var(--dim)] font-mono whitespace-pre-wrap max-h-28 overflow-y-auto">{ingestLog}</pre>}
        </div>
      )}

      {/* Body: list | detail */}
      <div className="flex-1 grid grid-cols-[minmax(0,1fr)_360px] gap-3 min-h-0">
        <div className="rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)] overflow-y-auto">
          <p className="px-3 py-2 text-[10px] uppercase tracking-wider text-[var(--faint)] sticky top-0 bg-[var(--panel-2)] flex items-center justify-between">
            <span>{clips.length} clip{clips.length === 1 ? "" : "s"}</span>
            <span className="text-[var(--faint)] normal-case">j/k move · a {status === "trashed" ? "restore" : "approve"} · t trash</span>
          </p>
          {clips.length === 0 && !loading && (
            <div className="px-3 py-8 text-center">
              <p className="text-[11px] text-[var(--faint)]">{status === "pending" ? "No clips to curate. Hit “Tag new clips” to process _new-raw." : `No ${status} clips.`}</p>
            </div>
          )}
          {clips.map((c, j) => (
            <button key={c.id} onClick={() => setIdx(j)}
              className={`w-full text-left px-3 py-2 border-b border-[var(--panel-2)] transition-colors flex items-center gap-2 ${j === idx ? "bg-[#F59E0B]/10" : "hover:bg-[var(--panel-2)]"}`}>
              <span className="text-[10px] text-[var(--faint)] w-9 tabular-nums flex-shrink-0">{c.duration.toFixed(1)}s</span>
              <span className={`text-[11px] truncate flex-1 ${j === idx ? "text-[var(--text)]" : "text-[var(--muted)]"}`}>{c.tags.slice(0, 4).join(", ") || c.id}</span>
              <span className="text-[9px] text-[var(--faint)] flex-shrink-0">{c.folder}</span>
              <ChevronRight size={12} className={j === idx ? "text-[#F59E0B]" : "text-[var(--faint)]"} />
            </button>
          ))}
        </div>

        {/* Detail */}
        <div className="rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)] overflow-y-auto">
          {!clip ? <p className="px-3 py-4 text-[11px] text-[var(--faint)]">Select a clip.</p> : (
            <div className="flex flex-col">
              <div className="relative bg-black aspect-[9/16] max-h-[300px] overflow-hidden flex items-center justify-center">
                {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                <video ref={vRef} key={`${clip.id}-${trimmed ? "src" : "cut"}-${pv}`}
                  src={trimmed ? `/api/content/broll/stream?punch=${encodeURIComponent(clip.id)}&source=1` : `/api/content/broll/stream?punch=${encodeURIComponent(clip.id)}&v=${pv}`}
                  autoPlay muted loop playsInline className="h-full w-full object-contain" />
                <span className="absolute top-2 left-2 text-[9px] text-[var(--text)]/80 bg-black/50 rounded px-1.5 py-0.5 capitalize">{clip.status}</span>
                {trimmed && <span className="absolute top-2 right-2 text-[9px] text-[var(--ink-on-blue)] font-semibold rounded px-1.5 py-0.5" style={{ background: ACCENT }}>Preview {(outSec - inSec).toFixed(1)}s</span>}
              </div>
              <div className="p-3 space-y-3">
                {/* In/out trim (re-cut) */}
                {clip.sourceDuration > 0 && (
                  <div className="rounded-lg border border-[var(--panel-2)] p-2.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] uppercase tracking-wider text-[var(--faint)]">In / out</span>
                      <span className="text-[10px] text-[var(--dim)]">{inSec.toFixed(1)}–{outSec.toFixed(1)}s · {(outSec - inSec).toFixed(1)}s</span>
                    </div>
                    <DualRange min={0} max={clip.sourceDuration} a={inSec} b={outSec}
                      onChange={(a, b) => {
                        // Scrub the preview to whichever handle moved, so the drag shows live.
                        const v = vRef.current;
                        if (v) { const t = Math.abs(a - inSec) >= Math.abs(b - outSec) ? a : Math.max(a, b - 0.06); try { v.currentTime = t; } catch {} }
                        setInSec(a); setOutSec(b);
                      }} />
                    {trimmed ? (
                      <button onClick={recut} disabled={busy} className="w-full flex items-center justify-center gap-1.5 rounded-md bg-[#F59E0B] py-2 text-xs font-semibold text-black hover:bg-[#FBBF24] disabled:opacity-40 transition-colors">
                        {busy ? <Loader2 size={11} className="animate-spin" /> : <Scissors size={11} />} Re-cut to {(outSec - inSec).toFixed(1)}s
                      </button>
                    ) : (
                      <p className="text-[9px] text-[var(--faint)] text-center">Drag the handles to preview the trim, then Re-cut to apply.</p>
                    )}
                  </div>
                )}

                {/* Tags + description */}
                <div>
                  <p className="text-[10px] uppercase tracking-wider text-[var(--faint)] mb-1">Tags</p>
                  <input value={draftTags} onChange={e => setDraftTags(e.target.value)} onBlur={saveEdits}
                    placeholder="comma, separated, tags"
                    className="w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-2 py-1.5 text-[11px] text-[var(--muted)] outline-none focus:border-[#F59E0B]/40" />
                </div>
                <div>
                  <p className="text-[10px] uppercase tracking-wider text-[var(--faint)] mb-1">Description</p>
                  <textarea value={draftDesc} onChange={e => setDraftDesc(e.target.value)} onBlur={saveEdits} rows={2}
                    className="w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-2 py-1.5 text-[11px] text-[var(--muted)] outline-none focus:border-[#F59E0B]/40 resize-none" />
                </div>
                {/* Category folder — file the source out of _new-raw when done */}
                <div>
                  <p className="text-[10px] uppercase tracking-wider text-[var(--faint)] mb-1">Category folder</p>
                  <select
                    value={folders.includes(clip.folder) ? clip.folder : ""}
                    onChange={e => {
                      const v = e.target.value;
                      if (v === "__new__") { const name = prompt("New category name:")?.trim(); if (name) organize(name); }
                      else if (v) organize(v);
                    }}
                    disabled={busy}
                    className="w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-2 py-1.5 text-[11px] text-[var(--muted)] outline-none focus:border-[#F59E0B]/40 disabled:opacity-40">
                    <option value="">Not filed yet</option>
                    {folders.map(f => <option key={f} value={f}>{f}</option>)}
                    <option value="__new__">+ New category…</option>
                  </select>
                  {folders.includes(clip.folder)
                    ? <p className="text-[9px] text-[#22C55E] mt-0.5">✓ Filed in {clip.folder}</p>
                    : <p className="text-[9px] text-[var(--faint)] mt-0.5">Pick a category to file it (moves it out of _new-raw).</p>}
                </div>
                {clip.qualityNotes && <p className="text-[10px] text-[var(--faint)]">⚠ {clip.qualityNotes}</p>}

                {/* Actions */}
                <div className="flex gap-2 pt-1">
                  {clip.status === "approved" ? (
                    <button onClick={() => act("trash")} disabled={busy} className="flex-1 flex items-center justify-center gap-1.5 rounded-lg border border-[#EF4444]/30 py-2 text-xs text-[#EF4444] hover:bg-[#EF4444]/10 disabled:opacity-40 transition-colors"><Trash2 size={12} /> Trash</button>
                  ) : clip.status === "trashed" ? (
                    <button onClick={() => act("reset")} disabled={busy} className="flex-1 flex items-center justify-center gap-1.5 rounded-lg border border-[var(--line)] py-2 text-xs text-[var(--dim)] hover:text-[var(--text)] disabled:opacity-40 transition-colors"><RotateCcw size={12} /> Restore to pending</button>
                  ) : (
                    <>
                      <button onClick={() => act("approve")} disabled={busy} className="flex-1 flex items-center justify-center gap-1.5 rounded-lg border border-[#22C55E]/30 py-2 text-xs text-[#22C55E] hover:bg-[#22C55E]/10 disabled:opacity-40 transition-colors"><Check size={12} /> Approve</button>
                      <button onClick={() => act("trash")} disabled={busy} className="flex-1 flex items-center justify-center gap-1.5 rounded-lg border border-[#EF4444]/30 py-2 text-xs text-[#EF4444] hover:bg-[#EF4444]/10 disabled:opacity-40 transition-colors"><Trash2 size={12} /> Trash</button>
                    </>
                  )}
                </div>

                {/* Another b-roll moment from the same clip → new punch to trim */}
                <button onClick={addFrom} disabled={adding}
                  className="w-full flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-[var(--line)] py-2 text-xs text-[var(--faint)] hover:text-[#aaa] disabled:opacity-40 transition-colors">
                  {adding ? <Loader2 size={11} className="animate-spin" /> : <Plus size={11} />} Add another from this clip
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
