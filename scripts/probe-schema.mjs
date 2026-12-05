// Probe which migrations are already live, so the ledger can be BASELINED rather than replayed.
//
// Replaying is not safe here, contrary to the assumption this project started from. The data
// backfills in 0011 and 0017 are guarded by `loom_next_at is null`, which reads as idempotent
// but is not: the app CLEARS loom_next_at when a sequence ends, and 0017's exclusion list covers
// only 'disqualified' and 'booked'. A prospect who REPLIED therefore matches the guard again,
// and a replay would set them back to loom_status='active' — resuming an eight-step chase on
// someone who already answered.
//
// So: probe for the marker each migration leaves behind, record the ones that are present as
// applied without executing them, and only genuinely run what is missing.
import { createClient } from "@supabase/supabase-js";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { loadEnv } = await import("./_env.mjs");
loadEnv(ROOT);

const db = createClient(
  (process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/+$/, "").replace(/\/rest\/v1$/, ""),
  process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

// version → [table, column]. The column is the thing that migration added.
const MARKERS = [
  ["0001_init",                 "leads",           "id"],
  ["0002_followups",            "leads",           "channel"],
  ["0003_tracking",             "accounts",        "id"],
  ["0004_general_todos",        "todos",           "account_id"],
  ["0005_email",                "email_domains",   "id"],
  ["0006_email_pipeline",       "email_prospects", "id"],
  ["0007_email_interview",      "email_prospects", "call_prep"],
  ["0008_search_profile",       "leads",           "search_profile"],
  ["0009_email_inbox",          "email_prospects", "reply_body"],
  ["0010_banner_language",      "leads",           "banner_language"],
  ["0011_loom_followups",       "leads",           "loom_step"],
  ["0012_prospects",            "accounts",        "language"],
  ["0013_language_lock",        "leads",           "language_locked"],
  ["0014_brand_segment",        "email_prospects", "segment"],
  ["0015_brand_touches",        "brand_touches",   "due_at"],
  ["0016_account_calls",        "accounts",        "next_call_at"],
  ["0016_brand_registry",       "email_prospects", "registry"],
  ["0017_email_loom_followups", "email_prospects", "loom_step"],
  ["0018_schema_migrations",    "schema_migrations", "version"],
  ["0019_contacts",             "contacts",        "id"],
];

const present = [], missing = [], unknown = [];
for (const [version, table, column] of MARKERS) {
  const { error } = await db.from(table).select(column).limit(1);
  if (!error) { present.push(version); console.log(`  LIVE     ${version.padEnd(28)} ${table}.${column}`); }
  else if (/does not exist|schema cache|Could not find/i.test(error.message)) {
    missing.push(version); console.log(`  MISSING  ${version.padEnd(28)} ${table}.${column}`);
  } else {
    unknown.push([version, error.message]);
    console.log(`  ?        ${version.padEnd(28)} ${error.message}`);
  }
}

console.log(`\n${present.length} live, ${missing.length} missing, ${unknown.length} indeterminate`);
if (unknown.length) { console.log("\nIndeterminate probes — resolve before baselining."); process.exit(2); }

if (process.argv.includes("--record")) {
  // Record only what is demonstrably live. Missing ones are left pending so `npm run migrate`
  // actually executes them.
  const files = present.map((v) => ({ version: v, name: `${v}.sql` }));
  const { error } = await db.from("schema_migrations").upsert(files, { onConflict: "version" });
  if (error) { console.error(error.message); process.exit(1); }
  console.log(`\nBaselined ${files.length} migration(s) as applied. Checksums left null on purpose —`);
  console.log("these were applied by hand and their on-disk text was never hashed at the time.");
  console.log(`Still to run: ${missing.join(", ") || "(none)"}`);
}
