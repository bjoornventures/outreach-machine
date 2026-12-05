"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "@/components/content/ClientContext";
import { fetchArray } from "@/lib/content/fetch-json";
import { ProjectScheduleModal } from "@/components/content/ProjectScheduleModal";
import { usePrepare } from "@/components/content/PrepareContext";
import { RepurposeSection } from "@/components/content/RepurposeSection";
import Link from "next/link";
import {
  RefreshCw, Loader2, Check, Film,
  FolderOpen, Folder, Clapperboard, ChevronRight, ChevronLeft, PlayCircle, X, Scissors,
  Sparkles, Power, Cloud, Video, Upload,
} from "lucide-react";
import { whenVisible } from "@/lib/content/when-visible";


interface Project {
  name: string; dir: string; mode: string;
  clientSlug: string; date: string;
  active: boolean; pid: number | null;
  hasEdit: boolean; mtime: string;
  clips: string[]; clipCount: number; complete: boolean;
}

interface ExportFolder {
  folder: string; path: string; mtime: string;
  videos: { name: string; path: string; size: number }[];
}

// Clip-picker types
interface Selected { source: "local" | "drive"; key: string; name: string }
interface DriveData { folderId: string; name: string; parent: string | null; folders: { id: string; name: string }[]; files: { id: string; name: string; size: number }[] }

const VIDEO_RE = /\.(mp4|mov|m4v|webm|mkv)$/i;

function formatSize(b: number) {
  if (b > 1e9) return `${(b/1e9).toFixed(1)} GB`;
  if (b > 1e6) return `${(b/1e6).toFixed(0)} MB`;
  return `${(b/1e3).toFixed(0)} KB`;
}

function formatDate(s: string) {
  if (s.length === 8) return `${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6,8)}`;
  return new Date(s).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

export default function EditingView() {
  const { client } = useClient();

  // ── Clip picker (drop / Finder upload + Google Drive popup) ──────
  const [selected, setSelected] = useState<Selected[]>([]);
  const [uploading, setUploading] = useState<string[]>([]); // in-flight upload labels
  const [uploadError, setUploadError] = useState<string | null>(null); // failed stash / skipped files
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [driveModalOpen, setDriveModalOpen] = useState(false);
  const [driveData, setDriveData] = useState<DriveData | null>(null);
  const [driveLoading, setDriveLoading] = useState(false);

  // ── Edit run (streamed) ──────────────────────────────────────────
  const [editState, setEditState] = useState<"idle" | "running" | "done" | "error">("idle");
  const [editPhase, setEditPhase] = useState("");
  const [editLog, setEditLog] = useState("");
  const [showLog, setShowLog] = useState(false);

  // B-roll auto-matched into projects, waiting for a quick review in the B-Roll panel.
  const [brollPending, setBrollPending] = useState({ projects: 0, cues: 0 });
  // New library b-roll waiting to be curated (tagged from _new-raw, not yet approved/trashed).
  const [curatePending, setCuratePending] = useState(0);

  const [projects, setProjects] = useState<Project[]>([]);
  const [exported, setExported] = useState<ExportFolder[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [closingProject, setClosingProject] = useState<Project | null>(null); // confirm-close target
  const [closing, setClosing] = useState(false);

  const [scheduleProject, setScheduleProject] = useState<ExportFolder | null>(null);
  const { byFolder } = usePrepare();
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
  const [queuedPaths, setQueuedPaths] = useState<Set<string>>(new Set());

  // Which clips are already in the scheduler queue (match by video path)
  useEffect(() => {
    if (!client) return;
    let active = true;
    const fetchQueued = () => fetchArray<{ mp4_url: string | null }>(`/api/content/scheduler?account_id=${client.id}`)
      .then(posts => { if (active) setQueuedPaths(new Set(posts.map(p => p.mp4_url).filter(Boolean) as string[])); })
      .catch(() => {});
    fetchQueued();
    const t = setInterval(whenVisible(fetchQueued), 5000); // updates as the background prepare queues clips
    return () => { active = false; clearInterval(t); };
  }, [client]);

  function toggleFolder(name: string) {
    setExpandedFolders(prev => {
      const n = new Set(prev);
      if (n.has(name)) n.delete(name); else n.add(name);
      return n;
    });
  }

  const isSelected = (src: "local" | "drive", key: string) => selected.some(s => s.source === src && s.key === key);
  const toggleSelect = (src: "local" | "drive", key: string, name: string) =>
    setSelected(prev => isSelected(src, key) ? prev.filter(s => !(s.source === src && s.key === key)) : [...prev, { source: src, key, name }]);

  // ── Finder upload (drop or native picker) ────────────────────────
  // Files run over loopback to the local server, which streams them to disk and hands back a
  // path — so a dropped/picked clip becomes a real on-disk file the editor can read.
  const uploadFiles = useCallback(async (files: FileList | File[]) => {
    const all = Array.from(files);
    const vids = all.filter(f => VIDEO_RE.test(f.name));
    const skipped = all.length - vids.length;
    // Tell the user when non-video files were dropped instead of silently dropping them.
    setUploadError(skipped > 0 ? `Skipped ${skipped} non-video file${skipped === 1 ? "" : "s"}.` : null);
    for (const file of vids) {
      const label = `${file.name} (${(file.size / 1e6).toFixed(0)} MB)`;
      setUploading(u => [...u, label]);
      try {
        const res = await fetch("/api/content/files/stash", { method: "POST", headers: { "x-filename": file.name }, body: file });
        const d = await res.json().catch(() => ({}));
        if (res.ok && d.path) {
          setSelected(prev => prev.some(s => s.source === "local" && s.key === d.path)
            ? prev : [...prev, { source: "local", key: d.path, name: file.name }]);
        } else {
          setUploadError(`Couldn't add ${file.name}: ${d.error || res.statusText || "upload failed"}`);
        }
      } catch { setUploadError(`Couldn't add ${file.name} — upload failed.`); }
      finally { setUploading(u => u.filter(x => x !== label)); }
    }
  }, []);

  // ── Drive popup browsing ─────────────────────────────────────────
  const loadDrive = useCallback(async (folderId?: string) => {
    setDriveLoading(true);
    try {
      const res = await fetch(`/api/content/drive/browse${folderId ? `?folderId=${encodeURIComponent(folderId)}` : ""}`);
      const d = await res.json();
      if (res.ok) setDriveData(d);
    } finally { setDriveLoading(false); }
  }, []);

  function openDrive() { setDriveModalOpen(true); if (!driveData) loadDrive(); }

  const loadProjects = useCallback(async () => {
    if (!client) return;
    setLoadingProjects(true);
    try {
      const res = await fetch(`/api/content/editing/projects?vault_folder=${encodeURIComponent(client.vault_folder)}`);
      const d = await res.json();
      // Editing tab = ordinary short-form editing only; snippet-extractor (repurposing) lives in the YouTube tab
      const isSnippets = (name: string) => /snippets/i.test(name);
      setProjects((d.projects ?? []).filter((p: Project) => !isSnippets(p.name)));
      setExported((d.exported ?? []).filter((f: ExportFolder) => !isSnippets(f.folder)));
    } finally { setLoadingProjects(false); }
  }, [client]);

  useEffect(() => { loadProjects(); }, [loadProjects]);

  // How many auto-matched b-roll cues are waiting for review + how many new library
  // clips need curating (both refresh after an edit run finishes).
  useEffect(() => {
    if (!client) return;
    const slug = client.name.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
    fetch(`/api/content/broll/list?client_slug=${encodeURIComponent(slug)}`).then(r => r.json()).then(d => {
      const projects = (d.projects ?? []) as { cueCount: number }[];
      setBrollPending({ projects: projects.length, cues: projects.reduce((s, p) => s + p.cueCount, 0) });
    }).catch(() => {});
    fetch("/api/content/broll/curate?status=pending").then(r => r.json()).then(d => setCuratePending(d.counts?.pending ?? 0)).catch(() => {});
  }, [client, editState]);

  // Close a project: stop Studio + watcher, save a reproducible bundle, free the scratch.
  async function closeProject(name: string) {
    setClosing(true);
    try {
      await fetch("/api/content/editing/close-project", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      setClosingProject(null);
      await loadProjects();
    } finally { setClosing(false); }
  }

  // Stage the selected clips + launch the Remotion edit, streaming progress. The edit keeps
  // running server-side (detached) even if Adam navigates away — it lands in In Progress.
  async function startEdit() {
    if (selected.length === 0 || editState === "running") return;
    setEditState("running"); setEditPhase("Starting…"); setEditLog(""); setShowLog(true);
    try {
      const res = await fetch("/api/content/editing/edit", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: client?.name,
          clips: selected.map(s => s.source === "local"
            ? { source: "local", path: s.key, name: s.name }
            : { source: "drive", fileId: s.key, name: s.name }),
        }),
      });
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
          if (chunk.type === "phase") setEditPhase(chunk.text ?? "");
          if (chunk.type === "output") setEditLog(l => (l + (chunk.text ?? "")).slice(-4000));
          if (chunk.type === "error") { setEditPhase(chunk.text ?? "Error"); setEditState("error"); }
          if (chunk.type === "done") setEditState(s => (s === "error" ? s : "done"));
        }
      }
      setEditState(s => (s === "running" ? "done" : s));
      setSelected([]);
    } catch (e) {
      setEditPhase(String(e)); setEditState("error");
    } finally {
      loadProjects();
    }
  }

  const activeProjects = projects.filter(p => p.active);
  const inactiveProjects = projects.filter(p => !p.active && p.hasEdit);

  if (!client) return (
    <div className="fade-in flex items-center justify-center h-48">
      <p className="text-[var(--faint)] text-sm">Select a client to view Editing.</p>
    </div>
  );

  return (
    <div className="fade-in space-y-5">

      {/* B-roll review nudge — auto-matched cutaways waiting for a quick pass */}
      {brollPending.cues > 0 && (
        <Link href="/broll-review"
          className="flex items-center justify-between rounded-[14px] border border-[#F59E0B]/25 bg-[#F59E0B]/5 px-4 py-2.5 hover:bg-[#F59E0B]/10 transition-colors">
          <div className="flex items-center gap-2">
            <Film size={14} className="text-[#F59E0B]" />
            <p className="text-xs text-[#F59E0B]">
              <span className="font-semibold">{brollPending.cues} B-Roll cue{brollPending.cues === 1 ? "" : "s"}</span> auto-matched across {brollPending.projects} project{brollPending.projects === 1 ? "" : "s"} — review &amp; tweak
            </p>
          </div>
          <ChevronRight size={13} className="text-[#F59E0B]" />
        </Link>
      )}

      {/* New library b-roll to curate (tagged from ingestion, not yet approved) */}
      {curatePending > 0 && (
        <Link href="/broll-review"
          className="flex items-center justify-between rounded-[14px] border border-[#F59E0B]/25 bg-[#F59E0B]/5 px-4 py-2.5 hover:bg-[#F59E0B]/10 transition-colors">
          <div className="flex items-center gap-2">
            <Scissors size={14} className="text-[#F59E0B]" />
            <p className="text-xs text-[#F59E0B]">
              <span className="font-semibold">{curatePending} new b-roll clip{curatePending === 1 ? "" : "s"}</span> to curate — approve, trash &amp; tag in the B-Roll tab
            </p>
          </div>
          <ChevronRight size={13} className="text-[#F59E0B]" />
        </Link>
      )}

      {/* Clip picker — pick talking-head clips from Finder or Google Drive, then Edit */}
      <div className="rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)] overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--panel-2)]">
          <div className="flex items-center gap-2">
            <Clapperboard size={14} className="text-[#A855F7]" />
            <p className="text-xs font-semibold text-[var(--text)]">Edit clips</p>
            <span className="text-[10px] text-[var(--faint)]">pick talking-head clips → Remotion</span>
          </div>
          {editLog && (
            <button onClick={() => setShowLog(v => !v)} className="text-[10px] text-[var(--faint)] hover:text-[var(--dim)] transition-colors">
              {showLog ? "Hide" : "Show"} log
            </button>
          )}
        </div>

        {/* Drop zone — drop clips, or pick from Finder / Google Drive */}
        <div className="px-4 py-4 border-b border-[var(--bg)]">
          <div
            onDragOver={e => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={e => { e.preventDefault(); setDragOver(false); }}
            onDrop={e => { e.preventDefault(); setDragOver(false); if (e.dataTransfer.files?.length) uploadFiles(e.dataTransfer.files); }}
            className={`rounded-[14px] border-2 border-dashed px-4 py-6 flex flex-col items-center justify-center gap-3 transition-colors ${dragOver ? "border-[#A855F7] bg-[#A855F7]/5" : "border-[var(--panel-2)]"}`}>
            <Upload size={20} className={dragOver ? "text-[#A855F7]" : "text-[var(--faint)]"} />
            <p className="text-xs text-[var(--dim)]">Drop talking-head clips here</p>
            <div className="flex items-center gap-2">
              <button onClick={() => fileInputRef.current?.click()}
                className="flex items-center gap-1.5 rounded-md bg-[#A855F7] px-3 py-1.5 text-xs font-medium text-[var(--text)] hover:bg-[#9333ea] transition-colors">
                <FolderOpen size={12} /> Choose files
              </button>
              <span className="text-[10px] text-[var(--faint)]">or</span>
              <button onClick={openDrive}
                className="flex items-center gap-1.5 rounded-md border border-[var(--line)] px-3 py-1.5 text-xs text-[var(--dim)] hover:text-[var(--text)] hover:border-[var(--faint)] transition-colors">
                <Cloud size={12} /> Google Drive
              </button>
            </div>
            {uploading.length > 0 && (
              <p className="text-[10px] text-[#A855F7] flex items-center gap-1.5">
                <Loader2 size={10} className="animate-spin" /> Uploading {uploading.length} clip{uploading.length === 1 ? "" : "s"}…
              </p>
            )}
            {uploadError && (
              <p className="text-[10px] text-[#EF4444] flex items-center gap-1.5">
                <X size={10} className="flex-shrink-0" /> {uploadError}
              </p>
            )}
            <input ref={fileInputRef} type="file" multiple accept="video/*" className="hidden"
              onChange={e => { if (e.target.files?.length) uploadFiles(e.target.files); e.target.value = ""; }} />
          </div>
        </div>

        {/* Selected tray + Edit button */}
        {selected.length > 0 && (
          <div className="px-4 py-3 border-b border-[var(--bg)] bg-[var(--bg)]">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-1.5 flex-wrap flex-1 min-w-0">
                {selected.map(s => (
                  <span key={`${s.source}:${s.key}`} className="flex items-center gap-1 rounded-md bg-[var(--panel-2)] border border-[var(--panel-2)] pl-2 pr-1 py-1 text-[10px] text-[var(--muted)]">
                    {s.source === "drive" ? <Cloud size={9} className="text-[#A855F7]" /> : <Video size={9} className="text-[#A855F7]" />}
                    <span className="max-w-[160px] truncate">{s.name}</span>
                    <button onClick={() => toggleSelect(s.source, s.key, s.name)} className="text-[var(--faint)] hover:text-[#EF4444] transition-colors"><X size={10} /></button>
                  </span>
                ))}
              </div>
              <button onClick={startEdit} disabled={editState === "running"}
                className="flex items-center gap-1.5 rounded-md bg-[#A855F7] px-4 py-2 text-xs font-medium text-[var(--text)] hover:bg-[#9333ea] disabled:opacity-40 transition-colors flex-shrink-0">
                {editState === "running"
                  ? <><Loader2 size={12} className="animate-spin" /> Editing…</>
                  : <><Clapperboard size={12} /> Edit {selected.length} clip{selected.length === 1 ? "" : "s"}</>}
              </button>
            </div>
          </div>
        )}

        {/* Phase indicator */}
        {editPhase && (
          <div className={`px-4 py-3 border-b border-[var(--bg)] flex items-start gap-2 ${
            editState === "error" ? "bg-[#EF4444]/5" :
            editState === "done" ? "bg-[#22C55E]/5" : ""
          }`}>
            {editState === "running" && <Loader2 size={12} className="animate-spin text-[#A855F7] mt-0.5 flex-shrink-0" />}
            {editState === "done" && <Check size={12} className="text-[#22C55E] mt-0.5 flex-shrink-0" />}
            {editState === "error" && <X size={12} className="text-[#EF4444] mt-0.5 flex-shrink-0" />}
            <pre className="text-xs text-[var(--muted)] whitespace-pre-wrap font-sans">{editPhase}</pre>
          </div>
        )}

        {/* Log output */}
        {showLog && editLog && (
          <pre className="px-4 py-3 text-[10px] text-[var(--faint)] font-mono whitespace-pre-wrap leading-relaxed max-h-48 overflow-y-auto bg-[var(--bg)]">
            {editLog}
          </pre>
        )}

        {editState === "idle" && !editPhase && selected.length === 0 && (
          <div className="px-4 py-5 text-center">
            <p className="text-xs text-[var(--faint)]">
              Drop talking-head clips above, or pick them from Finder / Google Drive, then hit Edit to launch Remotion Studio. B-roll is handled in the B-Roll tab.
            </p>
          </div>
        )}

        {editState === "done" && (
          <div className="px-4 py-3 flex items-center justify-between">
            <p className="text-xs text-[#22C55E]">Done — Remotion Studio launching, check In Progress below.</p>
            <a href="/pipeline" className="text-[11px] text-[var(--ember)] hover:underline flex items-center gap-1">
              View Pipeline <ChevronRight size={11} />
            </a>
          </div>
        )}
      </div>

      {/* In Progress */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <p className="text-[11px] font-medium text-[var(--faint)] uppercase tracking-wider flex items-center gap-2">
            {activeProjects.length > 0 && <span className="h-1.5 w-1.5 rounded-full bg-[#22C55E] live-dot" />}
            In Progress
            {projects.length > 0 && <span className="text-[var(--faint)]">{projects.length}</span>}
          </p>
          <button onClick={loadProjects} className="text-[var(--faint)] hover:text-[var(--dim)] transition-colors">
            <RefreshCw size={11} className={loadingProjects ? "animate-spin" : ""} />
          </button>
        </div>

        {projects.length === 0 ? (
          <div className="rounded-[14px] border border-dashed border-[var(--panel-2)] px-4 py-5 text-center">
            <p className="text-xs text-[var(--faint)]">No active Remotion projects. Pick clips above and hit Edit to start.</p>
          </div>
        ) : (
          <div className="space-y-2">
            {activeProjects.map(p => (
              <div key={p.name} className="rounded-[14px] border border-[#22C55E]/20 bg-[var(--panel-2)] px-4 py-3 flex items-center gap-3">
                <PlayCircle size={16} className="text-[#22C55E] flex-shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium text-[var(--text)] truncate">{p.name}</p>
                  <p className="text-[10px] text-[var(--faint)] mt-0.5">
                    <span className="text-[var(--dim)]">{p.clipCount} clip{p.clipCount === 1 ? "" : "s"}</span> · {p.mode} · {formatDate(p.mtime)}
                    {!p.complete && <span className="text-[#F59E0B]"> · incomplete</span>}
                  </p>
                  {p.clips.length > 0 && <p className="text-[10px] text-[var(--faint)] mt-0.5 truncate" title={p.clips.join(", ")}>{p.clips.join(", ")}</p>}
                </div>
                <span className="text-[10px] text-[#22C55E] flex items-center gap-1 flex-shrink-0">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#22C55E] live-dot" /> Studio active
                </span>
                <button onClick={() => setClosingProject(p)} title="Close project (stop Studio, free space)"
                  className="text-[var(--faint)] hover:text-[#EF4444] transition-colors flex-shrink-0"><Power size={13} /></button>
              </div>
            ))}
            {inactiveProjects.map(p => (
              <div key={p.name} className="rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)] px-4 py-3 flex items-center gap-3">
                <Film size={16} className="text-[var(--faint)] flex-shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium text-[var(--dim)] truncate">{p.name}</p>
                  <p className="text-[10px] text-[var(--faint)] mt-0.5">
                    <span className="text-[var(--dim)]">{p.clipCount} clip{p.clipCount === 1 ? "" : "s"}</span> · {p.mode} · {formatDate(p.mtime)} · Studio stopped
                    {!p.complete && <span className="text-[#F59E0B]"> · incomplete</span>}
                  </p>
                  {p.clips.length > 0 && <p className="text-[10px] text-[var(--faint)] mt-0.5 truncate" title={p.clips.join(", ")}>{p.clips.join(", ")}</p>}
                </div>
                <button onClick={() => setClosingProject(p)} title="Close project (free space, keep reproducible)"
                  className="text-[var(--faint)] hover:text-[#EF4444] transition-colors flex-shrink-0"><Power size={13} /></button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Exported — own card box so it reads distinct from the Repurpose box below */}
      <div className="rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)] overflow-hidden">
        <div className="flex items-center gap-2 px-4 py-3 border-b border-[var(--panel-2)]">
          <p className="text-[11px] font-medium text-[var(--faint)] uppercase tracking-wider flex items-center gap-2">
            <Check size={11} className="text-[#3B82F6]" /> Exported
            {exported.length > 0 && (
              <span className="text-[var(--faint)]">{exported.reduce((s, f) => s + f.videos.length, 0)} videos</span>
            )}
          </p>
        </div>

        <div className="p-4">
        {exported.length === 0 ? (
          <div className="rounded-[14px] border border-dashed border-[var(--panel-2)] px-4 py-5 text-center">
            <p className="text-xs text-[var(--faint)]">No exported videos yet.</p>
          </div>
        ) : (
          <div className="space-y-2">
            {exported.slice(0, 12).map(f => {
              const open = expandedFolders.has(f.folder);
              return (
                <div key={f.folder} className="rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)]">
                  {/* Collapsible header */}
                  <div className="flex items-center gap-2 px-4 py-3">
                    <button onClick={() => toggleFolder(f.folder)} className="flex items-center gap-2 flex-1 min-w-0 text-left">
                      <ChevronRight size={13} className={`text-[var(--faint)] transition-transform flex-shrink-0 ${open ? "rotate-90" : ""}`} />
                      <p className="text-xs font-medium text-[var(--muted)] truncate">{f.folder}</p>
                      <span className="text-[10px] text-[var(--faint)] flex-shrink-0">{f.videos.length} clip{f.videos.length > 1 ? "s" : ""}</span>
                    </button>
                    {(() => {
                      const job = byFolder(f.folder);
                      const queuedN = f.videos.filter(v => queuedPaths.has(v.path)).length;
                      const allQueued = f.videos.length > 0 && queuedN === f.videos.length;
                      if (job && job.status === "running") return (
                        <span className="flex items-center gap-1.5 rounded-full bg-[var(--blue)]/10 border border-[var(--ember)]/20 px-2 py-0.5 text-[10px] text-[var(--ember)] flex-shrink-0">
                          <Loader2 size={9} className="animate-spin" /> Preparing {job.done}/{job.total}…
                        </span>
                      );
                      if (allQueued) return (
                        <span className="flex items-center gap-1 rounded-md bg-[#22C55E]/10 border border-[#22C55E]/20 px-2 py-0.5 text-[10px] text-[#22C55E] flex-shrink-0">
                          <Check size={9} /> All scheduled
                        </span>
                      );
                      return (
                        <div className="flex items-center gap-1.5 flex-shrink-0">
                          {queuedN > 0 && <span className="text-[10px] text-[#22C55E]">{queuedN}/{f.videos.length} queued</span>}
                          <button onClick={() => setScheduleProject(f)}
                            className="flex items-center gap-1 rounded-full bg-[var(--blue)]/10 border border-[var(--ember)]/20 px-2 py-0.5 text-[10px] text-[var(--ember)] hover:bg-[var(--blue)]/20 transition-colors">
                            <Sparkles size={9} /> Schedule project
                          </button>
                        </div>
                      );
                    })()}
                  </div>

                  {/* Videos (only when expanded) */}
                  {open && (
                    <div className="space-y-1 px-4 pb-3 border-t border-[var(--panel-2)] pt-2">
                      {f.videos.map(v => {
                        const queued = queuedPaths.has(v.path);
                        return (
                        <div key={v.name} className="flex items-center gap-2 group">
                          <FolderOpen size={10} className={`flex-shrink-0 ${queued ? "text-[#22C55E]" : "text-[var(--faint)]"}`} />
                          <p className={`text-[10px] truncate flex-1 ${queued ? "text-[var(--dim)]" : "text-[var(--faint)]"}`}>{v.name}</p>
                          <span className="text-[10px] text-[var(--faint)]">{formatSize(v.size)}</span>
                          {queued ? (
                            <span className="flex items-center gap-0.5 text-[10px] text-[#22C55E] flex-shrink-0"><Check size={9} /> Queued</span>
                          ) : (
                            <button onClick={() => setScheduleProject({ ...f, videos: [v] })}
                              className="flex items-center gap-0.5 text-[10px] text-[var(--ember)] hover:underline opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0">
                              Add to queue <ChevronRight size={9} />
                            </button>
                          )}
                        </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        </div>
      </div>

      {/* Repurpose into Clips — moved here from the YouTube tab, below Exported */}
      {client && (
        <RepurposeSection accountId={client.id} clientName={client.name} vaultFolder={client.vault_folder} />
      )}

      {scheduleProject && client && (
        <ProjectScheduleModal
          folder={scheduleProject}
          accountId={client.id}
          clientName={client.name}
          onClose={() => setScheduleProject(null)}
          onDone={() => { window.location.href = "/scheduler"; }}
        />
      )}

      {/* Google Drive chooser popup */}
      {driveModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6 bg-black/70 backdrop-blur-sm" onClick={() => setDriveModalOpen(false)}>
          <div className="w-full max-w-xl rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-4 shadow-2xl fade-in max-h-[80vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <p className="text-sm font-semibold text-[var(--text)] flex items-center gap-2"><Cloud size={14} className="text-[#A855F7]" /> Choose from Google Drive</p>
              <button onClick={() => setDriveModalOpen(false)} className="text-[var(--faint)] hover:text-[var(--text)] transition-colors"><X size={15} /></button>
            </div>
            <div className="flex items-center gap-1.5 mb-2 flex-wrap">
              <button onClick={() => loadDrive("root")}
                className="flex items-center gap-1 rounded-md border border-[var(--panel-2)] px-2 py-1 text-[10px] text-[var(--dim)] hover:text-[var(--text)] hover:border-[var(--faint)] transition-colors">
                <Cloud size={11} /> My Drive
              </button>
              <span className="text-[10px] text-[var(--faint)] truncate flex-1 min-w-0 px-1">{driveData?.name}</span>
              {driveData?.parent && driveData.folderId !== "root" && (
                <button onClick={() => loadDrive(driveData.parent!)}
                  className="flex items-center gap-0.5 rounded-md border border-[var(--panel-2)] px-2 py-1 text-[10px] text-[var(--dim)] hover:text-[var(--text)] hover:border-[var(--faint)] transition-colors">
                  <ChevronLeft size={11} /> Up
                </button>
              )}
            </div>
            <BrowserList loading={driveLoading}
              dirs={(driveData?.folders ?? []).map(d => ({ key: d.id, name: d.name }))}
              files={(driveData?.files ?? []).map(f => ({ key: f.id, name: f.name, size: f.size }))}
              onOpenDir={loadDrive}
              isSel={key => isSelected("drive", key)}
              onToggle={(key, name) => toggleSelect("drive", key, name)} />
            <div className="flex items-center justify-between mt-3">
              <span className="text-[10px] text-[var(--faint)]">{selected.filter(s => s.source === "drive").length} selected from Drive</span>
              <button onClick={() => setDriveModalOpen(false)}
                className="rounded-md bg-[#A855F7] px-4 py-1.5 text-xs font-medium text-[var(--text)] hover:bg-[#9333ea] transition-colors">Done</button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm before closing a project — guards against an accidental shutdown */}
      {closingProject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6 bg-black/70 backdrop-blur-sm" onClick={() => !closing && setClosingProject(null)}>
          <div className="w-full max-w-md rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-5 shadow-2xl fade-in" onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-2 mb-2">
              <Power size={15} className="text-[#EF4444]" />
              <p className="text-sm font-semibold text-[var(--text)]">Close this project?</p>
            </div>
            <p className="text-xs text-[var(--dim)] leading-relaxed">
              &ldquo;<span className="text-[var(--muted)]">{closingProject.name}</span>&rdquo; will be shut down:
            </p>
            <ul className="text-xs text-[var(--dim)] leading-relaxed mt-2 space-y-1 list-disc pl-4">
              <li>Remotion Studio &amp; the render watcher stop</li>
              <li>A reproducible <span className="text-[var(--muted)]">.project-state</span> bundle is saved</li>
              <li>The local scratch is deleted to free disk — you can re-scaffold from the bundle</li>
              <li>Its talking-head clips move to <span className="text-[var(--muted)]">FOOTAGE/DONE</span> (marked edited)</li>
            </ul>
            <div className="flex gap-2 mt-5">
              <button onClick={() => setClosingProject(null)} disabled={closing}
                className="flex-1 rounded-lg bg-[var(--blue)] py-2 text-sm font-medium text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] disabled:opacity-40 transition-colors">Keep it open</button>
              <button onClick={() => closeProject(closingProject.name)} disabled={closing}
                className="flex items-center justify-center gap-1.5 rounded-lg border border-[#EF4444]/40 px-4 py-2 text-sm text-[#EF4444] hover:bg-[#EF4444]/10 disabled:opacity-40 transition-colors">
                {closing ? <Loader2 size={13} className="animate-spin" /> : <Power size={13} />}
                {closing ? "Closing…" : "Close & free space"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Shared folder/file list for both the Finder and Drive browsers.
function BrowserList({ loading, dirs, files, onOpenDir, isSel, onToggle }: {
  loading: boolean;
  dirs: { key: string; name: string }[];
  files: { key: string; name: string; size: number }[];
  onOpenDir: (key: string) => void;
  isSel: (key: string) => boolean;
  onToggle: (key: string, name: string) => void;
}) {
  return (
    <div className="rounded-lg border border-[var(--panel-2)] bg-[var(--bg)] max-h-72 overflow-y-auto divide-y divide-[var(--panel-2)]">
      {loading && (
        <div className="flex items-center justify-center gap-2 py-8 text-[11px] text-[var(--faint)]">
          <Loader2 size={12} className="animate-spin" /> Loading…
        </div>
      )}
      {!loading && dirs.map(d => (
        <button key={d.key} onClick={() => onOpenDir(d.key)}
          className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-[var(--panel-2)] transition-colors group">
          <Folder size={13} className="text-[#A855F7]/70 flex-shrink-0" />
          <span className="text-xs text-[var(--muted)] truncate flex-1">{d.name}</span>
          <ChevronRight size={12} className="text-[var(--faint)] group-hover:text-[var(--faint)] flex-shrink-0" />
        </button>
      ))}
      {!loading && files.map(f => {
        const sel = isSel(f.key);
        return (
          <button key={f.key} onClick={() => onToggle(f.key, f.name)}
            className={`w-full flex items-center gap-2 px-3 py-2 text-left transition-colors ${sel ? "bg-[#A855F7]/10" : "hover:bg-[var(--panel-2)]"}`}>
            <span className={`flex items-center justify-center h-3.5 w-3.5 rounded border flex-shrink-0 ${sel ? "bg-[#A855F7] border-[#A855F7]" : "border-[var(--faint)]"}`}>
              {sel && <Check size={9} className="text-[var(--text)]" />}
            </span>
            <Video size={12} className="text-[var(--faint)] flex-shrink-0" />
            <span className={`text-xs truncate flex-1 ${sel ? "text-[var(--text)]" : "text-[#aaa]"}`}>{f.name}</span>
            {f.size > 0 && <span className="text-[10px] text-[var(--faint)] flex-shrink-0">{formatSize(f.size)}</span>}
          </button>
        );
      })}
      {!loading && dirs.length === 0 && files.length === 0 && (
        <div className="py-8 text-center text-[11px] text-[var(--faint)]">No folders or videos here.</div>
      )}
    </div>
  );
}
