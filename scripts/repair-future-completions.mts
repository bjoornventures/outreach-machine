// Correct touches whose `completed_at` sits in the FUTURE.
//
// A completion records the past. The two import paths in lib/backfill.ts used to stamp
// `history.nextDue` — the legacy NEXT-ACTION date — as `completed_at`, so steps that had already
// gone out were recorded as completing one to three days from now. The code is fixed
// (completionStamp()); this repairs the rows that were already written.
//
// WHAT THIS TOUCHES: the `completed_at` column, and nothing else.
//   • `status` is left exactly as it is. These steps are recorded as done and this script takes no
//     view on whether that is right — flipping one back to pending would put a real email in front
//     of a real person, which is a decision for Adam, not for a repair script.
//   • `due_at` is left alone, so nothing is rescheduled and nothing new becomes sendable.
//   • Each row is stamped with the earliest defensible instant instead: the touch's own `due_at`
//     when that is in the past (the step was due, then sent), otherwise the contact's
//     `last_outbound_at`, otherwise now. Never a future value.
//
// Idempotent: a second run finds nothing, because every row it fixed is now in the past.
//
//   npx tsx scripts/repair-future-completions.mts            # dry run, changes nothing
//   npx tsx scripts/repair-future-completions.mts --apply    # write
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");

const APPLY = process.argv.includes("--apply");
const nowIso = new Date().toISOString();

interface Row {
  id: string;
  contact_id: string;
  template_key: string | null;
  status: string;
  due_at: string | null;
  completed_at: string;
}

const { data, error } = await db.from("touches")
  .select("id,contact_id,template_key,status,due_at,completed_at")
  .gt("completed_at", nowIso)
  .order("completed_at");
if (error) { console.error("could not read touches:", error.message); process.exit(1); }

const rows = (data ?? []) as Row[];
console.log(`\nnow: ${nowIso}`);
console.log(`touches with a completed_at in the future: ${rows.length}`);
if (!rows.length) { console.log("nothing to repair.\n"); process.exit(0); }

// The fallback: when a touch has no usable past due_at, fall back to the contact's last known
// outbound instant. Read in one query rather than per row.
const contactIds = [...new Set(rows.map((r) => r.contact_id))];
const lastOutbound = new Map<string, string | null>();
for (let i = 0; i < contactIds.length; i += 200) {
  const { data: cs } = await db.from("contacts")
    .select("id,last_outbound_at").in("id", contactIds.slice(i, i + 200));
  for (const c of (cs ?? []) as { id: string; last_outbound_at: string | null }[]) {
    lastOutbound.set(c.id, c.last_outbound_at);
  }
}

function repairedStamp(r: Row): { at: string; from: string } {
  const dueT = r.due_at ? Date.parse(r.due_at) : NaN;
  if (Number.isFinite(dueT) && dueT <= Date.now()) return { at: r.due_at!, from: "its own due_at" };
  const lo = lastOutbound.get(r.contact_id);
  const loT = lo ? Date.parse(lo) : NaN;
  if (Number.isFinite(loT) && loT <= Date.now()) return { at: lo!, from: "contact.last_outbound_at" };
  return { at: nowIso, from: "now (no earlier evidence)" };
}

const byKey: Record<string, number> = {};
const bySource: Record<string, number> = {};
for (const r of rows) {
  byKey[r.template_key ?? "(none)"] = (byKey[r.template_key ?? "(none)"] ?? 0) + 1;
  bySource[repairedStamp(r).from] = (bySource[repairedStamp(r).from] ?? 0) + 1;
}
console.log(`across ${contactIds.length} contacts`);
console.log("by template_key:", byKey);
console.log("replacement instant taken from:", bySource);
console.log("\nfirst 10:");
for (const r of rows.slice(0, 10)) {
  const rep = repairedStamp(r);
  console.log(`  ${r.template_key ?? "(none)"}  ${r.completed_at}  ->  ${rep.at}   [${rep.from}]  status stays "${r.status}"`);
}

if (!APPLY) {
  console.log(`\nDRY RUN — nothing written. Re-run with --apply to fix these ${rows.length} rows.\n`);
  process.exit(0);
}

let ok = 0;
const failures: string[] = [];
for (const r of rows) {
  const { at } = repairedStamp(r);
  const { error: e } = await db.from("touches").update({ completed_at: at }).eq("id", r.id);
  if (e) failures.push(`${r.id}: ${e.message}`); else ok += 1;
}
console.log(`\nupdated ${ok}/${rows.length} rows`);
if (failures.length) { console.log("failures:"); for (const f of failures.slice(0, 10)) console.log("  " + f); }

// Verify against the database rather than trusting the loop's own count — the lesson from the
// backfill script that reported "created 255" having created none.
const { data: left } = await db.from("touches").select("id").gt("completed_at", new Date().toISOString()).limit(10);
console.log(`remaining future completions, re-read from the database: ${left?.length ?? 0}`);
process.exit(failures.length || (left?.length ?? 0) ? 1 : 0);
