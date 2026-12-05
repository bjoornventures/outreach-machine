"use client";

import { createContext, useContext, useState } from "react";

type Platform = "instagram" | "tiktok" | "youtube" | "linkedin" | "facebook" | "x";
type CaptionLen = "short" | "medium" | "long";

export interface PrepareOpts {
  folder: string;
  videos: { name: string; path: string; length: CaptionLen }[];
  accountId: string;
  clientName: string;
  platforms: Platform[];
  genCaptions: boolean;
  onDone?: () => void;
}

export interface PrepareJob {
  id: string;
  folder: string;
  total: number;
  done: number;
  current: string;
  status: "running" | "done" | "error";
  warnings: string[]; // clips that queued without a caption (transcription/caption failures)
}

interface PrepareCtx {
  jobs: PrepareJob[];
  startPrepare: (o: PrepareOpts) => void;
  byFolder: (folder: string) => PrepareJob | undefined;
  dismiss: (id: string) => void;
}

const Ctx = createContext<PrepareCtx>({ jobs: [], startPrepare: () => {}, byFolder: () => undefined, dismiss: () => {} });
export function usePrepare() { return useContext(Ctx); }


export function PrepareProvider({ children }: { children: React.ReactNode }) {
  const [jobs, setJobs] = useState<PrepareJob[]>([]);
  const patch = (id: string, p: Partial<PrepareJob>) => setJobs(prev => prev.map(j => j.id === id ? { ...j, ...p } : j));

  async function run(id: string, opts: PrepareOpts) {
    try {
      // Hand the whole batch to the SERVER — it transcribes + captions + queues every clip and
      // keeps going even if this tab is backgrounded/suspended (only stops if the Mac sleeps).
      const res = await fetch("/api/content/editing/prepare-project", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          folder: opts.folder, videos: opts.videos, platforms: opts.platforms,
          genCaptions: opts.genCaptions, accountId: opts.accountId, clientName: opts.clientName,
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
          const e = JSON.parse(line.slice(6)) as { type: string; done?: number; total?: number; current?: string; message?: string };
          if (e.type === "progress") patch(id, { done: e.done ?? 0, total: e.total ?? opts.videos.length, current: e.current ?? "" });
          if (e.type === "warning") setJobs(prev => prev.map(j => j.id === id ? { ...j, warnings: [...j.warnings, `${e.current ?? "clip"}: ${e.message ?? "caption failed"}`] } : j));
          if (e.type === "done") { patch(id, { status: "done", done: e.total ?? opts.videos.length }); opts.onDone?.(); }
          if (e.type === "error") patch(id, { status: "error" });
        }
      }
      setTimeout(() => dismiss(id), 10000);
    } catch {
      patch(id, { status: "error" });
    }
  }

  function startPrepare(opts: PrepareOpts) {
    const id = Math.random().toString(36).slice(2);
    setJobs(prev => [{ id, folder: opts.folder, total: opts.videos.length, done: 0, current: "", status: "running", warnings: [] }, ...prev.filter(j => j.folder !== opts.folder)]);
    run(id, opts); // app-level — survives navigation
  }

  function byFolder(folder: string) { return jobs.find(j => j.folder === folder); }
  function dismiss(id: string) { setJobs(prev => prev.filter(j => j.id !== id)); }

  return <Ctx.Provider value={{ jobs, startPrepare, byFolder, dismiss }}>{children}</Ctx.Provider>;
}
