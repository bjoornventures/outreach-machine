// Retire touches that can never be worked.
//
// Two populations, both pure noise, both distorting counts and one of them looping forever:
//   1,561 first-touch emails on contacts already disqualified or replied. dueTouches filters
//         them at send time, so they never send -- but they sit in every query, and they made a
//         pacing run report 75 days of runway where the truth was 12.
//     266 email touches on contacts with NO address at all. The send lane skips these every tick,
//         forever, and each skip is a wasted read.
//
// Skipped, never deleted: the row records that we intended to reach this person that way, and
// `outcome` says why it stopped.
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { fetchAllPages } = await import("../lib/supabase");
const dry = process.argv.includes("--dry");
const CLOSED = ["replied","booked","bounced","unsubscribed","disqualified","completed"];

async function retire(label: string, rows: { id: string }[], outcome: string, note: string) {
  console.log(`  ${label}: ${rows.length}`);
  if (dry || !rows.length) return 0;
  let done = 0;
  for (let i = 0; i < rows.length; i += 100) {
    const ids = rows.slice(i, i + 100).map((r) => r.id);
    const { error } = await db.from("touches").update({
      status: "skipped", outcome, note, due_at: null, completed_at: new Date().toISOString(),
    }).in("id", ids).eq("status", "pending");
    if (error) { console.error(`    ${error.message}`); continue; }
    done += ids.length;
  }
  return done;
}

type R = { id: string };
const dead = await fetchAllPages<R>((f, t) => db.from("touches")
  .select("id, contacts!inner(status)").eq("status", "pending")
  .in("contacts.status", CLOSED).range(f, t));
const noAddr = await fetchAllPages<R>((f, t) => db.from("touches")
  .select("id, contacts!inner(email)").eq("channel", "email").eq("status", "pending")
  .is("contacts.email", null).range(f, t));

console.log(`${dry ? "DRY RUN" : "APPLYING"}`);
const a = await retire("touches on closed contacts", dead, "contact_closed", "contact is closed — this step will never be worked");
const b = await retire("email touches with no address", noAddr, "no_email", "no email address on file");

if (!dry) {
  const { count } = await db.from("touches").select("*", { count: "exact", head: true }).eq("status", "pending");
  console.log(`\nretired ${a + b} · pending touches remaining: ${count}`);
}
