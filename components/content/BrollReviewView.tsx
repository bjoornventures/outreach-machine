"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useClient } from "@/components/content/ClientContext";
import {
  Film, Loader2, Check, X, RefreshCw, Trash2, RotateCcw, RotateCw,
  Search, Save, Sliders, ChevronRight, Pin, Scissors,
} from "lucide-react";
import BrollCurate from "@/components/content/BrollCurate";

const ACCENT = "#F59E0B"; // b-roll family (matches the curator)
const FPS = 30;
const MIN_WIN = 15; // 0.5s minimum cutaway

interface PunchMeta { id: string; tags: string[]; description: string; folder: string; duration: number }
interface Cue {
  id: string; punchId: string; startFrame: number; endFrame: number; holdSec: number;
  sourceStartSec: number; sourceEndSec: number; punchDur: number; pinned: boolean; rotation: number;
  rationale: string; triggerWordIndex: number | null; triggerWord: string;
  tags: string[]; description: string; alternates: PunchMeta[];
  _removed?: boolean;
}
interface Word { word: string; frame: number; endFrame: number }
interface Composition { id: string; sourceFile: string; compEndFrame: number; words: Word[]; cues: Cue[] }
interface ProjectRow { name: string; cueCount: number; compCount: number; mtime: string }

function slugOf(name: string) {
  return name.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}

// Dual-handle trim over the b-roll CLIP's own length: left handle = where in the
// clip it starts playing, right handle = where it ends (which sets how long the
// cutaway shows). The cutaway's position in the script is anchored elsewhere.
function TrimSlider({ domainMin, domainMax, start, end, minGap, onChange }: {
  domainMin: number; domainMax: number; start: number; end: number; minGap: number; onChange: (s: number, e: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<null | "start" | "end">(null);
  const span = Math.max(0.0001, domainMax - domainMin);
  const pct = (v: number) => ((v - domainMin) / span) * 100;
  const stateRef = useRef({ start, end });
  stateRef.current = { start, end };

  useEffect(() => {
    const valAt = (clientX: number) => {
      const r = ref.current!.getBoundingClientRect();
      const x = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
      return domainMin + x * span;
    };
    const move = (e: PointerEvent) => {
      if (!drag.current) return;
      const v = valAt(e.clientX);
      const { start: s, end: en } = stateRef.current;
      if (drag.current === "start") onChange(Math.max(domainMin, Math.min(v, en - minGap)), en);
      else onChange(s, Math.min(domainMax, Math.max(v, s + minGap)));
    };
    const up = () => { drag.current = null; };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
  }, [domainMin, domainMax, span, minGap, onChange]);

  return (
    <div ref={ref} className="relative h-6 select-none touch-none">
      <div className="absolute top-1/2 -translate-y-1/2 h-1.5 w-full rounded bg-[var(--line)]" />
      <div className="absolute top-1/2 -translate-y-1/2 h-1.5 rounded" style={{ left: `${pct(start)}%`, width: `${Math.max(0, pct(end) - pct(start))}%`, background: ACCENT }} />
      {(["start", "end"] as const).map(which => (
        <div key={which}
          onPointerDown={e => { (e.target as HTMLElement).setPointerCapture(e.pointerId); drag.current = which; }}
          className="absolute top-1/2 h-4 w-3 -translate-x-1/2 -translate-y-1/2 rounded-sm cursor-ew-resize border border-black/50 shadow"
          style={{ left: `${pct(which === "start" ? start : end)}%`, background: ACCENT }} />
      ))}
    </div>
  );
}

export default function BrollReviewView() {
  const { client } = useClient();

  const [mode, setMode] = useState<"review" | "curate">("review");
  const [curatePending, setCuratePending] = useState(0);

  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [project, setProject] = useState<string>("");
  const [comps, setComps] = useState<Composition[]>([]);
  const [loading, setLoading] = useState(false);
  const [compIdx, setCompIdx] = useState(0);
  const [cueIdx, setCueIdx] = useState(0);

  const [timing, setTiming] = useState({ leadIn: 0.4, chainGap: 1.5, minHold: 2.0 });
  const [showTiming, setShowTiming] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [draftRestored, setDraftRestored] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string>("");

  const draftKey = (name: string) => `broll-draft:${name}`;

  const [libQuery, setLibQuery] = useState("");
  const [libResults, setLibResults] = useState<PunchMeta[]>([]);
  const [libOpen, setLibOpen] = useState(false);
  const [libFolders, setLibFolders] = useState<string[]>([]); // category folders, for browse-by-folder
  const [libFolder, setLibFolder] = useState(""); // "" = all folders
  const [addingAtWord, setAddingAtWord] = useState<number | null>(null); // word index when adding a new cutaway
  const [previewError, setPreviewError] = useState(false); // clip proxy didn't load (usually the drive is unmounted)

  const videoRef = useRef<HTMLVideoElement>(null);

  const loadProjects = useCallback(async () => {
    if (!client) return;
    const r = await fetch(`/api/content/broll/list?client_slug=${encodeURIComponent(slugOf(client.name))}`);
    const d = await r.json();
    setProjects(d.projects ?? []);
    if ((d.projects ?? []).length && !project) setProject(d.projects[0].name);
  }, [client, project]);
  useEffect(() => { loadProjects(); }, [loadProjects]);

  // Library tab badge = clips needing attention (to curate + untagged in _new-raw).
  useEffect(() => {
    fetch("/api/content/broll/curate?status=pending").then(r => r.json()).then(d => setCuratePending((d.counts?.pending ?? 0) + (d.counts?.noPunch ?? 0))).catch(() => {});
  }, [mode]);

  const loadReview = useCallback(async (name: string, opts?: { ignoreDraft?: boolean }) => {
    if (!name) return;
    setLoading(true);
    try {
      const r = await fetch(`/api/content/broll/review?project=${encodeURIComponent(name)}`);
      const d = await r.json();
      // Keep every clip (even ones with no cutaways) so Adam can add B-roll to a
      // clip the matcher missed entirely.
      let server: Composition[] = (d.compositions ?? []);
      // Overlay any locally-saved draft so unsaved edits survive reload/navigation.
      let restored = false;
      if (!opts?.ignoreDraft && typeof window !== "undefined") {
        try {
          const raw = localStorage.getItem(draftKey(name));
          if (raw) {
            const draft = JSON.parse(raw) as { comps: { id: string; cues: Cue[] }[]; timing?: typeof timing };
            const byId = new Map(draft.comps.map(c => [c.id, c.cues]));
            server = server.map(c => byId.has(c.id) ? { ...c, cues: byId.get(c.id)! } : c);
            if (draft.timing) setTiming(draft.timing);
            restored = draft.comps.length > 0;
          }
        } catch {}
      }
      setComps(server);
      loadedProjectRef.current = name; // the project the current comps belong to
      setCompIdx(0); setCueIdx(0); setDirty(restored); setDraftRestored(restored); setSaveMsg("");
    } finally { setLoading(false); }
  }, []);
  // Flush the outgoing project's draft before loading the next one.
  useEffect(() => { if (project) { flushDraft(); loadReview(project); } }, [project, loadReview]); // eslint-disable-line react-hooks/exhaustive-deps

  const comp = comps[compIdx];
  const cues = comp?.cues ?? [];
  const cue = cues[cueIdx];

  // Persist the working edits locally (debounced) + flush on unmount/reload, so
  // Adam can review every clip across navigation and hit Save once at the end.
  // Keyed by the LOADED project (not the selector) so switching never corrupts.
  const loadedProjectRef = useRef("");
  const latest = useRef({ comps, timing, dirty });
  latest.current = { comps, timing, dirty };
  const flushDraft = useCallback(() => {
    const lp = loadedProjectRef.current;
    const { comps, timing, dirty } = latest.current;
    if (!lp || !dirty || typeof window === "undefined") return;
    try { localStorage.setItem(draftKey(lp), JSON.stringify({ ts: Date.now(), comps: comps.map(c => ({ id: c.id, cues: c.cues })), timing })); } catch {}
  }, []);
  useEffect(() => { if (!dirty) return; const t = setTimeout(flushDraft, 400); return () => clearTimeout(t); }, [comps, timing, dirty, flushDraft]);
  useEffect(() => {
    window.addEventListener("beforeunload", flushDraft);
    return () => { window.removeEventListener("beforeunload", flushDraft); flushDraft(); };
  }, [flushDraft]);

  const discardDraft = () => {
    try { localStorage.removeItem(draftKey(project)); } catch {}
    setDraftRestored(false);
    loadReview(project, { ignoreDraft: true });
  };

  const mutateCue = (fn: (c: Cue) => Cue) => {
    setComps(prev => prev.map((cp, i) => i !== compIdx ? cp : { ...cp, cues: cp.cues.map((c, j) => j !== cueIdx ? c : fn(c)) }));
    setDirty(true);
  };
  const removeCue = () => { mutateCue(c => ({ ...c, _removed: true })); advance(1); };
  const restoreCue = () => mutateCue(c => ({ ...c, _removed: false }));
  const swapTo = (p: PunchMeta) => {
    mutateCue(c => ({
      ...c, punchId: p.id, tags: p.tags, description: p.description,
      punchDur: p.duration || c.punchDur, holdSec: +((p.duration || c.holdSec).toFixed(2)),
      // a swapped clip re-places automatically (un-pin) since its length differs
      pinned: false, sourceStartSec: 0, sourceEndSec: p.duration || c.sourceEndSec,
      alternates: [{ id: c.punchId, tags: c.tags, description: c.description, folder: "", duration: c.holdSec }, ...c.alternates.filter(a => a.id !== p.id)].slice(0, 4),
      _removed: false,
    }));
    setLibOpen(false);
  };

  // Trim the b-roll CLIP (dual handle over the clip's own length): left = which
  // part of the video starts playing, right = where it ends / how long. The
  // cutaway's appearance in the script (startFrame) stays anchored — only the
  // timeline END shifts to match the new clip length.
  const onTrim = (srcStart: number, srcEnd: number) => {
    mutateCue(c => {
      const compEndF = comp?.compEndFrame && comp.compEndFrame > c.startFrame ? comp.compEndFrame : Infinity;
      let s = Math.max(0, srcStart);
      let e = Math.min(c.punchDur, srcEnd);
      // Cap the window so the cutaway never runs past the end of the talking head.
      const maxWinSec = (compEndF - c.startFrame) / FPS;
      if (e - s > maxWinSec) e = s + maxWinSec;
      const winFrames = Math.max(MIN_WIN, Math.round((e - s) * FPS));
      return { ...c, sourceStartSec: s, sourceEndSec: s + winFrames / FPS, endFrame: c.startFrame + winFrames, pinned: true };
    });
  };
  // Start: move where the cutaway appears in the script (earlier / later for
  // timing & context), keeping its length and which part of the clip plays.
  const onStart = (newStart: number) => {
    mutateCue(c => {
      const win = c.endFrame - c.startFrame;
      const compEndF = comp?.compEndFrame && comp.compEndFrame > 0 ? comp.compEndFrame : (newStart + win);
      let start = Math.max(0, newStart);
      let end = start + win;
      if (end > compEndF) { end = compEndF; start = Math.max(0, end - win); }
      return { ...c, startFrame: start, endFrame: end, pinned: true };
    });
  };
  // Rotate the clip 90° CW (corrects sideways footage). Independent of timing.
  const onRotate = () => mutateCue(c => ({ ...c, rotation: (((c.rotation ?? 0) + 90) % 360) }));

  // Add a brand-new cutaway anchored on a word in the script (for spots the
  // matcher missed, e.g. "work"). Placed auto-style (lead-in + chaining apply on
  // save) so it behaves like the matched cues; Adam can then trim/move/rotate it.
  const addCue = (p: PunchMeta, wordIdx: number) => {
    if (!comp) return;
    const word = comp.words[wordIdx];
    if (!word) return;
    const start = Math.max(0, word.frame - Math.round(timing.leadIn * FPS));
    const punchFrames = Math.round((p.duration || 2) * FPS);
    const compEndF = comp.compEndFrame && comp.compEndFrame > 0 ? comp.compEndFrame : start + punchFrames;
    const end = Math.min(start + punchFrames, compEndF);
    const newCue: Cue = {
      id: `broll-add-${Date.now()}`, punchId: p.id, startFrame: start, endFrame: end,
      holdSec: +(((end - start) / FPS).toFixed(2)), sourceStartSec: 0, sourceEndSec: (end - start) / FPS,
      punchDur: p.duration || (end - start) / FPS, pinned: false, rotation: 0,
      rationale: "added manually", triggerWordIndex: wordIdx, triggerWord: word.word,
      tags: p.tags, description: p.description, alternates: [],
    };
    const sorted = [...comp.cues, newCue].sort((a, b) => a.startFrame - b.startFrame);
    setComps(prev => prev.map((cp, i) => i !== compIdx ? cp : { ...cp, cues: sorted }));
    setCueIdx(sorted.findIndex(c => c.id === newCue.id));
    setDirty(true);
    setLibOpen(false); setAddingAtWord(null);
  };
  const openAddAt = (wordIdx: number) => { setAddingAtWord(wordIdx); setLibQuery(""); setLibResults([]); setLibOpen(true); };
  const closeLib = () => { setLibOpen(false); setAddingAtWord(null); };

  // Move to the next/previous cutaway in order; at a clip's end, step to the
  // first cutaway of the next clip. Computes the target and sets both indices
  // directly (no nested setState — that was double-running and skipping a clip).
  const advance = useCallback((dir: number) => {
    const list = comps[compIdx]?.cues ?? [];
    const next = cueIdx + dir;
    if (next >= 0 && next < list.length) { setCueIdx(next); return; }
    const n = compIdx + dir;
    if (n >= 0 && n < comps.length) {
      setCompIdx(n);
      setCueIdx(dir > 0 ? 0 : Math.max(0, comps[n].cues.length - 1));
    }
    // else: at the very first/last cutaway — stay put.
  }, [comps, compIdx, cueIdx]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (libOpen || (e.target as HTMLElement)?.tagName === "INPUT") return;
      if (e.key === "j") { e.preventDefault(); advance(1); }
      else if (e.key === "k") { e.preventDefault(); advance(-1); }
      else if (e.key === "a") { e.preventDefault(); advance(1); }
      else if (e.key === "r") { e.preventDefault(); cue?._removed ? restoreCue() : removeCue(); }
      else if (e.key === "s") { e.preventDefault(); setLibOpen(true); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [advance, cue, libOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!libOpen) return;
    const t = setTimeout(async () => {
      const r = await fetch(`/api/content/broll/library?q=${encodeURIComponent(libQuery)}${libFolder ? `&folder=${encodeURIComponent(libFolder)}` : ""}`);
      const d = await r.json();
      setLibResults(d.results ?? []);
    }, 200);
    return () => clearTimeout(t);
  }, [libQuery, libFolder, libOpen]);

  // Load the category folders + reset the folder filter each time the picker opens.
  useEffect(() => {
    if (!libOpen) return;
    setLibFolder("");
    fetch("/api/content/broll/curate/folders").then(r => r.json()).then(d => setLibFolders(d.folders ?? [])).catch(() => {});
  }, [libOpen]);

  // Reset the preview-error flag when the focused clip changes.
  useEffect(() => { setPreviewError(false); }, [cue?.punchId]);

  // Loop the focused preview within the trimmed source window.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !cue) return;
    const onTime = () => { if (v.currentTime >= (cue.sourceEndSec || cue.punchDur) - 0.05 || v.currentTime < cue.sourceStartSec - 0.05) v.currentTime = cue.sourceStartSec || 0; };
    v.currentTime = cue.sourceStartSec || 0;
    v.addEventListener("timeupdate", onTime);
    return () => v.removeEventListener("timeupdate", onTime);
  }, [cue?.id, cue?.punchId, cue?.sourceStartSec, cue?.sourceEndSec]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!project) return;
    setSaving(true); setSaveMsg("");
    try {
      const compositions: Record<string, object[]> = {};
      for (const cp of comps) {
        compositions[cp.id] = cp.cues.filter(c => !c._removed && c.triggerWordIndex != null).map(c => ({
          punch_id: c.punchId, start_word_index: c.triggerWordIndex as number,
          alternates: c.alternates.map(a => a.id), rationale: c.rationale,
          ...(c.rotation ? { rotation: c.rotation } : {}),
          ...(c.pinned ? { pin: { startFrame: c.startFrame, endFrame: c.endFrame, sourceStartSec: c.sourceStartSec ?? 0, sourceEndSec: c.sourceEndSec ?? (c.endFrame - c.startFrame) / FPS } } : {}),
        }));
      }
      const r = await fetch("/api/content/broll/save", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ project, timing, compositions }),
      });
      const d = await r.json();
      if (!r.ok) { setSaveMsg(`Save failed: ${d.error ?? "unknown"}`); return; }
      setSaveMsg(`Saved — ${d.cueCount} cue(s). Studio is reloading.`);
      // The draft is now committed; clear it so a later reload shows the saved state.
      try { localStorage.removeItem(draftKey(project)); } catch {}
      setDirty(false); setDraftRestored(false);
      await loadReview(project, { ignoreDraft: true });
      loadProjects();
    } finally { setSaving(false); }
  };

  // Map each word → the cue covering it (for transcript highlighting).
  const wordCue = useMemo(() => {
    const arr = new Array(comp?.words.length ?? 0).fill(-1);
    if (!comp) return arr;
    comp.words.forEach((w, i) => {
      arr[i] = cues.findIndex(c => !c._removed && w.frame >= c.startFrame && w.frame < c.endFrame);
    });
    return arr;
  }, [comp, cues]);

  const totalCues = useMemo(() => comps.reduce((s, c) => s + c.cues.filter(x => !x._removed).length, 0), [comps]);

  if (!client) return <div className="fade-in flex items-center justify-center h-48"><p className="text-[var(--faint)] text-sm">Select a client to review B-Roll.</p></div>;

  // The word being spoken when the cutaway appears (updates live as Start moves).
  const startWord = cue && comp
    ? ((comp.words.find(w => cue.startFrame >= w.frame && cue.startFrame < w.endFrame)
        ?? comp.words.filter(w => w.frame <= cue.startFrame).slice(-1)[0]
        ?? comp.words[0])?.word ?? cue.triggerWord)
    : "";
  // Start-slider domain: ~4s either side of the matcher's trigger word, clamped
  // so the cutaway still fits before the end of the talking head.
  const startTrigger = cue && cue.triggerWordIndex != null ? (comp?.words[cue.triggerWordIndex]?.frame ?? cue.startFrame) : (cue?.startFrame ?? 0);
  const startWin = cue ? cue.endFrame - cue.startFrame : 0;
  const startDomainMin = cue ? Math.max(0, startTrigger - 120) : 0;
  const startDomainMax = cue ? Math.max(startDomainMin + 1, Math.min((comp?.compEndFrame || (cue.startFrame + startWin + 120)) - startWin, startTrigger + 120)) : 100;
  // Preview rotation: mirror BrollLayer (swapped dims + object-cover) so the
  // preview fills the frame exactly like the render — no zoom-in on quarter turns.
  const rotation = cue?.rotation || 0;
  const isQuarterRot = rotation % 180 === 90;

  return (
    <div className="fade-in flex flex-col h-full">
      {/* Mode toggle: review placed cutaways vs curate the library */}
      <div className="flex items-center gap-1 px-1 pb-2">
        <button onClick={() => setMode("review")}
          className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs transition-colors ${mode === "review" ? "bg-[#F59E0B]/15 text-[#F59E0B]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}>
          <Film size={12} /> Cutaways
        </button>
        <button onClick={() => setMode("curate")}
          className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs transition-colors ${mode === "curate" ? "bg-[#F59E0B]/15 text-[#F59E0B]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}>
          <Scissors size={12} /> Library
          {curatePending > 0 && <span className="rounded-full bg-[#F59E0B] text-[var(--ink-on-blue)] text-[9px] font-semibold px-1.5 py-0.5 leading-none">{curatePending}</span>}
        </button>
      </div>

      {mode === "curate" ? (
        <BrollCurate onCounts={c => setCuratePending(c.pending)} />
      ) : (
      <>
      {/* Header */}
      <div className="flex items-center justify-between px-1 pb-3">
        <div className="flex items-center gap-2">
          <Film size={15} style={{ color: ACCENT }} />
          <p className="text-sm font-semibold text-[var(--text)]">B-Roll Review</p>
          <span className="text-[10px] text-[var(--faint)]">{totalCues} cue{totalCues === 1 ? "" : "s"} placed · review &amp; save</span>
        </div>
        <div className="flex items-center gap-2">
          <select value={project} onChange={e => setProject(e.target.value)}
            className="rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-2 py-1.5 text-xs text-[var(--muted)] max-w-[280px]">
            {projects.length === 0 && <option value="">No projects with B-Roll</option>}
            {projects.map(p => <option key={p.name} value={p.name}>{p.name} · {p.cueCount}</option>)}
          </select>
          <button onClick={() => setShowTiming(v => !v)} title="Global timing"
            className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs transition-colors ${showTiming ? "border-[#F59E0B]/40 text-[#F59E0B]" : "border-[var(--line)] text-[var(--dim)] hover:text-[var(--text)]"}`}>
            <Sliders size={11} /> Timing
          </button>
          <button onClick={() => loadReview(project)} className="text-[var(--faint)] hover:text-[var(--dim)] transition-colors p-1.5"><RefreshCw size={12} className={loading ? "animate-spin" : ""} /></button>
          <button onClick={save} disabled={saving || !dirty}
            className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium text-[var(--ink-on-blue)] disabled:opacity-40 transition-colors" style={{ background: ACCENT }}>
            {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
            {saving ? "Saving…" : dirty ? "Save & re-scaffold" : "Saved"}
          </button>
        </div>
      </div>

      {showTiming && (
        <div className="mb-3 rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)] px-4 py-3 grid grid-cols-3 gap-4">
          {([
            ["leadIn", "Lead-in", "Start before the trigger word", 0, 1.5, 0.05],
            ["chainGap", "Chain gap", "Abut cutaways closer than this", 0, 4, 0.1],
            ["minHold", "Min hold", "Prefer clips at least this long", 1, 5, 0.1],
          ] as const).map(([key, label, hint, min, max, step]) => (
            <label key={key} className="flex flex-col gap-1">
              <span className="text-[11px] text-[var(--muted)] flex justify-between"><span>{label}</span><span className="text-[#F59E0B]">{timing[key].toFixed(2)}s</span></span>
              <input type="range" min={min} max={max} step={step} value={timing[key]}
                onChange={e => { setTiming(t => ({ ...t, [key]: parseFloat(e.target.value) })); setDirty(true); }} className="accent-[#F59E0B]" />
              <span className="text-[10px] text-[var(--faint)]">{hint} · applies to un-pinned cues</span>
            </label>
          ))}
        </div>
      )}

      {saveMsg && <div className="mb-3 rounded-lg border border-[#22C55E]/20 bg-[#22C55E]/5 px-3 py-2 text-xs text-[#22C55E]">{saveMsg}</div>}

      {/* Unsaved edits are safe across navigation/reload until you Save. */}
      {dirty && (
        <div className="mb-3 rounded-lg border border-[#F59E0B]/20 bg-[#F59E0B]/5 px-3 py-2 text-xs text-[#F59E0B] flex items-center justify-between">
          <span>{draftRestored ? "Restored your unsaved edits." : "Unsaved edits"} — kept locally as you go; review every clip, then Save once to re-scaffold.</span>
          <button onClick={discardDraft} className="text-[var(--dim)] hover:text-[#EF4444] transition-colors ml-3 flex-shrink-0">Discard</button>
        </div>
      )}

      {/* Body: comps | (script + cues) | detail */}
      <div className="flex-1 grid grid-cols-[180px_minmax(0,1fr)_360px] gap-3 min-h-0">
        {/* Compositions */}
        <div className="rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)] overflow-y-auto">
          <p className="px-3 py-2 text-[10px] uppercase tracking-wider text-[var(--faint)] border-b border-[var(--panel-2)]">Clips</p>
          {comps.length === 0 && !loading && <p className="px-3 py-4 text-[11px] text-[var(--faint)]">No B-Roll cues here.</p>}
          {comps.map((cp, i) => {
            const n = cp.cues.filter(c => !c._removed).length;
            return (
              <button key={cp.id} onClick={() => { setCompIdx(i); setCueIdx(0); }}
                className={`w-full text-left px-3 py-2 border-b border-[var(--panel-2)] transition-colors ${i === compIdx ? "bg-[#F59E0B]/10" : "hover:bg-[var(--panel-2)]"}`}>
                <p className={`text-[11px] truncate ${i === compIdx ? "text-[#F59E0B]" : "text-[var(--muted)]"}`}>{cp.id}</p>
                <p className="text-[10px] text-[var(--faint)]">{n} cue{n === 1 ? "" : "s"}</p>
              </button>
            );
          })}
        </div>

        {/* Center: cutaway list (top, primary) + script (bottom, context) */}
        <div className="rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)] flex flex-col overflow-hidden min-h-0">
          {/* Cutaways — primary */}
          <div className="flex-1 overflow-y-auto border-b border-[var(--panel-2)] min-h-0">
            <p className="px-3 py-2 text-[10px] uppercase tracking-wider text-[var(--faint)] flex items-center justify-between sticky top-0 bg-[var(--panel-2)]">
              <span>Cutaways{comp ? ` · ${comp.id}` : ""}</span>
              <span className="text-[var(--faint)] normal-case">j/k move · a keep · r remove · s swap</span>
            </p>
            {cues.map((c, j) => (
              <button key={c.id} onClick={() => setCueIdx(j)}
                className={`w-full text-left px-3 py-2 border-b border-[var(--panel-2)] transition-colors ${j === cueIdx ? "bg-[#F59E0B]/10" : "hover:bg-[var(--panel-2)]"} ${c._removed ? "opacity-40" : ""}`}>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] text-[var(--faint)] w-9 tabular-nums">{((c.endFrame - c.startFrame) / FPS).toFixed(1)}s</span>
                  <span className={`text-[11px] truncate flex-1 ${j === cueIdx ? "text-[var(--text)]" : "text-[var(--muted)]"}`}>
                    on &ldquo;<span style={{ color: ACCENT }}>{c.triggerWord}</span>&rdquo; → {c.tags.slice(0, 3).join(", ")}
                  </span>
                  {c.pinned && !c._removed && <Pin size={9} className="text-[#F59E0B] flex-shrink-0" />}
                  {c._removed
                    ? <span className="text-[9px] text-[#EF4444] flex items-center gap-0.5"><X size={9} />removed</span>
                    : <ChevronRight size={12} className={j === cueIdx ? "text-[#F59E0B]" : "text-[var(--faint)]"} />}
                </div>
              </button>
            ))}
            {comp && cues.length === 0 && <p className="px-3 py-4 text-[11px] text-[var(--faint)]">No cues.</p>}
          </div>
          {/* Script — context */}
          <div className="flex-1 overflow-y-auto min-h-0">
            <p className="px-3 py-2 text-[10px] uppercase tracking-wider text-[var(--faint)] sticky top-0 bg-[var(--panel-2)] flex items-center justify-between">
              <span>Script{comp ? ` · ${comp.id}` : ""}</span>
              <span className="normal-case text-[var(--faint)]">click a word to add B-roll</span>
            </p>
            <p className="px-3 pb-3 text-[12.5px] leading-7 text-[var(--dim)]">
              {comp?.words.map((w, i) => {
                const ci = wordCue[i];
                const covered = ci >= 0;
                const isTrigger = covered && cues[ci]?.triggerWordIndex === i;
                const focused = covered && ci === cueIdx;
                return (
                  <span key={i}
                    onClick={() => covered ? setCueIdx(ci) : openAddAt(i)}
                    title={covered ? cues[ci].tags.slice(0, 3).join(", ") : "Click to add B-roll on this word"}
                    className={[
                      "cursor-pointer rounded px-0.5 transition-colors",
                      focused ? "bg-[#F59E0B]/30 text-[var(--text)]" : covered ? "bg-[#F59E0B]/10 text-[#F59E0B]" : "hover:bg-[var(--blue)]/15 hover:text-[var(--ember)]",
                      isTrigger ? "font-semibold underline decoration-[#F59E0B]/60 underline-offset-2" : "",
                    ].join(" ")}>
                    {w.word}{" "}
                  </span>
                );
              })}
              {!comp && <span className="text-[var(--faint)]">Select a clip.</span>}
            </p>
          </div>
        </div>

        {/* Focused cue detail */}
        <div className="rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)] overflow-y-auto">
          {!cue ? <p className="px-3 py-4 text-[11px] text-[var(--faint)]">Select a cue.</p> : (
            <div className="flex flex-col">
              <div className="relative bg-black aspect-[9/16] max-h-[300px] overflow-hidden">
                {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                <video ref={videoRef} key={cue.punchId} src={`/api/content/broll/stream?punch=${encodeURIComponent(cue.punchId)}`}
                  autoPlay muted loop playsInline onError={() => setPreviewError(true)} onLoadedData={() => setPreviewError(false)}
                  className="absolute left-1/2 top-1/2 object-contain transition-transform"
                  style={{ width: isQuarterRot ? "177.78%" : "100%", height: isQuarterRot ? "56.25%" : "100%", transform: `translate(-50%, -50%) rotate(${rotation}deg)`, transformOrigin: "center" }} />
                {previewError && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 text-center px-4 z-20 bg-black/80">
                    <Film size={20} className="text-[var(--faint)]" />
                    <p className="text-[11px] text-[var(--dim)]">Clip preview unavailable</p>
                    <p className="text-[10px] text-[var(--faint)]">Connect the <span className="text-[var(--dim)]">ADAM BJÖÖRN</span> drive, then refresh.</p>
                  </div>
                )}
                <button onClick={onRotate} title="Rotate 90°"
                  className="absolute top-2 right-2 rounded-md bg-black/60 hover:bg-black/80 p-1.5 text-[var(--text)] border border-white/15 transition-colors z-10">
                  <RotateCw size={13} />
                </button>
                {cue.rotation ? <span className="absolute bottom-2 right-2 text-[9px] text-[var(--text)]/80 bg-black/50 rounded px-1.5 py-0.5 z-10">{cue.rotation}°</span> : null}
              </div>
              <div className="p-3 space-y-3">
                {/* Trim controls */}
                <div className="rounded-lg border border-[var(--panel-2)] p-2.5 space-y-3">
                  {/* Start — where the cutaway appears in the script */}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-[10px] uppercase tracking-wider text-[var(--faint)]">Starts on</span>
                      <span className="text-[10px] text-[var(--dim)]">&ldquo;<span style={{ color: ACCENT }}>{startWord}</span>&rdquo;{cue.pinned && <span className="text-[#F59E0B]"> · pinned</span>}</span>
                    </div>
                    <input type="range" min={startDomainMin} max={startDomainMax} step={1}
                      value={Math.min(Math.max(cue.startFrame, startDomainMin), startDomainMax)}
                      onChange={e => onStart(parseInt(e.target.value))} className="w-full accent-[#F59E0B]" />
                    <p className="text-[9px] text-[var(--faint)]">Drag to start the cutaway earlier / later in the script.</p>
                  </div>
                  {/* Trim — which part of the clip plays + length */}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-[10px] uppercase tracking-wider text-[var(--faint)]">Trim clip</span>
                      <span className="text-[10px] text-[var(--dim)]">{((cue.endFrame - cue.startFrame) / FPS).toFixed(1)}s · clip {(cue.sourceStartSec || 0).toFixed(1)}–{(cue.sourceEndSec || cue.punchDur).toFixed(1)}s</span>
                    </div>
                    <TrimSlider domainMin={0} domainMax={cue.punchDur} start={cue.sourceStartSec || 0} end={cue.sourceEndSec || cue.punchDur} minGap={0.5} onChange={onTrim} />
                    <p className="text-[9px] text-[var(--faint)]">Left = where the clip starts playing · right = how long it shows.</p>
                  </div>
                </div>

                <div>
                  <p className="text-[10px] uppercase tracking-wider text-[var(--faint)]">Trigger</p>
                  <p className="text-xs text-[var(--text)]">&ldquo;<span style={{ color: ACCENT }}>{cue.triggerWord}</span>&rdquo;</p>
                </div>
                <div>
                  <p className="text-[10px] uppercase tracking-wider text-[var(--faint)]">Clip</p>
                  <p className="text-[11px] text-[var(--muted)]">{cue.tags.join(", ")}</p>
                  <p className="text-[10px] text-[var(--faint)] mt-0.5">{cue.description}</p>
                </div>
                {cue.rationale && <div><p className="text-[10px] uppercase tracking-wider text-[var(--faint)]">Why</p><p className="text-[11px] text-[var(--dim)] italic">{cue.rationale}</p></div>}

                <div className="flex gap-2 pt-1">
                  {cue._removed ? (
                    <button onClick={restoreCue} className="flex-1 flex items-center justify-center gap-1.5 rounded-lg border border-[var(--line)] py-2 text-xs text-[var(--dim)] hover:text-[var(--text)] transition-colors"><RotateCcw size={12} /> Restore</button>
                  ) : (
                    <>
                      <button onClick={() => advance(1)} className="flex-1 flex items-center justify-center gap-1.5 rounded-lg border border-[#22C55E]/30 py-2 text-xs text-[#22C55E] hover:bg-[#22C55E]/10 transition-colors"><Check size={12} /> Keep</button>
                      <button onClick={removeCue} className="flex-1 flex items-center justify-center gap-1.5 rounded-lg border border-[#EF4444]/30 py-2 text-xs text-[#EF4444] hover:bg-[#EF4444]/10 transition-colors"><Trash2 size={12} /> Remove</button>
                    </>
                  )}
                </div>

                {cue.alternates.length > 0 && (
                  <div>
                    <p className="text-[10px] uppercase tracking-wider text-[var(--faint)] mb-1">Swap to</p>
                    <div className="space-y-1">
                      {cue.alternates.map(a => (
                        <button key={a.id} onClick={() => swapTo(a)} className="w-full text-left flex items-center gap-2 rounded-md border border-[var(--panel-2)] hover:border-[#F59E0B]/40 px-2 py-1.5 transition-colors group">
                          <video src={`/api/content/broll/stream?punch=${encodeURIComponent(a.id)}`} muted loop playsInline
                            onMouseEnter={e => (e.target as HTMLVideoElement).play()} onMouseLeave={e => (e.target as HTMLVideoElement).pause()}
                            className="h-10 w-7 object-cover rounded bg-black flex-shrink-0" />
                          <span className="text-[10px] text-[var(--dim)] truncate flex-1 group-hover:text-[var(--muted)]">{a.tags.slice(0, 3).join(", ") || a.id}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <button onClick={() => { setAddingAtWord(null); setLibOpen(true); }} className="w-full flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-[var(--line)] py-2 text-xs text-[var(--faint)] hover:text-[#aaa] transition-colors"><Search size={11} /> Search library to swap</button>
              </div>
            </div>
          )}
        </div>
      </div>

      {libOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6 bg-black/70 backdrop-blur-sm" onClick={closeLib}>
          <div className="w-full max-w-2xl rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-4 shadow-2xl fade-in max-h-[80vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-semibold text-[var(--text)]">
                {addingAtWord != null
                  ? <>Add B-roll on &ldquo;<span style={{ color: ACCENT }}>{comp?.words[addingAtWord]?.word}</span>&rdquo;</>
                  : "Swap clip"}
              </p>
              <button onClick={closeLib} className="text-[var(--faint)] hover:text-[var(--text)]"><X size={14} /></button>
            </div>
            <div className="flex items-center gap-2 mb-2 rounded-md border border-[var(--line)] px-2 py-1.5">
              <Search size={14} className="text-[var(--dim)]" />
              <input autoFocus value={libQuery} onChange={e => setLibQuery(e.target.value)} placeholder="Search tags / description…"
                className="flex-1 bg-transparent text-sm text-[var(--text)] outline-none placeholder:text-[var(--faint)]" />
            </div>
            {/* Browse by folder — filter results to one category instead of searching blind */}
            {libFolders.length > 0 && (
              <div className="flex items-center gap-1 mb-3 flex-wrap">
                <button onClick={() => setLibFolder("")}
                  className={`rounded-md px-2 py-1 text-[10px] transition-colors ${libFolder === "" ? "bg-[#F59E0B]/15 text-[#F59E0B]" : "text-[var(--dim)] hover:text-[var(--text)] border border-[var(--panel-2)]"}`}>
                  All
                </button>
                {libFolders.map(f => (
                  <button key={f} onClick={() => setLibFolder(f)}
                    className={`rounded-md px-2 py-1 text-[10px] capitalize transition-colors ${libFolder === f ? "bg-[#F59E0B]/15 text-[#F59E0B]" : "text-[var(--dim)] hover:text-[var(--text)] border border-[var(--panel-2)]"}`}>
                    {f}
                  </button>
                ))}
              </div>
            )}
            <div className="grid grid-cols-4 gap-2 overflow-y-auto">
              {libResults.map(p => (
                <button key={p.id} onClick={() => addingAtWord != null ? addCue(p, addingAtWord) : swapTo(p)} className="text-left rounded-lg border border-[var(--panel-2)] hover:border-[#F59E0B]/40 p-1.5 transition-colors">
                  <video src={`/api/content/broll/stream?punch=${encodeURIComponent(p.id)}`} muted loop playsInline
                    onMouseEnter={e => (e.target as HTMLVideoElement).play()} onMouseLeave={e => (e.target as HTMLVideoElement).pause()}
                    className="w-full aspect-[9/16] object-cover rounded bg-black" />
                  <p className="text-[9px] text-[var(--dim)] truncate mt-1">{p.tags.slice(0, 3).join(", ") || p.id}</p>
                </button>
              ))}
              {libResults.length === 0 && <p className="col-span-4 text-center text-[11px] text-[var(--faint)] py-6">No matches.</p>}
            </div>
          </div>
        </div>
      )}
      </>
      )}
    </div>
  );
}
