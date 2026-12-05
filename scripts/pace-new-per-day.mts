// Exactly N first messages to NEW people per day, all due at one batch time.
//
// The daily number Adam steers by is NEW PEOPLE — follow-ups are consequence, not effort, and
// mixing them into one count is why "4 emails sent" hid the fact that only ONE was a new person.
// So this paces `email_observation` / `email_high_value_first` only, at a fixed N per day, all
// dated to the same batch hour. Follow-ups keep the dates their cadence gives them and ride
// along on top.
//
//   npx tsx scripts/pace-new-per-day.mts --dry
//   npx tsx scripts/pace-new-per-day.mts --per-day 25 --hour 12
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { fetchAllPages } = await import("../lib/supabase");

const dry = process.argv.includes("--dry");
const at = (n: string, d: number) => { const i = process.argv.indexOf(n); return i >= 0 && process.argv[i+1] ? Number(process.argv[i+1]) : d; };
const PER_DAY = at("--per-day", 25);
const HOUR = at("--hour", 12);
const FIRST = ["email_observation", "email_high_value_first"];

type T = { id: string; contact_id: string; due_at: string | null; template_key: string | null };

// ⚠ ONLY PEOPLE WHO CAN ACTUALLY RECEIVE ONE.
//
// 1,899 first-touch touches exist, but 1,561 belong to contacts that are disqualified or have
// already replied, and 15 more have no usable address. dueTouches() filters those out at send
// time — so pacing all of them would have built a queue that looked like 75 days of outreach and
// produced almost nothing. The honest number is the sendable one.
const all = await fetchAllPages<T>((f, t) => db.from("touches")
  .select("id,contact_id,due_at,template_key,contacts!inner(email,email_status,hold,status)")
  .eq("channel", "email").eq("auto", true).eq("status", "pending")
  .in("template_key", FIRST)
  .is("contacts.hold", null)
  .not("contacts.email", "is", null)
  .in("contacts.email_status", ["unknown", "found", "valid"])
  .not("contacts.status", "in", "(replied,booked,bounced,unsubscribed,disqualified,completed)")
  .range(f, t));

// Three populations, and conflating two of them was a bug in the first version of this script:
//   dueNow      — dated, in the past. Mid-batch; the run in flight owns these.
//   scheduled   — dated, in the future. Re-paced below.
//   unscheduled — NO date at all. These are the real runway: people whose first email has never
//                 been given a day. Counting them as "already due" made it look as though 1,588
//                 emails were about to go out at once.
const now = Date.now();
const dueNow = all.filter((t) => t.due_at && new Date(t.due_at).getTime() <= now).length;
const scheduled = all.filter((t) => t.due_at && new Date(t.due_at).getTime() > now);
const unscheduled = all.filter((t) => !t.due_at);
const future = [...scheduled, ...unscheduled];

// Preserve the existing order so the best-scored people stay near the front.
scheduled.sort((a, b) => (a.due_at ?? "").localeCompare(b.due_at ?? ""));

// Start tomorrow: today's batch has already been decided and partly sent.
const first = new Date();
first.setDate(first.getDate() + 1);
first.setHours(HOUR, 0, 0, 0);

console.log(`${dry ? "DRY RUN" : "APPLYING"} — ${all.length} first-touch(es) pending`);
console.log(`  ${dueNow} already due (left alone, the current run owns them)`);
console.log(`  ${scheduled.length} dated in the future · ${unscheduled.length} never scheduled`);
console.log(`  ${future.length} to pace → ${PER_DAY}/day at ${HOUR}:00, starting ${first.toISOString().slice(0,10)}`);
console.log(`  that is ${Math.ceil(future.length / PER_DAY)} days of new outreach\n`);

let moved = 0;
for (let i = 0; i < future.length; i++) {
  const day = Math.floor(i / PER_DAY);
  const due = new Date(first.getTime() + day * 86_400_000).toISOString();
  if (future[i].due_at === due) continue;
  if (!dry) {
    const { error } = await db.from("touches").update({ due_at: due }).eq("id", future[i].id).eq("status", "pending");
    if (error) { console.error(`  ${future[i].id}: ${error.message}`); continue; }
  }
  moved++;
}
console.log(`${dry ? "would move" : "moved"} ${moved}`);

if (!dry) {
  // Verify against the database rather than the loop counter.
  const check = await fetchAllPages<T>((f, t) => db.from("touches")
    .select("id,due_at,template_key").eq("channel","email").eq("auto",true).eq("status","pending")
    .in("template_key", FIRST).range(f, t));
  const byDay = new Map<string, number>();
  for (const r of check) {
    if (!r.due_at) continue;
    const d = new Date(r.due_at);
    byDay.set(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`,
      (byDay.get(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`) ?? 0) + 1);
  }
  console.log("\nverified — new people per day:");
  for (const [d, n] of [...byDay].sort().slice(0, 10)) console.log(`  ${d}  ${n}`);
}
