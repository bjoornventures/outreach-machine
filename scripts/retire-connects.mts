// Retire the connect touches.
//
// Connect requests are worked from a list outside this dashboard and are not tracked — once sent,
// Adam is done thinking about them. The plan no longer has a connect step, so 606 pending
// `linkedin_connect` touches now model a job that does not exist, sit in the queue as work
// nobody will do, and inflate every LinkedIn number in the funnel.
//
// Skipped, not deleted: the row is the record that we once intended to reach this person that
// way, and `outcome` says why it stopped.
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { fetchAllPages } = await import("../lib/supabase");
const dry = process.argv.includes("--dry");

type T = { id: string; status: string };
const rows = await fetchAllPages<T>((f, t) => db.from("touches")
  .select("id,status").eq("channel", "linkedin_connect").in("status", ["pending", "claimed"]).range(f, t));

console.log(`${dry ? "DRY RUN" : "APPLYING"} — ${rows.length} pending connect touch(es)`);
if (!dry) {
  for (let i = 0; i < rows.length; i += 100) {
    const ids = rows.slice(i, i + 100).map((r) => r.id);
    const { error } = await db.from("touches").update({
      status: "skipped", outcome: "not_tracked", due_at: null,
      note: "connects are worked outside the dashboard and are not tracked",
      completed_at: new Date().toISOString(),
    }).in("id", ids);
    if (error) { console.error(error.message); process.exit(1); }
  }
  console.log(`retired ${rows.length}`);
}
