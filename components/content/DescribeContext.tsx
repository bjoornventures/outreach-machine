"use client";

import { createContext, useContext } from "react";
import { useClient } from "@/components/content/ClientContext";
import { useDurableJob, type DurableJob } from "@/lib/content/jobs/useDurableJob";

export interface DescribeOpts {
  source: string; videoTitle: string; ctaLine: string; clientName: string; accountId: string;
}
export interface DescribeMeta { accountId: string; }
export type DescribeJob = DurableJob<DescribeMeta>;

interface DescribeCtxValue {
  jobs: DescribeJob[];
  start: (opts: DescribeOpts) => void;
  dismiss: (id: string) => void;
}

const Ctx = createContext<DescribeCtxValue>({ jobs: [], start: () => {}, dismiss: () => {} });
export function useDescribe() { return useContext(Ctx); }

export function DescribeProvider({ children }: { children: React.ReactNode }) {
  const { client } = useClient();

  const dj = useDurableJob<DescribeOpts, DescribeMeta>({
    skill: "youtube-description",
    endpoint: "/api/content/agent/run",
    accountId: client?.id ?? null,
    buildBody: (o) => ({
      skill: "youtube-description",
      clientName: o.clientName,
      accountId: o.accountId,
      source: o.source,
      videoTitle: o.videoTitle,
      ctaLine: o.ctaLine,
      label: `YT description${o.videoTitle ? ` · ${o.videoTitle}` : ""}`,
    }),
    labelOf: (o) => `YT description${o.videoTitle ? ` · ${o.videoTitle}` : ""}`,
    metaOf: (o) => ({ accountId: o.accountId }),
    rehydrate: (row) => {
      const a = (row.args ?? {}) as { accountId?: string; label?: string };
      return { label: a.label ?? "YT description", meta: { accountId: a.accountId ?? row.account_id } };
    },
  });

  return (
    <Ctx.Provider value={{ jobs: dj.jobs, start: (o) => { dj.start(o); }, dismiss: dj.dismiss }}>
      {children}
    </Ctx.Provider>
  );
}
