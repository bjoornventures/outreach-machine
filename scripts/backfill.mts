// Run the backfill from the CLI.
//
//   npx tsx scripts/backfill.mts --dry     read everything, write nothing
//   npx tsx scripts/backfill.mts           create the contacts, all PAUSED
//   npx tsx scripts/backfill.mts --report  just print the reconciliation report
//
// Nothing here can send. Every contact the backfill creates lands hold='paused', and the only
// thing that lifts that is the button on /outreach/migration, which stays disabled until every
// blocking check is green.
const { loadEnv } = await import("./_env.mjs");
loadEnv();

const { runBackfill } = await import("../lib/backfill");
const { buildReconcileReport } = await import("../lib/reconcile");

const dry = process.argv.includes("--dry");
const reportOnly = process.argv.includes("--report");

if (!reportOnly) {
  console.log(dry ? "DRY RUN — nothing will be written\n" : "BACKFILL — creating contacts (all paused)\n");
  const stats = await runBackfill({ dryRun: dry });
  console.log(`  leads read        ${stats.leadsRead}`);
  console.log(`  prospects read    ${stats.prospectsRead}`);
  console.log(`  created           ${stats.created}`);
  console.log(`  merged            ${stats.merged}`);
  console.log(`  skipped (already) ${stats.skipped}`);
  console.log(`  suppressed addrs  ${stats.suppressed}`);
  console.log(`  touches created   ${stats.touchesCreated}`);
  if (stats.merges.length) {
    console.log(`\n  ${stats.merges.length} merge(s) — one human, two rows. Check these:`);
    for (const m of stats.merges) console.log(`    · ${m}`);
  }
  if (stats.errors.length) {
    console.log(`\n  ${stats.errors.length} error(s):`);
    for (const e of stats.errors.slice(0, 25)) console.log(`    · ${e}`);
    if (stats.errors.length > 25) console.log(`    … and ${stats.errors.length - 25} more`);
  }
}

if (!dry) {
  console.log("\n─── reconciliation ───\n");
  const r = await buildReconcileReport();
  for (const c of r.checks) {
    const mark = !c.blocking ? "info" : c.ok ? " ok " : "FAIL";
    console.log(`  [${mark}] ${c.label} — ${c.count}`);
    if (c.blocking && !c.ok) {
      console.log(`         ${c.consequence}`);
      for (const d of (c.detail ?? []).slice(0, 10)) console.log(`         · ${d}`);
    }
  }
  console.log(`\n  totals: ${JSON.stringify(r.totals)}`);
  console.log(`\n  ${r.safeToResume ? "SAFE TO RESUME" : "NOT SAFE — fix the failing checks"}\n`);
}
