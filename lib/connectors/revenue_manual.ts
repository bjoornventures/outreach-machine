import { db } from "@/lib/db";
import type { DataSource, Deal, RevenueEntry } from "@/lib/tracking-types";
import type { Connector, MetricPoint } from "./types";
import { today } from "./types";
import { computeMrr, collectedInMonth } from "@/lib/money";

/**
 * No external fetch — derives money metrics from deals + revenue_entries so
 * revenue shows up on the same time-series charts as reach metrics.
 */
export const revenueManualConnector: Connector = {
  type: "revenue_manual",
  label: "Revenue (manual)",
  metrics: ["mrr", "collected_this_month"],
  configFields: [],

  async sync(source: DataSource): Promise<MetricPoint[]> {
    const [{ data: dealRows }, { data: revRows }] = await Promise.all([
      db.from("deals").select("*").eq("account_id", source.account_id),
      db.from("revenue_entries").select("*").eq("account_id", source.account_id),
    ]);
    const deals = (dealRows ?? []) as Deal[];
    const revenue = (revRows ?? []) as RevenueEntry[];
    const d = today();
    return [
      { metric: "mrr", value: computeMrr(deals), capturedOn: d },
      { metric: "collected_this_month", value: collectedInMonth(revenue), capturedOn: d },
    ];
  },
};
