"use client";

import { createContext, useContext } from "react";
import { useClient } from "@/components/content/ClientContext";
import { useDurableJob, type DurableJob } from "@/lib/content/jobs/useDurableJob";

export interface ScrapeOpts { accountId: string; clientName: string; deep?: boolean; deepHandle?: string; }
export interface ScrapeMeta { accountId: string; clientName: string; }
export type ScrapeJob = DurableJob<ScrapeMeta>;

interface ScrapeCtxValue {
  jobs: ScrapeJob[];
  start: (opts: ScrapeOpts) => void;
  dismiss: (id: string) => void;
}

const Ctx = createContext<ScrapeCtxValue>({ jobs: [], start: () => {}, dismiss: () => {} });
export function useScrape() { return useContext(Ctx); }

export function ScrapeProvider({ children }: { children: React.ReactNode }) {
  const { client } = useClient();

  const dj = useDurableJob<ScrapeOpts, ScrapeMeta>({
    skill: "scrape",
    endpoint: "/api/content/competitors/scrape",
    accountId: client?.id ?? null,
    buildBody: (o) => ({ account_id: o.accountId, client_name: o.clientName, deep: o.deep, deepHandle: o.deepHandle }),
    labelOf: (o) => o.deepHandle ? `Deep re-scan · @${o.deepHandle}` : `Scrape · ${o.clientName}`,
    metaOf: (o) => ({ accountId: o.accountId, clientName: o.clientName }),
    rehydrate: (row) => {
      const a = (row.args ?? {}) as { client_name?: string };
      return { label: `Scrape · ${a.client_name ?? ""}`, meta: { accountId: row.account_id, clientName: a.client_name ?? "" } };
    },
  });

  return (
    <Ctx.Provider value={{ jobs: dj.jobs, start: (o) => { dj.start(o); }, dismiss: dj.dismiss }}>
      {children}
    </Ctx.Provider>
  );
}
