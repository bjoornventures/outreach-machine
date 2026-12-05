// Fill in the account email addresses Cal.com and the sent folder already know.
//
// The scheduled version of this runs inside /api/cron/hourly (lib/account-emails.ts): Cal.com every
// hour, Gmail once a day. This is the by-hand door — for a first pass, or to see what it WOULD do
// before trusting it.
//
//   npx tsx scripts/backfill-account-emails.mts            report only (Cal.com + Gmail)
//   npx tsx scripts/backfill-account-emails.mts --apply    write them
//   npx tsx scripts/backfill-account-emails.mts --calcom   Cal.com only, no Gmail scan

const { loadEnv } = await import("./_env.mjs");
loadEnv();

const { backfillAccountEmails } = await import("../lib/account-emails");

const APPLY = process.argv.includes("--apply");
const CALCOM_ONLY = process.argv.includes("--calcom");

const r = await backfillAccountEmails({ includeGmail: !CALCOM_ONLY, dry: !APPLY });

if (!r.missing) { console.log("Every account already has an email address."); process.exit(0); }

console.log(`${r.missing} account(s) with no email on file.\n`);
for (const w of r.warnings) console.log(`  ! ${w}`);
if (r.warnings.length) console.log("");

for (const f of r.filled) {
  console.log(`  ${APPLY ? "SAVED " : "match "} ${f.name.padEnd(26)} -> ${f.email}   (${f.source} ${f.at.slice(0, 10)})`);
}

console.log(`\n${r.filled.length}/${r.missing} matched.`);
if (!APPLY && r.filled.length) console.log("Nothing written. Re-run with --apply once the matches look right.");
if (r.filled.length < r.missing) {
  console.log("The rest have never booked through Cal.com and never appear in the sent folder — they need typing in by hand.");
}
