// Give each day's email batch a single start time instead of dribbling it across the day.
//
// The sender ships whatever is DUE at the moment a tick runs. Dating a day's 34 first-touches
// across 09:00-17:00 therefore meant each tick caught only the slice that had ripened, and at
// 15:00 Adam had seen one new message go out. He wants the day's batch to start at noon and
// drain in one pass, and at this volume that is fine: the per-mailbox cap (30) and the 45s gap
// between sends are what protect a warming domain, not the hour of day. 46 emails across four
// mailboxes is twelve each, ~35 minutes of wire time.
//
//   npx tsx scripts/pace-daily-batch.mts --dry
//   npx tsx scripts/pace-daily-batch.mts --hour 12
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { fetchAllPages } = await import("../lib/supabase");

const dry = process.argv.includes("--dry");
const at = (n: string, d: number) => { const i = process.argv.indexOf(n); return i >= 0 && process.argv[i+1] ? Number(process.argv[i+1]) : d; };
const HOUR = at("--hour", 12);

type T = { id: string; due_at: string; template_key: string | null };
const rows = await fetchAllPages<T>((f, t) => db.from("touches")
  .select("id,due_at,template_key")
  .eq("channel", "email").eq("auto", true).eq("status", "pending")
  .not("due_at", "is", null).range(f, t));

// Group by the LOCAL day each touch already falls on — the daily volume is deliberate, only the
// within-day spread is being collapsed.
const byDay = new Map<string, T[]>();
for (const r of rows) {
  const d = new Date(r.due_at);
  const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
  (byDay.get(key) ?? byDay.set(key, []).get(key)!).push(r);
}

const isFirst = (t: T) => t.template_key === "email_observation" || t.template_key === "email_high_value_first";
console.log(`${dry ? "DRY RUN" : "APPLYING"} — ${rows.length} scheduled email touch(es) across ${byDay.size} day(s), batch start ${HOUR}:00\n`);

let moved = 0;
const days = [...byDay].sort();
for (const [day, list] of days.slice(0, 8)) {
  console.log(`  ${day}  ${String(list.length).padStart(3)} total · ${list.filter(isFirst).length} first-touch`);
}
if (days.length > 8) console.log(`  … and ${days.length - 8} more days`);

for (const [day, list] of days) {
  const [y, m, d] = day.split("-").map(Number);
  const start = new Date(y, m - 1, d, HOUR, 0, 0, 0);
  // A day already past its batch hour starts now, not retroactively.
  const base = start.getTime() < Date.now() ? Date.now() + 60_000 : start.getTime();
  for (const r of list) {
    const due = new Date(base).toISOString();
    if (r.due_at === due) continue;
    if (!dry) {
      const { error } = await db.from("touches").update({ due_at: due }).eq("id", r.id).eq("status", "pending");
      if (error) { console.error(`  ${r.id}: ${error.message}`); continue; }
    }
    moved++;
  }
}
console.log(`\n${dry ? "would move" : "moved"} ${moved} touch(es) to their day's ${HOUR}:00 batch`);
