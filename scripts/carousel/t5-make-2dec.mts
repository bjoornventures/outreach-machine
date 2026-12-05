// T5 by hand with today's code (2 Dec 2026): the worker build lacks the yt-dlp PATH fix, so the carousels after the Loom are made here, under the
// worker's own PATH, then joined to their follow-up (addLoomCarousel). Usage: npx tsx scripts/carousel/t5-make-2dec.mts "<name>" ...
const { loadEnv } = await import("/Users/you/outreach-machine/scripts/_env.mjs");
loadEnv("/Users/you/outreach-machine");
const { db } = await import("/Users/you/outreach-machine/lib/db.ts");
const { updateValuePlan } = await import("/Users/you/outreach-machine/lib/people.ts");
const { makeCarousel, addLoomCarousel } = await import("/Users/you/outreach-machine/lib/worker/carousel-jobs.ts");
for (const name of process.argv.slice(2)) {
  const { data } = await db.from("contacts").select("id,full_name,value_plan").eq("dream100", true).eq("full_name", name).limit(1);
  const p = data?.[0]; if (!p) { console.log("not found", name); continue; }
  await updateValuePlan(p.id, { carousel_why: null } as any);
  const r = await makeCarousel(p.id, (l) => console.log(`[${name}] ${l}`), { followup: true }).catch((e) => ({ made: false, why: String(e) }));
  console.log(name, "→", JSON.stringify(r), r.made ? (await addLoomCarousel(p.id) ? "joined" : "not joined") : "");
}
process.exit(0);
