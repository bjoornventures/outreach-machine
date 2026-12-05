// npx tsx scripts/mirror-vault.mts            dry run
// npx tsx scripts/mirror-vault.mts --apply    write it
const { loadEnv } = await import("./_env.mjs");
loadEnv();

const { mirrorVault } = await import("../lib/mirror-vault");

const apply = process.argv.includes("--apply");
const r = await mirrorVault({ apply });

console.log(apply ? "Applied.\n" : "DRY RUN — nothing written. Re-run with --apply.\n");
console.log(
  `${r.pulled} pulled up from Obsidian, ${r.written} system file(s) written down, ` +
  `${r.seeded} seeded, ${r.unchanged} already in step, ${r.skipped} skipped.`
);
if (r.notes.length) { console.log(""); r.notes.forEach((n) => console.log(`  ${n}`)); }
