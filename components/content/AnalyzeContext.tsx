"use client";

import { createContext, useContext } from "react";
import { useClient } from "@/components/content/ClientContext";
import { useDurableJob, type DurableJob } from "@/lib/content/jobs/useDurableJob";

export interface AnalyzeOpts { postId: string; accountId: string; handle?: string; }
export interface AnalyzeMeta { postId: string; accountId: string; }
export type AnalyzeJob = DurableJob<AnalyzeMeta>;

interface AnalyzeCtxValue {
  jobs: AnalyzeJob[];
  start: (opts: AnalyzeOpts) => void;
  dismiss: (id: string) => void;
}

const Ctx = createContext<AnalyzeCtxValue>({ jobs: [], start: () => {}, dismiss: () => {} });
export function useAnalyze() { return useContext(Ctx); }

export function AnalyzeProvider({ children }: { children: React.ReactNode }) {
  const { client } = useClient();

  const dj = useDurableJob<AnalyzeOpts, AnalyzeMeta>({
    skill: "analyze-post",
    endpoint: "/api/content/research/analyze-post",
    accountId: client?.id ?? null,
    buildBody: (o) => ({ postId: o.postId, account_id: o.accountId }),
    labelOf: (o) => `Analyze reel${o.handle ? ` · @${o.handle}` : ""}`,
    metaOf: (o) => ({ postId: o.postId, accountId: o.accountId }),
    rehydrate: (row) => {
      const a = (row.args ?? {}) as { postId?: string };
      if (!a.postId) return null;
      return { label: "Analyze reel", meta: { postId: a.postId, accountId: row.account_id } };
    },
  });

  return (
    <Ctx.Provider value={{ jobs: dj.jobs, start: (o) => { dj.start(o); }, dismiss: dj.dismiss }}>
      {children}
    </Ctx.Provider>
  );
}
