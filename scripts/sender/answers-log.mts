const { loadEnv } = await import("/Users/you/outreach-machine/scripts/_env.mjs");
loadEnv("/Users/you/outreach-machine");
const { db } = await import("/Users/you/outreach-machine/lib/db.ts");
const since = new Date(Date.now() - 3 * 3600_000).toISOString();
const { data } = await db.from("work_orders").select("id,title,status,created_at,blocked_reason,steps").like("title", "What to answer %").gte("created_at", since).order("created_at");
for (const o of (data ?? []) as any[]) {
  const a = o.steps?.[1]?.answer;
  console.log(`\n${o.created_at.slice(11, 16)} ${o.status} ${o.title} | ${String(o.blocked_reason).split("\n")[0]} ${String(o.blocked_reason).includes("[machine]") ? "(machine ask)" : ""}`);
  if (o.steps?.[1]?.error) console.log("   ERROR", o.steps[1].error);
  if (a) { console.log(`   lane=${a.lane} kind=${a.kind} status=${a.status} his=${a.his ?? "-"} later=${a.later_until ?? "-"}\n   situation: ${a.situation}\n   todo: ${(a.todo ?? []).join(" | ")}`); for (const r of a.replies ?? []) console.log(`   → ${r.channel} to ${r.to}: ${String(r.body).replace(/\s+/g, " ").slice(0, 400)}`); }
}
const { data: dr } = await db.from("messages").select("contact_id,channel,source,body,created_at,contacts(full_name)").eq("status", "draft").in("source", ["auto", "auto-warm", "auto-file", "approved"]).order("created_at");
console.log("\nGOING OUT BY THEMSELVES (drafts the machine sends):"); for (const m of (dr ?? []) as any[]) console.log(` ${m.created_at.slice(5, 16)} ${m.source} ${m.channel} ${m.contacts?.full_name}: ${String(m.body).replace(/\s+/g, " ").slice(0, 200)}`);
