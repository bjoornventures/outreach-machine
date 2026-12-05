// Import a batch of accepted LinkedIn connections, pasted from a screenshot.
//
//   npx tsx scripts/accept.mts --dry  < names.txt
//   npx tsx scripts/accept.mts        < names.txt
//   npx tsx scripts/accept.mts --marker      (just print the stop-here name)
import { readFileSync } from "node:fs";
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { importAccepted, getAcceptMarker } = await import("../lib/accept-import");

if (process.argv.includes("--marker")) {
  const { marker, at } = await getAcceptMarker();
  console.log(marker ? `stop at: ${marker}   (recorded ${at?.slice(0,16).replace("T"," ")})`
                     : "no marker yet — this is the first import, take the whole list");
  process.exit(0);
}

const raw = readFileSync(0, "utf8");
const dry = process.argv.includes("--dry");
const r = await importAccepted(raw, { dryRun: dry });

console.log(`${dry ? "DRY RUN" : "IMPORTED"} — ${r.parsed} name(s) parsed\n`);
console.log(`  newly accepted    ${r.accepted}`);
console.log(`  already accepted  ${r.alreadyAccepted}`);
console.log(`  not in the system ${r.unknown.length}`);
console.log(`  ambiguous         ${r.ambiguous.length}`);
if (r.accepted) {
  console.log(`\n  now due a banner message:`);
  for (const m of r.matches.filter((x) => x.contactId).slice(0, 40))
    console.log(`    ${m.matched}${m.company ? ` · ${m.company}` : ""}`);
}
if (r.ambiguous.length) {
  console.log(`\n  AMBIGUOUS — two people answer to these, resolve by hand:`);
  for (const a of r.ambiguous) console.log(`    "${a.name}" → ${a.ambiguous.join(" | ")}`);
}
if (r.unknown.length) {
  console.log(`\n  not in the system (connected to Adam, never sourced):`);
  for (const u of r.unknown.slice(0, 30)) console.log(`    ${u}`);
  if (r.unknown.length > 30) console.log(`    … and ${r.unknown.length - 30} more`);
}
if (!dry) console.log(`\n  marker set to "${r.marker}" — screenshot down to that name next time.`);
