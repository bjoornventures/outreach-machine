// Parked work coming back.
//
// Parking a to-do (migration 0044) only earns its keep if the row RETURNS. Otherwise "snooze until
// the 29th" is a nicer-looking way of losing a prospect: Cole says she is waiting, the row goes
// quiet, and nothing on any screen ever mentions her again.
//
// So this is the other half of the feature, and it runs before anything reads the board.

import { supabaseAdmin as db } from "./supabase";

/** Local (Bali) day key — matches lib/limits.ts and lib/agency-today.ts. Adam's today, not UTC's. */
function localDayKey(d: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Makassar",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

export interface WokenTodo {
  id: string;
  text: string;
  accountId: string | null;
  reason: string | null;
}

/**
 * Turn every to-do whose park has expired back into open work, due today.
 *
 * Cheap and bounded by construction: the index in 0044 covers exactly the live snoozed rows, and
 * on any given day approximately none of them are due. That is why this can be called on the read
 * path (buildAgencyToday) as well as from the hourly cron — the screen must never show a stale
 * park, and a park that only wakes when a cron happens to have run is a park you cannot trust.
 *
 * `due_on` is set to today deliberately. A woken row is not overdue — nothing was missed, the wait
 * was the plan — and inheriting an old due date would paint it red the second it reappeared, which
 * is precisely the false alarm the parking removed.
 */
export async function wakeParkedTodos(): Promise<WokenTodo[]> {
  const today = localDayKey();

  const { data, error } = await db
    .from("todos")
    .update({ state: "open", due_on: today, snoozed_until: null })
    .lte("snoozed_until", today)
    .neq("state", "done")
    .select("id, text, account_id, snooze_reason");

  if (error) {
    // Never throw from the read path. A failed wake means the board is a day stale, which is bad;
    // a throw means /today renders an error page, which is worse.
    console.error("[todo-wake] could not wake parked to-dos:", error.message);
    return [];
  }

  const rows = (data ?? []) as { id: string; text: string; account_id: string | null; snooze_reason: string | null }[];
  if (rows.length) console.log(`[todo-wake] woke ${rows.length} parked to-do(s)`);

  // `snooze_reason` is KEPT, not cleared. It is the note that says why this went quiet — the thing
  // he needs most on the morning it comes back.
  return rows.map((r) => ({ id: r.id, text: r.text, accountId: r.account_id, reason: r.snooze_reason }));
}
