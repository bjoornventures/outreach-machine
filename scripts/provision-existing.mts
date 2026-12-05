// Backfill: every existing client gets the workspace a new one now gets automatically.
//
// provisionClient() only fires on the kind→client flip, and every client on the books predates it —
// they have no portal token, and their Drive folder is wherever it was put by hand (or nowhere).
// This walks them all through the same function, which is idempotent, so it adopts what already
// exists rather than duplicating it: a Drive folder with the right name under the right bucket is
// found and recorded, not recreated.
//
//   npx tsx scripts/provision-existing.mts --dry-run   list who would be provisioned, touch nothing
//   npx tsx scripts/provision-existing.mts             run it
//
// Safe to re-run. A second pass over an already-provisioned account reports "existing" on every
// step and writes nothing.

const { loadEnv } = await import("./_env.mjs");
loadEnv();

const { db } = await import("../lib/db");
const { provisionClient } = await import("../lib/provision-client");

const dryRun = process.argv.includes("--dry-run");
// Prospects need the tree too: they file under Drive's LEADS bucket, and the concept pages, banners
// and research they accumulate before they sign have to live somewhere addressable.
const all = process.argv.includes("--all");

const { data, error } = await db
  .from("accounts")
  .select("id, name, company, kind, status, portal_token, drive_folder_id, provisioned_at")
  .order("kind")
  .order("name");

if (error) {
  console.error(`Could not read accounts: ${error.message}`);
  process.exit(1);
}

type Row = {
  id: string; name: string; company: string | null; status: string; kind: string;
  portal_token: string | null; drive_folder_id: string | null; provisioned_at: string | null;
};
const rows = ((data ?? []) as Row[]).filter((r) => all || r.kind === "client");

console.log(`${rows.length} ${all ? "" : "client "}account(s).${dryRun ? "  --dry-run: nothing will be written." : ""}\n`);

let provisioned = 0;
let failed = 0;

for (const r of rows) {
  const label = `${(r.company || r.name).slice(0, 28).padEnd(28)} ${r.status.padEnd(9)}`;

  if (dryRun) {
    // Say exactly what a real run would DO, not just that it would run. "Already provisioned" and
    // "would create a Drive folder" are very different things to read before pressing go.
    const todo = [
      r.portal_token ? null : "portal token",
      r.drive_folder_id ? null : "Drive tree",
      r.provisioned_at ? null : "stamp",
    ].filter(Boolean);
    console.log(`  ${label} ${todo.length ? `would create: ${todo.join(", ")}` : "already provisioned"}`);
    continue;
  }

  const res = await provisionClient(r.id);
  const steps = Object.entries(res.steps).map(([k, v]) => `${k}=${v}`).join("  ");
  console.log(`  ${label} ${res.ok ? "ok " : "ERR"} ${steps}${res.error ? `  (${res.error})` : ""}`);
  if (res.ok) provisioned++;
  else failed++;
}

if (!dryRun) console.log(`\nDone. ${provisioned} ok, ${failed} failed.`);
