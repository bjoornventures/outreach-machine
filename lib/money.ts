import type { Deal, RevenueEntry } from "@/lib/tracking-types";

/**
 * The currency to display an account's money in. RevenueEntry carries no currency of its own, so an
 * account is treated as single-currency: we take the most common currency across its deals. Without
 * this, every aggregate was formatted as EUR — a SEK account's MRR read ~11× too small.
 */
export function dominantCurrency(deals: Deal[], fallback = "EUR"): string {
  const counts = new Map<string, number>();
  for (const d of deals) {
    if (!d.currency) continue;
    counts.set(d.currency, (counts.get(d.currency) ?? 0) + 1);
  }
  let best = fallback;
  let bestN = 0;
  for (const [cur, n] of counts) if (n > bestN) { best = cur; bestN = n; }
  return best;
}

/** Sum of active monthly deals — the recurring baseline. */
export function computeMrr(deals: Deal[]): number {
  return deals
    .filter((d) => d.status === "active" && d.interval === "monthly")
    .reduce((sum, d) => sum + Number(d.amount), 0);
}

/** Value of proposed deals — what's on the table right now. */
export function pipelineValue(deals: Deal[]): number {
  return deals
    .filter((d) => d.status === "proposed")
    .reduce((sum, d) => sum + Number(d.amount), 0);
}

/** Cash actually received in a given month (defaults to the current month). */
export function collectedInMonth(entries: RevenueEntry[], ref: Date = new Date()): number {
  const y = ref.getFullYear();
  const m = ref.getMonth();
  return entries
    .filter((e) => {
      const d = new Date(e.received_on + "T00:00:00");
      return d.getFullYear() === y && d.getMonth() === m;
    })
    .reduce((sum, e) => sum + Number(e.amount), 0);
}

export function formatMoney(n: number, currency = "EUR"): string {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency,
    maximumFractionDigits: 0,
  }).format(n);
}
