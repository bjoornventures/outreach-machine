"use client";

import { createContext, useContext, useRef, useState } from "react";
import { Loader2, Check, X, UploadCloud, RotateCw } from "lucide-react";

export interface UploadOpts {
  accountId: string;
  clientName: string;
  title: string;
  videoFile: File | null;
  videoUrl: string;     // used if no file (pasted URL)
  thumbFile: File | null;
  thumbUrl: string;
  description: string;
  tags: string;
  ctaLine?: string;
  scheduledAt: string | null;
  onDone?: () => void;
}

export interface UploadJob {
  id: string;
  accountId: string;                       // client the upload was started for (scopes the queue)
  title: string;
  progress: number;                       // 0-100 video upload
  state: "running" | "done" | "error";
  phase: string;
}

interface UploadCtxValue {
  jobs: UploadJob[];
  startUpload: (opts: UploadOpts) => void;
  retry: (id: string) => void;
  dismiss: (id: string) => void;
}

const Ctx = createContext<UploadCtxValue>({ jobs: [], startUpload: () => {}, retry: () => {}, dismiss: () => {} });
export function useUpload() { return useContext(Ctx); }

// Stash a file to a local working file (browser → localhost, fast) with progress, so the
// SERVER can do the slow Zernio upload. XHR is used so we can report progress.
function stashFile(file: File, onProgress: (pct: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/content/files/stash");
    xhr.setRequestHeader("x-filename", file.name);
    xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => {
      try { const d = JSON.parse(xhr.responseText); d.path ? resolve(d.path) : reject(new Error(d.error || "stash failed")); }
      catch { reject(new Error("stash failed")); }
    };
    xhr.onerror = () => reject(new Error("network error while preparing file"));
    xhr.send(file);
  });
}

export function UploadProvider({ children }: { children: React.ReactNode }) {
  const [jobs, setJobs] = useState<UploadJob[]>([]);
  // Keep each job's opts (incl. the File) so a failed upload can be retried from the queue
  const optsRef = useRef<Map<string, UploadOpts>>(new Map());
  const patch = (id: string, p: Partial<UploadJob>) => setJobs(prev => prev.map(j => j.id === id ? { ...j, ...p } : j));

  async function run(id: string, opts: UploadOpts) {
    try {
      // 1. Stash video + thumbnail to localhost (fast). This is the only browser-bound step —
      //    after this, the server does the slow upload, so backgrounding the tab is fine.
      patch(id, { state: "running", phase: "Preparing… 0%", progress: 0 });
      const videoPath = opts.videoFile ? await stashFile(opts.videoFile, pct => patch(id, { progress: pct, phase: `Preparing… ${pct}%` })) : null;
      const thumbnailPath = opts.thumbFile ? await stashFile(opts.thumbFile, () => {}) : null;

      // 2. Hand off to the SERVER — it uploads to Zernio + schedules + auto-describes, and keeps
      //    running even if this tab is backgrounded/suspended (only stops if the Mac sleeps).
      patch(id, { progress: 100, phase: "Uploading to Zernio (runs on the server)…" });
      const res = await fetch("/api/content/youtube/publish-bg", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          videoPath, videoUrl: opts.videoUrl, thumbnailPath, thumbUrl: opts.thumbUrl,
          title: opts.title, description: opts.description, tags: opts.tags, ctaLine: opts.ctaLine,
          scheduledAt: opts.scheduledAt, accountId: opts.accountId, clientName: opts.clientName,
        }),
      });
      const reader = res.body!.getReader(); const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n"); buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const e = JSON.parse(line.slice(6)) as { type: string; text?: string; message?: string; pct?: number };
          if (e.type === "phase") patch(id, { phase: e.text!, ...(e.text!.startsWith("Uploading to Zernio") ? { progress: 0 } : {}) });
          if (e.type === "uploadpct") patch(id, { progress: e.pct!, phase: `Uploading to Zernio… ${e.pct}%` });
          if (e.type === "done") patch(id, { state: "done", progress: 100, phase: opts.scheduledAt ? "Scheduled ✓" : "Queued ✓ — description + tags added" });
          if (e.type === "error") patch(id, { state: "error", phase: e.message ?? "Failed" });
        }
      }
      opts.onDone?.();
      setTimeout(() => dismiss(id), 8000);
    } catch (e) {
      // Connection dropped (e.g. tab suspended) — the server keeps going; surface a soft note
      patch(id, { state: "error", phase: `${String(e)} — check the queue; the server may still be finishing` });
    }
  }

  function startUpload(opts: UploadOpts) {
    const id = Math.random().toString(36).slice(2);
    optsRef.current.set(id, opts);
    setJobs(prev => [{ id, accountId: opts.accountId, title: opts.title || "Untitled", progress: 0, state: "running", phase: "Starting…" }, ...prev]);
    run(id, opts); // app-level — survives navigation
  }

  function retry(id: string) {
    const opts = optsRef.current.get(id);
    if (!opts) return;
    patch(id, { state: "running", phase: "Retrying…", progress: 0 });
    run(id, opts);
  }

  function dismiss(id: string) { optsRef.current.delete(id); setJobs(prev => prev.filter(j => j.id !== id)); }

  return (
    <Ctx.Provider value={{ jobs, startUpload, retry, dismiss }}>
      {children}
    </Ctx.Provider>
  );
}

// One upload job rendered as a queue card — shown in the YouTube queue while uploading.
export function UploadQueueItem({ job, onRetry, onDismiss }: { job: UploadJob; onRetry: () => void; onDismiss: () => void }) {
  return (
    <div className="rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-3 fade-in">
      <div className="flex items-center gap-2">
        {job.state === "done" ? <Check size={13} className="text-[#22C55E] flex-shrink-0" />
          : job.state === "error" ? <X size={13} className="text-[#EF4444] flex-shrink-0" />
          : <Loader2 size={13} className="animate-spin text-[#FF0000] flex-shrink-0" />}
        <span className="text-[11px] text-[var(--text)] truncate flex-1">{job.title}</span>
        <button onClick={onDismiss} className="text-[var(--faint)] hover:text-[var(--text)]"><X size={11} /></button>
      </div>
      <p className="text-[10px] text-[var(--faint)] mt-1 flex items-center gap-1">
        <UploadCloud size={9} className="flex-shrink-0" />
        <span className="truncate">{job.phase}</span>
      </p>
      {job.state === "running" && (
        <div className="mt-1.5 h-1 w-full rounded-full bg-[var(--bg)] overflow-hidden">
          <div className="h-full bg-[#FF0000] transition-all duration-300" style={{ width: `${Math.max(job.progress, 4)}%` }} />
        </div>
      )}
      {job.state === "error" && (
        <button onClick={onRetry}
          className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--bg)] py-1.5 text-[11px] text-[var(--muted)] hover:border-[#FF0000] hover:text-[var(--text)] transition-colors">
          <RotateCw size={11} /> Retry upload
        </button>
      )}
    </div>
  );
}
