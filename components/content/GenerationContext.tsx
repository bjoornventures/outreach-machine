"use client";

import { createContext, useContext } from "react";
import { useClient } from "@/components/content/ClientContext";
import { useDurableJob } from "@/lib/content/jobs/useDurableJob";

export type ScriptFormat = "short-form" | "youtube" | "data-post" | "news-post" | "quote-post";
export type ScriptLength = "30s" | "60s" | "90s";

export interface HookCandidate { text: string; source: string }

export interface GenerationOpts {
  format: ScriptFormat;
  source: string;
  sourceType: "url" | "text" | "topic";
  accountId: string;
  clientName: string;
  length: ScriptLength;
  cta: string;
  stat: string;
  angle: string;
  attribution: string;
  label?: string; // short title shown in queue
  provenHooks?: string[];
  // Hooks ranked by relevance to THIS video (best-fit first). #1 leads the script; the rest
  // are shown in the review modal so Adam can swap the opening without regenerating.
  hookCandidates?: HookCandidate[];
}

export type JobStatus = "generating" | "done" | "error";

export interface GenerationJob {
  id: string;
  opts: GenerationOpts;
  status: JobStatus;
  output: string;
  error: string | null;
  startedAt: Date;
}

interface GenerationContextValue {
  jobs: GenerationJob[];
  addJob: (opts: GenerationOpts) => void;
  removeJob: (id: string) => void;
  clearDone: () => void;
}

const GenerationCtx = createContext<GenerationContextValue>({
  jobs: [], addJob: () => {}, removeJob: () => {}, clearDone: () => {},
});

export function useGeneration() { return useContext(GenerationCtx); }

/** Strip metadata headers and extract only the script body, regardless of output format. */
export { extractScript } from "@/lib/content/script-clean";

const FALLBACK_OPTS: GenerationOpts = {
  format: "short-form", source: "", sourceType: "topic", accountId: "", clientName: "",
  length: "60s", cta: "", stat: "", angle: "", attribution: "",
};

export function GenerationProvider({ children }: { children: React.ReactNode }) {
  const { client } = useClient();

  const dj = useDurableJob<GenerationOpts, GenerationOpts>({
    skill: "script",
    endpoint: "/api/content/agent/run",
    accountId: client?.id ?? null,
    buildBody: (o) => ({
      skill: "script",
      accountId: o.accountId,
      clientName: o.clientName,
      format: o.format,
      source: o.source || undefined,
      length: o.length,
      cta: o.cta || undefined,
      stat: o.stat || undefined,
      angle: o.angle || undefined,
      attribution: o.attribution || undefined,
      provenHooks: o.provenHooks,
      label: o.label,
    }),
    labelOf: (o) => o.label ?? `${o.format} script`,
    metaOf: (o) => o,
    // Reload survival: rebuild the queue card from the persisted run row.
    rehydrate: (row) => {
      const a = (row.args ?? {}) as Partial<GenerationOpts>;
      const meta: GenerationOpts = {
        ...FALLBACK_OPTS,
        format: (a.format as ScriptFormat) ?? "short-form",
        length: (a.length as ScriptLength) ?? "60s",
        clientName: a.clientName ?? "",
        accountId: a.accountId ?? "",
        source: a.source ?? "",
        label: a.label,
      };
      return { label: a.label ?? `${meta.format} script`, meta };
    },
  });

  const jobs: GenerationJob[] = dj.jobs.map((j) => ({
    id: j.id,
    opts: (j.meta as GenerationOpts) ?? FALLBACK_OPTS,
    status: j.state === "running" ? "generating" : j.state,
    output: j.output,
    error: j.error,
    startedAt: new Date(j.startedAt),
  }));

  const addJob = (opts: GenerationOpts) => { dj.start(opts); };
  const removeJob = (id: string) => dj.dismiss(id);
  const clearDone = () => jobs.filter((j) => j.status !== "generating").forEach((j) => dj.dismiss(j.id));

  return (
    <GenerationCtx.Provider value={{ jobs, addJob, removeJob, clearDone }}>
      {children}
    </GenerationCtx.Provider>
  );
}
