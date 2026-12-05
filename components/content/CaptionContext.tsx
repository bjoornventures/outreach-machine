"use client";

import { createContext, useContext } from "react";
import { useClient } from "@/components/content/ClientContext";
import { useDurableJob, type DurableJob } from "@/lib/content/jobs/useDurableJob";
import type { Platform } from "@/lib/content/supabase";

export interface CaptionOpts {
  source: string;
  captionLength: "short" | "medium" | "long";
  clientName: string;
  accountId: string;
  platforms: Platform[];
}
export interface CaptionMeta { accountId: string; platforms: Platform[]; }
export type CaptionJob = DurableJob<CaptionMeta>;

interface CaptionCtxValue {
  jobs: CaptionJob[];
  start: (opts: CaptionOpts) => void;
  dismiss: (id: string) => void;
}

const Ctx = createContext<CaptionCtxValue>({ jobs: [], start: () => {}, dismiss: () => {} });
export function useCaption() { return useContext(Ctx); }

export function CaptionProvider({ children }: { children: React.ReactNode }) {
  const { client } = useClient();

  const dj = useDurableJob<CaptionOpts, CaptionMeta>({
    skill: "caption",
    endpoint: "/api/content/agent/run",
    accountId: client?.id ?? null,
    buildBody: (o) => ({
      skill: "caption",
      clientName: o.clientName,
      accountId: o.accountId,
      source: o.source,
      captionLength: o.captionLength,
      platforms: o.platforms,
      label: "Captions",
    }),
    labelOf: () => "Captions",
    metaOf: (o) => ({ accountId: o.accountId, platforms: o.platforms }),
    rehydrate: (row) => {
      const a = (row.args ?? {}) as { accountId?: string; platforms?: Platform[] };
      return { label: "Captions", meta: { accountId: a.accountId ?? row.account_id, platforms: a.platforms ?? [] } };
    },
  });

  return (
    <Ctx.Provider value={{ jobs: dj.jobs, start: (o) => { dj.start(o); }, dismiss: dj.dismiss }}>
      {children}
    </Ctx.Provider>
  );
}
