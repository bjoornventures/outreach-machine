"use client";

import { createContext, useContext } from "react";
import { useClient } from "@/components/content/ClientContext";
import { useDurableJob, type DurableJob } from "@/lib/content/jobs/useDurableJob";

export interface RepurposeOpts { source: string; clientName: string; accountId: string; }
export interface RepurposeMeta { accountId: string; }
export type RepurposeJob = DurableJob<RepurposeMeta>;

interface RepurposeCtxValue {
  jobs: RepurposeJob[];
  start: (opts: RepurposeOpts) => void;
  dismiss: (id: string) => void;
}

const Ctx = createContext<RepurposeCtxValue>({ jobs: [], start: () => {}, dismiss: () => {} });
export function useRepurpose() { return useContext(Ctx); }

export function RepurposeProvider({ children }: { children: React.ReactNode }) {
  const { client } = useClient();

  const dj = useDurableJob<RepurposeOpts, RepurposeMeta>({
    skill: "repurpose",
    endpoint: "/api/content/youtube/repurpose",
    accountId: client?.id ?? null,
    buildBody: (o) => ({ source: o.source, clientName: o.clientName, accountId: o.accountId }),
    labelOf: (o) => `Repurpose · ${o.clientName}`,
    metaOf: (o) => ({ accountId: o.accountId }),
    rehydrate: (row) => ({ label: `Repurpose · ${(row.args as { clientName?: string })?.clientName ?? ""}`, meta: { accountId: row.account_id } }),
  });

  return (
    <Ctx.Provider value={{ jobs: dj.jobs, start: (o) => { dj.start(o); }, dismiss: dj.dismiss }}>
      {children}
    </Ctx.Provider>
  );
}
