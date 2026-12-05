"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePrepare } from "@/components/content/PrepareContext";
import { useRepurpose } from "@/components/content/RepurposeContext";
import { ProjectScheduleModal } from "@/components/content/ProjectScheduleModal";
import {
  Loader2, Sparkles, Check, Scissors, FolderOpen, PlayCircle, ChevronRight, RefreshCw,
} from "lucide-react";

// Drag-and-drop a file onto any box → grab the first dropped file
function fileDropProps(onFile: (f: File) => void) {
  return {
    onDragOver: (e: React.DragEvent) => { e.preventDefault(); },
    onDrop: (e: React.DragEvent) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) onFile(f); },
  };
}

interface ProjectInfo { name: string; dir: string; mode: string; active: boolean; pid: number | null; mtime: string; }
interface ExportFolder { folder: string; path: string; mtime: string; videos: { name: string; path: string; size: number }[]; }

function fmtSize(b: number) {
  if (b > 1e9) return `${(b/1e9).toFixed(1)} GB`;
  if (b > 1e6) return `${(b/1e6).toFixed(0)} MB`;
  return `${(b/1e3).toFixed(0)} KB`;
}

// ─── Repurpose into Shorts (clip the long-form → schedule the snippets) ──────────

export function RepurposeSection({ accountId, clientName, vaultFolder }: {
  accountId: string; clientName: string; vaultFolder: string;
}) {
  const { byFolder } = usePrepare();
  const [queuedPaths, setQueuedPaths] = useState<Set<string>>(new Set());
  useEffect(() => {
    let active = true;
    const f = () => fetch(`/api/content/scheduler?account_id=${accountId}`).then(r => r.json())
      .then((posts: { mp4_url: string | null }[]) => { if (active) setQueuedPaths(new Set(posts.map(p => p.mp4_url).filter(Boolean) as string[])); }).catch(() => {});
    f(); const t = setInterval(f, 15000); return () => { active = false; clearInterval(t); };
  }, [accountId]);
  const [source, setSource] = useState("");
  const [stashing, setStashing] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // Repurpose runs in an app-level provider → survives navigation AND reload.
  const repurposeCtx = useRepurpose();
  const activeRepurpose = repurposeCtx.jobs.find(j => j.meta?.accountId === accountId && j.state === "running");
  const running = !!activeRepurpose;
  const phase = activeRepurpose?.phase ?? "";
  const log = activeRepurpose?.output ?? "";

  // Native Finder / drag-drop a long-form file → stream it to a local working file the
  // snippet-extractor can read, then use that path as the source.
  async function stashFile(f: File) {
    setStashing(true);
    try {
      const r = await fetch("/api/content/files/stash", { method: "POST", headers: { "x-filename": f.name }, body: f }).then(x => x.json());
      if (r.path) setSource(r.path);
    } finally { setStashing(false); }
  }
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [exported, setExported] = useState<ExportFolder[]>([]);
  const [scheduleProject, setScheduleProject] = useState<ExportFolder | null>(null);
  const [doneFolders, setDoneFolders] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  function toggleExpand(name: string) {
    setExpanded(prev => { const n = new Set(prev); n.has(name) ? n.delete(name) : n.add(name); return n; });
  }

  const doneKey = `yt-repurpose-done-${accountId}`;
  useEffect(() => {
    try { setDoneFolders(new Set(JSON.parse(localStorage.getItem(doneKey) ?? "[]"))); } catch {}
  }, [doneKey]);
  function toggleDone(folder: string) {
    setDoneFolders(prev => {
      const n = new Set(prev); n.has(folder) ? n.delete(folder) : n.add(folder);
      localStorage.setItem(doneKey, JSON.stringify([...n]));
      return n;
    });
  }

  const loadProjects = useCallback(async () => {
    const r = await fetch(`/api/content/editing/projects?vault_folder=${encodeURIComponent(vaultFolder)}`).then(r => r.json()).catch(() => ({ projects: [], exported: [] }));
    // YouTube tab = snippet-extractor (repurposing) projects only
    const isSnippets = (name: string) => /snippets/i.test(name);
    setProjects((r.projects ?? []).filter((p: ProjectInfo) => p.mode === "snippets" || isSnippets(p.name)));
    setExported((r.exported ?? []).filter((f: ExportFolder) => isSnippets(f.folder)));
  }, [vaultFolder]);
  useEffect(() => { loadProjects(); }, [loadProjects]);

  function repurpose() {
    if (!source.trim()) return;
    repurposeCtx.start({ source: source.trim(), clientName, accountId });
  }

  // Reload the projects list whenever a repurpose for this client finishes (live or
  // completed server-side while we were elsewhere / reloaded).
  const completedRepurpose = repurposeCtx.jobs.filter(j => j.meta?.accountId === accountId && j.state !== "running").length;
  const prevRepurpose = useRef(completedRepurpose);
  useEffect(() => {
    if (completedRepurpose > prevRepurpose.current) loadProjects();
    prevRepurpose.current = completedRepurpose;
  }, [completedRepurpose, loadProjects]);

  return (
    <div className="rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)] overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--panel-2)]">
        <div className="flex items-center gap-2">
          <Scissors size={13} className="text-[#FF0000]" />
          <p className="text-xs font-semibold text-[var(--text)]">Repurpose into Clips</p>
        </div>
        <button onClick={loadProjects} className="text-[var(--faint)] hover:text-[var(--text)] transition-colors"><RefreshCw size={11} /></button>
      </div>

      <div className="divide-y divide-[var(--panel-2)]">
        {/* Launch clipping on the no-subtitles long-form export */}
        <div className="px-4 py-3 space-y-2" {...fileDropProps(stashFile)}>
          <label className="flex items-center justify-between text-[10px] text-[var(--faint)] uppercase tracking-wider">
            <span>Long-form video (no-subtitles export)</span>
            <button onClick={() => fileRef.current?.click()} className="flex items-center gap-1 text-[10px] text-[#FF0000] hover:underline normal-case"><FolderOpen size={10} /> Choose file…</button>
          </label>
          <input ref={fileRef} type="file" accept="video/*" className="hidden"
            onChange={e => { const f = e.target.files?.[0]; if (f) stashFile(f); }} />
          <input value={source} onChange={e => setSource(e.target.value)}
            placeholder="Drop a file here, choose one, or paste a path / YouTube / Drive URL"
            className="w-full rounded-lg border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[#FF0000] focus:outline-none" />
          {stashing && <p className="text-[10px] text-[#A855F7] flex items-center gap-1"><Loader2 size={10} className="animate-spin" /> Loading file…</p>}
          <button onClick={repurpose} disabled={running || stashing || !source.trim()}
            className="w-full flex items-center justify-center gap-2 rounded-lg bg-[#FF0000] py-2 text-sm font-medium text-[var(--text)] hover:bg-[#cc0000] disabled:opacity-30 transition-colors">
            {running ? <><Loader2 size={13} className="animate-spin" />Clipping…</> : <><Scissors size={13} />Clip into snippets</>}
          </button>
          {(running || phase) && <p className="text-[10px] text-[var(--ember)]">{phase}</p>}
          {log && <pre className="text-[9px] text-[var(--faint)] font-mono bg-[var(--bg)] rounded-lg p-2 max-h-24 overflow-y-auto whitespace-pre-wrap">{log}</pre>}
        </div>

        {/* Active repurpose projects */}
        {projects.length > 0 && (
          <div className="px-4 py-3 space-y-2">
            <p className="text-[10px] text-[var(--faint)] uppercase tracking-wider">In progress</p>
            {projects.slice(0, 4).map(p => (
              <div key={p.name} className="flex items-center gap-2 rounded-lg border border-[var(--panel-2)] bg-[var(--panel-2)] px-3 py-2">
                <PlayCircle size={12} className={p.active ? "text-[#22C55E] live-dot" : "text-[var(--faint)]"} />
                <p className="text-[11px] text-[var(--muted)] truncate flex-1">{p.name}</p>
                <span className="text-[9px] text-[var(--faint)]">{p.active ? "running" : "idle"}</span>
                <button onClick={() => window.open("http://localhost:3333", "_blank")}
                  className="text-[10px] text-[var(--ember)] hover:underline">Studio ↗</button>
              </div>
            ))}
          </div>
        )}

        {/* Exported clip sets — collapsible, bulk schedule + done checkoff */}
        <div className="px-4 py-3 space-y-2">
          <p className="text-[11px] font-medium text-[var(--faint)] uppercase tracking-wider flex items-center gap-2">
            <Check size={11} className="text-[#3B82F6]" /> Exported clip sets
            {exported.length > 0 && (
              <span className="text-[var(--faint)]">{exported.reduce((s, f) => s + f.videos.length, 0)} clips</span>
            )}
          </p>
          {exported.length === 0 ? (
            <p className="text-[11px] text-[var(--faint)]">No exported clips yet. Clip a video above, preview in Studio, export.</p>
          ) : exported.slice(0, 12).map(f => {
            const isDone = doneFolders.has(f.folder);
            const open = expanded.has(f.folder);
            return (
              <div key={f.folder} className="rounded-[14px] border border-[var(--panel-2)] bg-[var(--panel-2)]">
                {/* Collapsible header */}
                <div className="flex items-center gap-2 px-4 py-3">
                  <button onClick={() => toggleExpand(f.folder)} className="flex items-center gap-2 flex-1 min-w-0 text-left">
                    <ChevronRight size={13} className={`text-[var(--faint)] transition-transform flex-shrink-0 ${open ? "rotate-90" : ""}`} />
                    <p className="text-xs font-medium text-[var(--muted)] truncate">{f.folder}</p>
                    <span className="text-[10px] text-[var(--faint)] flex-shrink-0">{f.videos.length} clip{f.videos.length > 1 ? "s" : ""}</span>
                  </button>
                  {(() => {
                    const job = byFolder(f.folder);
                    const queuedN = f.videos.filter(v => queuedPaths.has(v.path)).length;
                    const allQueued = f.videos.length > 0 && queuedN === f.videos.length;
                    if (job?.status === "running") return (
                      <span className="flex items-center gap-1.5 rounded-full bg-[var(--blue)]/10 border border-[var(--ember)]/20 px-2 py-0.5 text-[10px] text-[var(--ember)] flex-shrink-0">
                        <Loader2 size={9} className="animate-spin" /> Preparing {job.done}/{job.total}…
                      </span>
                    );
                    if (isDone || allQueued || job?.status === "done") return (
                      <button onClick={() => toggleDone(f.folder)} title="Mark not scheduled"
                        className="flex items-center gap-1 rounded-md bg-[#22C55E]/10 border border-[#22C55E]/20 px-2 py-0.5 text-[10px] text-[#22C55E] hover:bg-[#22C55E]/20 transition-colors flex-shrink-0">
                        <Check size={9} /> All scheduled
                      </button>
                    );
                    return (
                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        {queuedN > 0 && <span className="text-[10px] text-[#22C55E]">{queuedN}/{f.videos.length} queued</span>}
                        <button onClick={() => setScheduleProject(f)}
                          className="flex items-center gap-1 rounded-full bg-[var(--blue)]/10 border border-[var(--ember)]/20 px-2 py-0.5 text-[10px] text-[var(--ember)] hover:bg-[var(--blue)]/20 transition-colors">
                          <Sparkles size={9} /> Schedule project
                        </button>
                        <button onClick={() => toggleDone(f.folder)} title="Mark scheduled/done" className="text-[var(--faint)] hover:text-[#22C55E]"><Check size={11} /></button>
                      </div>
                    );
                  })()}
                </div>
                {/* Clips (only when expanded) */}
                {open && (
                  <div className="space-y-1 px-4 pb-3 border-t border-[var(--panel-2)] pt-2">
                    {f.videos.map(v => {
                      const queued = queuedPaths.has(v.path);
                      return (
                      <div key={v.name} className="flex items-center gap-2 group">
                        <FolderOpen size={10} className={`flex-shrink-0 ${queued ? "text-[#22C55E]" : "text-[var(--faint)]"}`} />
                        <p className={`text-[10px] truncate flex-1 ${queued ? "text-[var(--dim)]" : "text-[var(--faint)]"}`}>{v.name}</p>
                        <span className="text-[10px] text-[var(--faint)]">{fmtSize(v.size)}</span>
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
      </div>

      {scheduleProject && (
        <ProjectScheduleModal
          folder={scheduleProject} accountId={accountId} clientName={clientName}
          onClose={() => setScheduleProject(null)}
          onDone={() => { toggleDone(scheduleProject.folder); window.location.href = "/scheduler"; }}
        />
      )}
    </div>
  );
}
