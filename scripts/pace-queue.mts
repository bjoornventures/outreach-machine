// Re-pace the manual queue from the terminal.
//
// The pacing logic itself lives in lib/pace.ts, NOT here. It used to live in this file only,
// which meant the pace could only be changed from a terminal while the dashboard sat there
// showing "606 connects to send" with no way to say how fast they should go out. The Throughput
// control on /outreach posts to /api/outreach/pace, which calls the same two functions this
// script does — so the button and the script can never drift apart.
//
//   npx tsx scripts/pace-queue.mts --dry
//   npx tsx scripts/pace-queue.mts --per-day 25
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { planPace, applyPace, DEFAULT_PER_DAY, DEFAULT_AUTO_PER_DAY } = await import("../lib/pace");

const argv = process.argv;
const dry = argv.includes("--dry");
const at = (n: string, d: number) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] ? Number(argv[i + 1]) : d; };

const plan = await planPace({
  perDay: at("--per-day", DEFAULT_PER_DAY),
  autoPerDay: at("--auto-per-day", DEFAULT_AUTO_PER_DAY),
});

console.log(`${dry ? "DRY RUN" : "APPLYING"} — ${plan.manual} manual, ${plan.auto} auto\n`);
console.log(`  today's ${Math.min(plan.perDay, plan.manual)} by hand:`);
for (const [k, v] of Object.entries(plan.mix).sort((a, b) => b[1] - a[1])) {
  console.log(`      ${k.padEnd(18)} ${v}`);
}
console.log(`\n  backlog: ${plan.manualDays} days by hand, ${plan.autoDays} days of email`);

if (!dry) {
  const r = await applyPace(plan, (done, total, label) => {
    if (done % 250 === 0) process.stdout.write(`  ..${done}/${total} ${label}\n`);
  });
  console.log(`  cleared ${r.cleared} stale date(s)`);
  console.log(`  dated ${r.dated} touch(es)`);
}
