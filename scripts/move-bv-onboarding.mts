// move-bv-onboarding.mts — copy the onboarding half of the old BV Dashboard project (pezxfrkpjpqmiqqqyvqh) into the hub
// (7 Nov 2026, Adam: "Move the data … it's better to have everything in one place"). Runs after migration 0064, which made the tables.
// Same ids, same storage paths, so every account and every file reference keeps working. Nothing is deleted on the old side.
// Re-running is a no-op: rows upsert by id, a file already in the hub with the same size is skipped.
//
//   npx tsx scripts/move-bv-onboarding.mts --dry-run   counts only, writes nothing
//   npx tsx scripts/move-bv-onboarding.mts             copy, then check every count and file

// DONE, DO NOT RUN (7 Nov 2026). The move finished and the old project was deleted the same day.
// lib/db's bjoornDb is now the hub client itself, so running this would copy the hub onto itself.
console.log("Nothing to do: the onboarding data was moved into the hub and the old BV Dashboard project was deleted on 7 Nov 2026.");
process.exit(0);

const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db, bjoornDb } = await import("../lib/db");
const DRY = process.argv.includes("--dry-run");
const BUCKET = "onboarding-uploads";

async function all(table: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await bjoornDb.from(table).select("*").range(from, from + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

async function copy(table: string, map: (r: Record<string, unknown>) => Record<string, unknown> = (r) => r) {
  const rows = (await all(table)).map(map);
  if (!DRY && rows.length) {
    for (let i = 0; i < rows.length; i += 200) {
      const { error } = await db.from(table).upsert(rows.slice(i, i + 200), { onConflict: "id" });
      if (error) throw new Error(`${table} upsert: ${error.message}`);
    }
  }
  const ids = rows.map((r) => r.id as string);
  let there = 0;
  for (let i = 0; i < ids.length; i += 200) { const { data } = await db.from(table).select("id").in("id", ids.slice(i, i + 200)); there += data?.length ?? 0; }
  console.log(`${table.padEnd(18)} old ${String(rows.length).padStart(4)}  in the hub ${String(there).padStart(4)}${there === rows.length ? "  ✓" : "  ✗ MISSING"}`);
  return there === rows.length;
}

let ok = true;
// parents first: material_uploads and brand_assets point at submissions
ok = (await copy("submissions")) && ok;
ok = (await copy("material_uploads")) && ok;
ok = (await copy("brand_assets")) && ok;
ok = (await copy("clients")) && ok;
// the run log: their skill goes into the hub's kind
ok = (await copy("agent_runs", (r) => ({
  id: r.id, kind: r.skill ?? "bv", client_id: r.client_id ?? null, args: r.args ?? {}, status: r.status ?? "done", output: r.output ?? null,
  error: r.error ?? null, progress: r.progress ?? {}, started_at: r.started_at ?? null, completed_at: r.completed_at ?? null,
}))) && ok;

// the files, path for path
async function walk(client: typeof db, prefix = "", depth = 0): Promise<{ path: string; size: number }[]> {
  const { data, error } = await client.storage.from(BUCKET).list(prefix, { limit: 1000 });
  if (error) { if (/not found/i.test(error.message)) return []; throw new Error(`${BUCKET} list ${prefix}: ${error.message}`); }
  const out: { path: string; size: number }[] = [];
  for (const o of data ?? []) {
    const p = prefix ? `${prefix}/${o.name}` : o.name;
    if (!o.id) { if (depth < 8) out.push(...(await walk(client, p, depth + 1))); }
    else out.push({ path: p, size: Number((o.metadata as { size?: number } | null)?.size ?? 0) });
  }
  return out;
}
const { data: buckets } = await db.storage.listBuckets();
if (!buckets?.some((b) => b.name === BUCKET) && !DRY) {
  const { error } = await db.storage.createBucket(BUCKET, { public: false });
  if (error) throw new Error(`create bucket: ${error.message}`);
}
const src = await walk(bjoornDb);
const have = new Map((await walk(db)).map((f) => [f.path, f.size]));
let copied = 0, skipped = 0;
for (const f of src) {
  if (have.get(f.path) === f.size) { skipped++; continue; }
  if (DRY) { copied++; continue; }
  const { data, error } = await bjoornDb.storage.from(BUCKET).download(f.path);
  if (error || !data) throw new Error(`download ${f.path}: ${error?.message}`);
  const up = await db.storage.from(BUCKET).upload(f.path, data, { upsert: true, contentType: data.type || undefined });
  if (up.error) throw new Error(`upload ${f.path}: ${up.error.message}`);
  copied++;
}
const after = DRY ? have : new Map((await walk(db)).map((f) => [f.path, f.size]));
const missing = src.filter((f) => after.get(f.path) !== f.size);
const mb = (n: number) => (n / 1e6).toFixed(1);
console.log(`${BUCKET.padEnd(18)} old ${src.length} files (${mb(src.reduce((s, f) => s + f.size, 0))} MB)  ${DRY ? "would copy" : "copied"} ${copied}, already there ${skipped}${DRY ? "" : missing.length ? `  ✗ ${missing.length} MISSING` : "  ✓ every file, same size"}`);
if (!DRY && (missing.length || !ok)) process.exit(1);
console.log(DRY ? "\n--dry-run: nothing written." : "\nAll moved.");
