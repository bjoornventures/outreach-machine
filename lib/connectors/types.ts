import type { Account, DataSource } from "@/lib/tracking-types";

export interface MetricPoint {
  metric: string;
  value: number;
  capturedOn: string; // YYYY-MM-DD
  meta?: Record<string, unknown>;
}

export interface ConfigField {
  key: string;
  label: string;
  placeholder?: string;
}

/**
 * A pluggable data source. `configFields` drives the generic per-account
 * config UI; `sync` fetches today's metric points. Time-series accumulate in
 * the `metrics` table via daily upserts (source_id, metric, captured_on).
 */
export interface Connector {
  type: string;
  label: string;
  /** Which metrics this connector emits (for chart labels). */
  metrics: string[];
  configFields: ConfigField[];
  sync(source: DataSource, account: Account): Promise<MetricPoint[]>;
}

// Local calendar day (not UTC) so a metric captured before 08:00 in Bali (UTC+8) is stamped with the
// right date and lines up with the rest of the app's day boundaries (lib/followup dayKey).
export function today(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}
