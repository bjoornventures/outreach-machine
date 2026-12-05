// T5 bridge (2 Dec 2026): the 3007 worker runs a build from before 21b1b77, so a carousel it makes for someone past the Loom
// never gets its follow-up number (addLoomCarousel is new code). This joins every made one every 5 minutes until the T5 orders are done
// and nothing is left to join, or 10 hours pass. Run: nohup npx tsx scripts/carousel/t5-join-2dec.mts > ~/Library/Logs/outreach/t5-join-2dec.log 2>&1 &
const { loadEnv } = await import("/Users/you/outreach-machine/scripts/_env.mjs");
loadEnv("/Users/you/outreach-machine");
const { db } = await import("/Users/you/outreach-machine/lib/db.ts");
const { addLoomCarousel } = await import("/Users/you/outreach-machine/lib/worker/carousel-jobs.ts");
const end = Date.now() + 10 * 3600_000;
for (;;) {
  const { data: made } = await db.from("contacts").select("id,full_name").eq("dream100", true).eq("value_plan->>status", "page_live")
    .not("value_plan->carousel->>ok_at", "is", null).is("value_plan->carousel_loom_fu", null).limit(50);
  for (const r of made ?? []) console.log(new Date().toISOString(), r.full_name, (await addLoomCarousel(r.id).catch((e) => String(e))) ? "joined" : "not joined");
  const { count } = await db.from("work_orders").select("id", { count: "exact", head: true }).ilike("title", "Make carousel for %").eq("blocked_reason", "followup").eq("status", "running");
  if ((!count && !(made ?? []).length) || Date.now() > end) { console.log(new Date().toISOString(), "DONE", count, "orders left"); break; }
  await new Promise((r) => setTimeout(r, 300_000));
}
process.exit(0);
