import { db } from "@/lib/db";
import type { Account, DataSource } from "@/lib/tracking-types";
import type { Connector } from "./types";
import { instagramConnector } from "./instagram";
import { telegramConnector } from "./telegram";
import { revenueManualConnector } from "./revenue_manual";
import { calendlyConnector } from "./calendly";
import { stripeConnector } from "./stripe";

/** Adding a data source type = one new file + one line here. */
export const CONNECTORS: Record<string, Connector> = {
  instagram: instagramConnector,
  telegram: telegramConnector,
  revenue_manual: revenueManualConnector,
  calendly: calendlyConnector,
  stripe: stripeConnector,
};

// Never run more than 2 external syncs at once (Apify / scrapes are the heavy ones).
const MAX_CONCURRENT_SYNCS = 2;

export interface SyncOutcome {
  sourceId: string;
  type: string;
  ok: boolean;
  points: number;
  error?: string;
}

/** Sync one source now and persist its metric points. */
export async function syncSource(source: DataSource): Promise<SyncOutcome> {
  const connector = CONNECTORS[source.type];
  if (!connector) {
    return { sourceId: source.id, type: source.type, ok: false, points: 0, error: `unknown connector: ${source.type}` };
  }
  const { data: aRow } = await db.from("accounts").select("*").eq("id", source.account_id).single();
  const account = aRow as Account | null;
  if (!account) {
    return { sourceId: source.id, type: source.type, ok: false, points: 0, error: "account not found" };
  }

  try {
    const points = await connector.sync(source, account);
    for (const p of points) {
      await db.from("metrics").upsert(
        {
          source_id: source.id,
          account_id: source.account_id,
          metric: p.metric,
          value: p.value,
          captured_on: p.capturedOn,
          meta: p.meta ?? null,
        },
        { onConflict: "source_id,metric,captured_on" }
      );
    }
    await db
      .from("data_sources")
      .update({ last_synced_at: new Date().toISOString(), last_error: null })
      .eq("id", source.id);
    return { sourceId: source.id, type: source.type, ok: true, points: points.length };
  } catch (e) {
    await db
      .from("data_sources")
      .update({ last_synced_at: new Date().toISOString(), last_error: String(e).slice(0, 500) })
      .eq("id", source.id);
    return { sourceId: source.id, type: source.type, ok: false, points: 0, error: String(e) };
  }
}

/** Sync all enabled sources whose interval has elapsed, capped concurrency. */
export async function syncDueSources(): Promise<SyncOutcome[]> {
  const { data } = await db.from("data_sources").select("*").eq("enabled", true);
  const sources = ((data ?? []) as DataSource[]).filter((s) => {
    if (!s.last_synced_at) return true;
    const ageHours = (Date.now() - new Date(s.last_synced_at).getTime()) / 3600000;
    return ageHours >= s.sync_interval_hours;
  });

  const outcomes: SyncOutcome[] = [];
  let i = 0;
  async function worker() {
    while (i < sources.length) {
      const source = sources[i++];
      outcomes.push(await syncSource(source));
    }
  }
  await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_SYNCS, sources.length) }, worker));
  return outcomes;
}
