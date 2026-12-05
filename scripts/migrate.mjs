#!/usr/bin/env node
/**
 * Migration runner.
 *
 * Applies every file in supabase/migrations/ that isn't already recorded in the
 * schema_migrations ledger, in filename order, each inside its own transaction.
 *
 * WHY THIS IS SAFE TO RUN ON AN ALREADY-MIGRATED DATABASE:
 * every migration 0001-0017 was written defensively — `create table if not exists`,
 * `add column if not exists`, `drop constraint if exists` — and the two data backfills
 * (0011, 0017) are guarded by `is null`. So a first run against a database where some
 * or all of them were already pasted in by hand is a no-op for the applied ones and
 * applies the rest. That is what settles the long-standing "did 0010-0013 ever run?"
 * question: run this once and the ledger becomes the answer.
 *
 * The duplicate 0016 prefix needs no fixing — the version key is the FILENAME, not the
 * number, so 0016_account_calls and 0016_brand_registry are distinct entries.
 *
 *   npm run migrate -- --dry-run    list what would apply, touch nothing
 *   npm run migrate                 apply pending migrations
 *   npm run migrate -- --status     show the ledger, including checksum drift
 */
import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS_DIR = join(ROOT, "supabase", "migrations");

// .env.local reader — shared with every script under scripts/, so the comment-stripping rules
// can never drift between them again. See scripts/_env.mjs.
import { loadEnv as loadEnvShared } from "./_env.mjs";
const loadEnv = () => loadEnvShared(ROOT);

const sha256 = (s) => createHash("sha256").update(s, "utf8").digest("hex");

function migrationFiles() {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => {
      const sql = readFileSync(join(MIGRATIONS_DIR, f), "utf8");
      return { version: f.replace(/\.sql$/, ""), file: f, sql, checksum: sha256(sql) };
    });
}

const BOOTSTRAP_HINT = `
The schema_migrations ledger does not exist yet (or exec_sql is missing).

Paste this file into the Supabase SQL editor once, then re-run:

    supabase/migrations/0018_schema_migrations.sql

It is the only migration that has to be applied by hand — it creates the ledger and the
executor that this script needs. Everything after it applies automatically.
`;

async function main() {
  loadEnv();
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/+$/, "").replace(/\/rest\/v1$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY (looked in env and .env.local).");
    process.exit(1);
  }
  const db = createClient(url, key, { auth: { persistSession: false } });

  const dryRun = process.argv.includes("--dry-run");
  const statusOnly = process.argv.includes("--status");

  const { data: applied, error: ledgerErr } = await db
    .from("schema_migrations").select("version, checksum, applied_at");

  if (ledgerErr) {
    console.error(BOOTSTRAP_HINT);
    console.error(`(underlying error: ${ledgerErr.message})`);
    process.exit(2);
  }

  const appliedMap = new Map((applied ?? []).map((r) => [r.version, r]));
  const files = migrationFiles();

  // Checksum drift: a migration file edited after it was applied. Report loudly, never
  // silently re-apply — re-running an edited DDL file is how you lose data.
  const drifted = files.filter((f) => appliedMap.has(f.version) && appliedMap.get(f.version).checksum &&
                                      appliedMap.get(f.version).checksum !== f.checksum);
  for (const d of drifted) {
    console.warn(`⚠  DRIFT  ${d.version} — file changed since it was applied. Not re-applying.`);
  }

  const pending = files.filter((f) => !appliedMap.has(f.version));

  if (statusOnly) {
    for (const f of files) {
      const row = appliedMap.get(f.version);
      const mark = row ? (row.checksum && row.checksum !== f.checksum ? "drift " : "applied") : "PENDING";
      console.log(`${mark.padEnd(8)} ${f.version}${row ? `  ${row.applied_at}` : ""}`);
    }
    console.log(`\n${files.length} migrations, ${pending.length} pending, ${drifted.length} drifted.`);
    return;
  }

  if (!pending.length) {
    console.log(`Nothing to do — all ${files.length} migrations are applied.`);
    return;
  }

  console.log(`${pending.length} pending migration(s):`);
  for (const p of pending) console.log(`  - ${p.file}`);
  if (dryRun) { console.log("\n--dry-run: nothing applied."); return; }

  for (const p of pending) {
    process.stdout.write(`applying ${p.file} ... `);
    const { error } = await db.rpc("exec_sql", { sql: p.sql });
    if (error) {
      console.log("FAILED");
      console.error(`\n${p.file} failed and was rolled back:\n  ${error.message}\n`);
      console.error("Nothing after it was applied. Fix the file and re-run.");
      process.exit(3);
    }
    const { error: recErr } = await db.from("schema_migrations")
      .insert({ version: p.version, name: p.file, checksum: p.checksum });
    if (recErr) {
      console.log("APPLIED but NOT RECORDED");
      console.error(`\n⚠ ${p.file} applied successfully but the ledger insert failed: ${recErr.message}`);
      console.error("Re-running would re-apply it. Insert the row by hand before the next run.");
      process.exit(4);
    }
    console.log("ok");
  }
  console.log(`\nDone. ${pending.length} migration(s) applied.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
