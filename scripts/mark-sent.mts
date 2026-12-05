// Mark today's hand-worked connects as sent.
//
//   npx tsx scripts/mark-sent.mts <comma-separated touch ids>
//   npx tsx scripts/mark-sent.mts --last   (whatever todays-connects.mts last printed)
//
// Goes through the SAME completeTouch path the dashboard button uses, so the cadence advances
// identically whether the work was done from a page or from here. Leaves `note` null, which is
// what separates "worked by hand" from "imported" in the Today counter.
import { readFileSync, existsSync, writeFileSync } from "node:fs";
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { completeTouch, scheduleNextStep, listTouches } = await import("../lib/touches");
const { db } = await import("../lib/db");

const CACHE = ".last-connects.json";
let arg = process.argv[2] ?? "";
if (arg === "--last") arg = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")).ids.join(",") : "";
const ids = arg.split(",").map(s => s.trim()).filter(Boolean);
if (!ids.length) { console.error("give me the touch ids (or --last)"); process.exit(1); }

let done = 0;
for (const id of ids) {
  const { data: t } = await db.from("touches").select("*").eq("id", id).maybeSingle();
  if (!t) { console.log(`  ? ${id} — no such touch`); continue; }
  if (t.status === "done") { console.log(`  · already done`); continue; }
  // A connect goes out with outcome 'pending': sent, waiting on them. It becomes 'accepted'
  // only when Connections.csv says so — that is what unblocks the banner message behind it.
  await completeTouch(id, { status: "done", outcome: "pending" });
  await db.from("contacts").update({ last_outbound_at: new Date().toISOString() }).eq("id", t.contact_id);
  await scheduleNextStep(t.contact_id, t.seq, t.sequence_key);
  done++;
}
console.log(`\nmarked ${done} connect(s) sent.`);
void listTouches; void writeFileSync;
