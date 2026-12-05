// Who goes first in a send run. Pure, so it can be tested without a browser (tests/queue-order.test.ts).
//
// The order (14 Nov 2026): the people after the Loom (they said yes), then a first message still owed on a platform (the first message is on every
// platform the same day), then the follow-ups. A platform that missed for someone (no chat box, a conversation that could not be confirmed as
// theirs) goes after everyone it has not missed for.
//
// "After everyone" was never reached. A run sends four, new touches come due every hour, and on 14 Nov 2026 seventeen English people whose
// Instagram chat did not open on 11 Nov (Instagram missed for ten people in a row that morning) had not been tried once in three days: they sat
// on the map as "behind schedule" and nothing would ever have sent to them or closed them. So two places in every run belong to the people who
// have waited longest since a miss, 20 hours or more: they get their message, or they miss three runs and the platform comes off their card
// (orca-send.mts, "closed after three runs"). The people after the Loom still go first, and they are first among the retries too.

export type Miss = { n: number; last: string };
export type Queued = { item: { id: string; step: number }; t: { ch: string; dueDay?: string | null } };

/** 0 = after the Loom, 1 = a first message, 2 = a follow-up (and anything sent because of them: steps from 1000). */
export const rankOf = (q: Queued): number => (q.item.step >= 100 && q.item.step < 1000 ? 0 : q.item.step === 0 ? 1 : 2);

export function orderQueue<T extends Queued>(queue: T[], misses: Record<string, Miss | undefined>, now = Date.now(), opts: { waitH?: number; places?: number } = {}): T[] {
  const waitMs = (opts.waitH ?? 20) * 3600_000, places = opts.places ?? 2;
  const missOf = (q: T) => misses[`${q.item.id}:${q.t.ch}`];
  const n = (q: T) => missOf(q)?.n ?? 0;
  // inside one rank, the step that has been due longest goes first (23 Nov 2026: a run sends four and the list came in the same order every
  // time, so five English people's follow-up 1 on Instagram sat at the end for four days while newer ones went out before them)
  const due = (q: T) => String(q.t.dueDay ?? "");
  const sorted = [...queue].sort((a, b) => (n(a) - n(b)) || (rankOf(a) - rankOf(b)) || due(a).localeCompare(due(b)));
  const waited = (q: T) => { const m = missOf(q); const t = m?.n ? Date.parse(m.last) : NaN; return Number.isFinite(t) ? now - t : 0; };
  const again = sorted.filter((q) => waited(q) >= waitMs).sort((a, b) => (rankOf(a) - rankOf(b)) || (waited(b) - waited(a))).slice(0, places);
  if (!again.length) return sorted;
  const rest = sorted.filter((q) => !again.includes(q));
  // after the people who said yes and have never missed; with one sure send between the two, so two dead chats in a row never look like the platform being down
  let at = 0; while (at < rest.length && rankOf(rest[at]) === 0 && n(rest[at]) === 0) at++;
  rest.splice(at, 0, again[0]);
  if (again[1]) rest.splice(Math.min(rest.length, at + 2), 0, again[1]);
  return rest;
}
