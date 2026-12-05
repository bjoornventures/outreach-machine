import type { Account, DataSource } from "@/lib/tracking-types";
import type { Connector, MetricPoint } from "./types";
import { today } from "./types";

/**
 * Stripe — cash actually collected (the truth beneath "MRR"). Needs a secret or
 * restricted key with read access to Charges + Subscriptions. Key from the source
 * config or STRIPE_SECRET_KEY env. Metrics: money collected this month + active subs.
 */
async function stripeGet<T>(path: string, key: string): Promise<T> {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    headers: { Authorization: `Bearer ${key}` },
  });
  if (!res.ok) throw new Error(`Stripe ${res.status}`);
  return (await res.json()) as T;
}

interface Charge { amount: number; currency: string; paid: boolean; refunded: boolean; }
interface Sub { items: { data: { quantity?: number; price?: { unit_amount?: number; recurring?: { interval?: string } } }[] } }

export const stripeConnector: Connector = {
  type: "stripe",
  label: "Stripe (cash in)",
  metrics: ["stripe_collected_this_month", "stripe_active_subs", "stripe_mrr"],
  configFields: [{ key: "api_key", label: "Secret / restricted key", placeholder: "sk_live_… or rk_live_…" }],

  async sync(source: DataSource, _account: Account): Promise<MetricPoint[]> {
    const key = source.config.api_key || process.env.STRIPE_SECRET_KEY;
    if (!key) throw new Error("no Stripe key (set it on the source or STRIPE_SECRET_KEY)");

    const now = new Date();
    const monthStart = Math.floor(new Date(now.getFullYear(), now.getMonth(), 1).getTime() / 1000);

    const charges = await stripeGet<{ data: Charge[] }>(`charges?created[gte]=${monthStart}&limit=100`, key);
    const collected = charges.data
      .filter((c) => c.paid && !c.refunded)
      .reduce((sum, c) => sum + c.amount, 0) / 100;

    const subs = await stripeGet<{ data: Sub[] }>(`subscriptions?status=active&limit=100`, key);
    const mrr = subs.data.reduce((sum, s) => {
      for (const it of s.items.data) {
        const amt = (it.price?.unit_amount ?? 0) * (it.quantity ?? 1);
        const interval = it.price?.recurring?.interval;
        sum += interval === "year" ? amt / 12 : amt; // normalize yearly → monthly
      }
      return sum;
    }, 0) / 100;

    const d = today();
    return [
      { metric: "stripe_collected_this_month", value: Math.round(collected), capturedOn: d },
      { metric: "stripe_active_subs", value: subs.data.length, capturedOn: d },
      { metric: "stripe_mrr", value: Math.round(mrr), capturedOn: d },
    ];
  },
};
