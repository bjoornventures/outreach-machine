// migrate-content-data.mts — copy the live content operation out of the OLD Supabase project
// (pezxfrkpjpqmiqqqyvqh, behind content-dashboard) into the hub (hnrjtxaprfdcyfgvalxr).
//
// Runs AFTER supabase/migrations/0030_content_merge.sql, which creates the destination tables.
// Nothing is deleted from the old project — content-dashboard keeps running against it unchanged,
// so if this copy is wrong the original is still there to copy again.
//
// The only shape change is the foreign key: `client_id -> clients(id)` becomes
// `account_id -> accounts(id)`. Original primary keys are carried across, which is what makes a
// re-run an UPSERT rather than a second set of rows — re-running this must be a no-op, and the
// verification for this migration is literally "run it twice and watch the counts not move".
//
//   npx tsx scripts/migrate-content-data.mts --dry-run   report mapping + counts, write nothing
//   npx tsx scripts/migrate-content-data.mts             copy
//
// Reads are paged through fetchAllPages: PostgREST silently truncates at 1000 rows, and a silent
// truncation here would look exactly like a successful migration that lost the tail of the
// competitor_posts table.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const { loadEnv, parseEnvLine } = await import("./_env.mjs");
loadEnv();
const { fetchAllPages } = await import("../lib/supabase");

const DRY = process.argv.includes("--dry-run");
// content-dashboard was archived once this merge was verified (M5 Phase C). The script still has
// to find its .env.local to re-run the copy, so it looks in the archive first and falls back to
// the old root — a re-run must stay possible, since "run it twice and watch the counts not move"
// is this migration's whole verification.
const OLD_ROOT = [
  "/Users/you/workspace/_archive/superseded/content-dashboard",
  "/Users/you/workspace/content-dashboard",
].find((d) => existsSync(join(d, ".env.local"))) ?? "/Users/you/workspace/content-dashboard";

// ── the two clients ──────────────────────────────────────────────────────────────────────────
// The hub's credentials come from this app's own .env.local via loadEnv() above. The OLD project's
// come from content-dashboard/.env.local, parsed with the SAME parser (scripts/_env.mjs) rather
// than a second inlined one — but NOT through loadEnv(), because loadEnv() refuses to overwrite an
// already-set process.env key and both files use the same two variable names. Loading the second
// file into the environment would therefore silently do nothing and this script would happily
// "migrate" the hub into itself.
function readEnvFile(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const file of [".env.local", ".env"]) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (!line.trim() || line.trim().startsWith("#")) continue;
      const kv = parseEnvLine(line);
      if (kv && out[kv[0]] === undefined) out[kv[0]] = kv[1];
    }
  }
  return out;
}

function client(url: string | undefined, key: string | undefined, label: string): SupabaseClient {
  const u = (url || "").trim().replace(/\/+$/, "").replace(/\/rest\/v1$/, "");
  if (!u || !key) {
    console.error(`Missing Supabase URL or service-role key for ${label}.`);
    process.exit(1);
  }
  return createClient(u, key, { auth: { persistSession: false } });
}

const oldEnv = readEnvFile(OLD_ROOT);
const OLD = client(oldEnv.NEXT_PUBLIC_SUPABASE_URL, oldEnv.SUPABASE_SERVICE_ROLE_KEY, "content-dashboard");
const HUB = client(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, "the hub");

const oldHost = new URL((oldEnv.NEXT_PUBLIC_SUPABASE_URL || "").trim()).host;
const hubHost = new URL((process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim()).host;
if (oldHost === hubHost) {
  console.error(`Both clients resolved to ${hubHost}. Refusing to run — this would copy the hub onto itself.`);
  process.exit(1);
}

// ── what moves ───────────────────────────────────────────────────────────────────────────────
// An explicit allow-list per table, not `select("*")` passed straight through. The old project has
// columns the hub deliberately did NOT recreate (clients.*), and hooks.text_norm is a GENERATED
// column that Postgres rejects on insert. Naming the columns means a stray column added to the old
// project later fails loudly here instead of silently poisoning an upsert.
//
// Order is FK order. scheduled_posts.trial_variant_id is filled in a second pass because
// trial_winners points back at scheduled_posts — the cycle has to be broken somewhere.
type Spec = { table: string; cols: string[]; conflict?: string };

const TABLES: Spec[] = [
  { table: "scripts", cols: ["id","account_id","title","format","content","vault_path","source_url","status","created_at","updated_at"] },
  { table: "pipeline_cards", cols: ["id","account_id","title","stage","script_id","position","notes","video_path","client_status","client_feedback","client_reviewed_at","client_uploads","created_at"] },
  { table: "post_categories", cols: ["id","account_id","name","color","position","kind","created_at"] },
  // trial_variant_id omitted here on purpose — second pass below.
  { table: "scheduled_posts", cols: ["id","account_id","script_id","pipeline_card_id","category_id","drive_file_id","mp4_url","platforms","captions","status","scheduled_at","posted_at","publishing_started_at","zernio_post_ids","permalinks","failure_reason","is_trial","created_at"] },
  { table: "trial_winners", cols: ["id","account_id","label","source_mp4_url","source_scheduled_post_id","caption","followers_gained","graduation_strategy","is_active","created_at"] },
  { table: "trial_variants", cols: ["id","winner_id","account_id","variant_mp4_url","transform_params","times_posted","last_posted_at","created_at"] },
  { table: "ideas", cols: ["id","account_id","title","hook","platform","source","created_at"] },
  { table: "hooks", cols: ["id","account_id","text","source","handle","views","platform","url","caption","needs_transcript","saved","created_at","last_seen"] },
  { table: "own_posts", cols: ["id","account_id","handle","shortcode","platform","caption","hook","views","likes","comments","url","video_url","thumbnail","posted_at","transcript","analysis","outlier_score","last_scraped_at","created_at"] },
  { table: "scrape_state", cols: ["id","account_id","handle","kind","last_scraped_at","deep_scanned_at","reel_count","followers","updated_at"] },
  { table: "competitors", cols: ["id","account_id","platform","handle","label","followers","created_at"] },
  { table: "competitor_posts", cols: ["id","account_id","competitor_handle","platform","shortcode","caption","hook","views","likes","comments","url","video_url","thumbnail","posted_at","transcript","analysis","concepts","brand_fit","brand_fit_reason","outlier_score","last_scraped_at","created_at"] },
  { table: "trending_topics", cols: ["id","account_id","topic","hook_angle","rating","created_at"] },
  { table: "research_cache", cols: ["id","account_id","platform","raw","fetched_at"] },
  // No surrogate id: account_id IS the primary key (one current synthesis per client).
  { table: "winning_patterns", cols: ["account_id","patterns","source_count","history","generated_at"], conflict: "account_id" },
];

type Row = Record<string, unknown>;

const readAll = (db: SupabaseClient, table: string) =>
  fetchAllPages<Row>((from, to) => db.from(table).select("*").range(from, to));

const countOf = async (db: SupabaseClient, table: string): Promise<number | string> => {
  const { count, error } = await db.from(table).select("id", { count: "exact", head: true });
  if (error) {
    // winning_patterns has no `id` column; fall back to counting the whole row.
    const r = await db.from(table).select("*", { count: "exact", head: true });
    return r.error ? `err(${r.error.message.slice(0, 40)})` : (r.count ?? 0);
  }
  return count ?? 0;
};

// ── 1. clients -> accounts ───────────────────────────────────────────────────────────────────
// Matched by slug first (both tables have one and it is unique in both), then by case-insensitive
// name, and only then created. Slug first because a name can legitimately differ in punctuation
// between the two projects ("Adam Bjöörn" vs "Adam Bjoorn") while the slug is the stable handle.
interface ClientRow {
  id: string; slug: string; name: string; vault_folder: string | null;
  instagram_handle: string | null; tiktok_handle: string | null; youtube_handle: string | null;
  drive_folder_id: string | null; zernio_social_set_id: string | null;
  primary_color: string | null; accent_color: string | null;
  heading_font: string | null; body_font: string | null;
  client_portal_token: string | null; trial_daily_limit: number | null;
}

interface AccountRow {
  id: string; slug: string; name: string; kind: string;
  vault_folder: string | null; instagram_handle: string | null; tiktok_handle: string | null;
  youtube_handle: string | null; drive_folder_id: string | null; zernio_social_set_id: string | null;
  portal_token: string | null; trial_daily_limit: number | null; brand: Record<string, unknown> | null;
}

async function mapClients(): Promise<Map<string, string>> {
  const clients = await readAll(OLD, "clients") as unknown as ClientRow[];
  const accounts = await readAll(HUB, "accounts") as unknown as AccountRow[];

  const bySlug = new Map(accounts.map((a) => [a.slug, a]));
  const byName = new Map(accounts.map((a) => [(a.name || "").trim().toLowerCase(), a]));

  const map = new Map<string, string>();
  console.log("\nclients → accounts");
  console.log("─".repeat(96));

  for (const c of clients) {
    const hit = bySlug.get(c.slug) ?? byName.get((c.name || "").trim().toLowerCase()) ?? null;
    const how = hit ? (bySlug.has(c.slug) ? "slug" : "name") : "CREATE";

    // The brand kit goes into accounts.brand (0028), not into four new colour columns.
    const brand: Record<string, unknown> = {};
    if (c.primary_color) brand.primary_color = c.primary_color;
    if (c.accent_color) brand.accent_color = c.accent_color;
    if (c.heading_font) brand.heading_font = c.heading_font;
    if (c.body_font) brand.body_font = c.body_font;

    if (!hit) {
      const insert = {
        kind: "client", name: c.name, slug: c.slug,
        vault_folder: c.vault_folder, instagram_handle: c.instagram_handle,
        tiktok_handle: c.tiktok_handle, youtube_handle: c.youtube_handle,
        drive_folder_id: c.drive_folder_id, zernio_social_set_id: c.zernio_social_set_id,
        portal_token: c.client_portal_token, trial_daily_limit: c.trial_daily_limit ?? 10,
        brand,
      };
      console.log(`  ${c.slug.padEnd(22)} ${how.padEnd(7)} → (new account, kind=client) "${c.name}"`);
      if (!DRY) {
        const { data, error } = await HUB.from("accounts").insert(insert).select("id").single();
        if (error) throw new Error(`accounts insert for ${c.slug}: ${error.message}`);
        map.set(c.id, (data as { id: string }).id);
      } else {
        map.set(c.id, `<new:${c.slug}>`);
      }
      continue;
    }

    console.log(`  ${c.slug.padEnd(22)} ${how.padEnd(7)} → ${hit.id}  "${hit.name}" (${hit.kind})`);
    map.set(c.id, hit.id);

    // Fill only what the hub is MISSING. The hub is the survivor: a value Adam has already curated
    // on the account (a corrected handle, a rotated portal token) must not be overwritten by the
    // older copy in the project being retired.
    const patch: Record<string, unknown> = {};
    const fill = (k: keyof AccountRow, v: unknown) => {
      if (v != null && v !== "" && (hit[k] == null || hit[k] === "")) patch[k] = v;
    };
    fill("vault_folder", c.vault_folder);
    fill("instagram_handle", c.instagram_handle);
    fill("tiktok_handle", c.tiktok_handle);
    fill("youtube_handle", c.youtube_handle);
    fill("drive_folder_id", c.drive_folder_id);
    fill("zernio_social_set_id", c.zernio_social_set_id);
    fill("portal_token", c.client_portal_token);

    // Hub keys win: a colour Adam corrected on the account is not reverted by the older copy in
    // the project being retired. Compared key-by-key rather than by JSON.stringify — jsonb comes
    // back with its own key ordering, so a stringify comparison reports a difference on every
    // re-run and this script stops being a no-op.
    const hubBrand = (hit.brand ?? {}) as Record<string, unknown>;
    const missing = Object.keys(brand).filter((k) => hubBrand[k] == null);
    if (missing.length) patch.brand = { ...brand, ...hubBrand };
    if (Object.keys(patch).length) {
      console.log(`      merge: ${Object.keys(patch).join(", ")}`);
      if (!DRY) {
        const { error } = await HUB.from("accounts").update(patch).eq("id", hit.id);
        if (error) throw new Error(`accounts update for ${c.slug}: ${error.message}`);
      }
    }
  }
  return map;
}

// ── 2. the dependent tables ──────────────────────────────────────────────────────────────────
function project(row: Row, cols: string[], accountId: string): Row {
  const out: Row = {};
  for (const c of cols) {
    if (c === "account_id") { out.account_id = accountId; continue; }
    if (c in row) out[c] = row[c];
  }
  return out;
}

async function copyTable(spec: Spec, map: Map<string, string>) {
  const rows = await readAll(OLD, spec.table);
  const payload: Row[] = [];
  let orphans = 0;
  for (const r of rows) {
    const cid = r.client_id as string | null;
    const aid = cid ? map.get(cid) : undefined;
    if (!aid) { orphans++; continue; }           // a row whose client no longer exists
    payload.push(project(r, spec.cols, aid));
  }
  if (!DRY && payload.length) {
    // Chunked: one 12k-row insert is a request PostgREST will reject on size long before it
    // rejects it on content, and the failure looks like a network error rather than a data error.
    for (let i = 0; i < payload.length; i += 500) {
      const { error } = await HUB.from(spec.table)
        .upsert(payload.slice(i, i + 500), { onConflict: spec.conflict ?? "id" });
      if (error) throw new Error(`${spec.table}: ${error.message}`);
    }
  }
  return { read: rows.length, written: payload.length, orphans };
}

async function main() {
  console.log(`${DRY ? "DRY RUN — nothing will be written" : "LIVE RUN"}`);
  console.log(`old: ${oldHost}\nhub: ${hubHost}`);

  const before: Record<string, number | string> = {};
  for (const s of TABLES) before[s.table] = await countOf(HUB, s.table);

  const map = await mapClients();

  // scheduled_posts.trial_variant_id points at trial_variants, which points at trial_winners,
  // which points BACK at scheduled_posts. Pass 1 inserts the posts without the variant link; pass
  // 2 fills it once the variants exist.
  const variantLinks = new Map<string, string>();
  for (const r of await readAll(OLD, "scheduled_posts")) {
    if (r.trial_variant_id) variantLinks.set(String(r.id), String(r.trial_variant_id));
  }

  console.log("\ntable                     read   written  skipped");
  console.log("─".repeat(96));
  const results: Record<string, { read: number; written: number; orphans: number }> = {};
  for (const s of TABLES) {
    const r = await copyTable(s, map);
    results[s.table] = r;
    console.log(`  ${s.table.padEnd(22)} ${String(r.read).padStart(6)} ${String(r.written).padStart(9)} ${String(r.orphans).padStart(8)}`);
  }

  // Pass 2: the trial-variant back-edge.
  if (variantLinks.size) {
    console.log(`\ntrial_variant_id back-fill: ${variantLinks.size} scheduled_post(s)`);
    if (!DRY) {
      for (const [postId, variantId] of variantLinks) {
        const { error } = await HUB.from("scheduled_posts")
          .update({ trial_variant_id: variantId }).eq("id", postId);
        if (error) console.warn(`  ⚠ ${postId}: ${error.message}`);
      }
    }
  }

  // ── row-count comparison, old project vs hub ───────────────────────────────────────────────
  console.log("\ntable                    old      hub(before)   hub(after)   match");
  console.log("─".repeat(96));
  let mismatch = 0;
  for (const s of TABLES) {
    const oldC = await countOf(OLD, s.table);
    const after = DRY ? before[s.table] : await countOf(HUB, s.table);
    const ok = DRY ? "-" : (Number(after) >= Number(oldC) ? "ok" : "MISMATCH");
    if (ok === "MISMATCH") mismatch++;
    console.log(`  ${s.table.padEnd(22)} ${String(oldC).padStart(6)} ${String(before[s.table]).padStart(13)} ${String(after).padStart(12)}   ${ok}`);
  }
  if (mismatch) { console.error(`\n${mismatch} table(s) short. Investigate before trusting this.`); process.exit(5); }
  console.log(DRY ? "\n--dry-run: nothing written." : "\nDone.");
}

main().catch((e) => { console.error(e); process.exit(1); });
