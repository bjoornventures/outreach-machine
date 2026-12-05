// Undo the no-copy date-shift. One-off repair for rows stamped before the fix in
// lib/outreach-send.ts.
//
// The bug: when a touch came due with no written copy, the sender pushed due_at +24h. The
// generate step's urgent branch only rescues touches that are DUE, so pushing them out of "due"
// was exactly the thing that guaranteed they stayed unwritten — every day, on the same slice of
// the batch. On 2026-08-29 that was 13 of the day's 25 first emails, carrying due_at times
// stamped by the PREVIOUS day's run.
//
// The fix holds them at their date instead. This pulls the already-shifted rows back so they
// rejoin today's batch rather than waiting out however many days of shift they accumulated.
//
// Safe to run repeatedly. The daily cap (25 first touches) is enforced in the sender, not here —
// anything over budget is skipped there and stays due for tomorrow, which is the point.
//
//   npx tsx scripts/repair-no-copy-defers.mts --dry
//   npx tsx scripts/repair-no-copy-defers.mts
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { fetchAllPages } = await import("../lib/supabase");

const dry = process.argv.includes("--dry");

type T = { id: string; due_at: string; template_key: string | null; note: string | null };
const rows = await fetchAllPages<T>((f, t) => db.from("touches")
  .select("id,due_at,template_key,note")
  .eq("channel", "email").eq("auto", true).eq("status", "pending")
  .like("note", "deferred: no written copy%")
  .gt("due_at", new Date().toISOString())
  .range(f, t));

console.log(`${dry ? "DRY RUN" : "APPLYING"} — ${rows.length} touch(es) date-shifted by the no-copy bug\n`);
for (const r of rows.slice(0, 40)) {
  console.log(`  ${new Date(r.due_at).toLocaleString("sv-SE")}  ${r.template_key}`);
}
if (rows.length > 40) console.log(`  … and ${rows.length - 40} more`);

// Back to now, one second apart, so they enter the queue in the order they were shifted rather
// than all sharing an instant. The sender's 45s gap is what actually paces the wire; this is
// only about a stable sort.
let moved = 0;
const base = Date.now() - rows.length * 1000;
for (const [i, r] of rows.entries()) {
  const due = new Date(base + i * 1000).toISOString();
  if (!dry) {
    const { error } = await db.from("touches")
      .update({ due_at: due, note: "waiting on copy — held for the generate step, still due" })
      .eq("id", r.id).eq("status", "pending");
    if (error) { console.error(`  ${r.id}: ${error.message}`); continue; }
  }
  moved++;
}
console.log(`\n${dry ? "would pull" : "pulled"} ${moved} touch(es) back into the queue`);
