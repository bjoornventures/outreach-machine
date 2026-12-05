// The nightly backup, and the once-a-day gate the hourly cron calls it through.
//
// Adam asked Alessandro whether everything lives in the database and Drive — "Yes." — and then,
// about local copies: "get it local, bro. If you have it local, get a backup of your MacBook...
// just let Claude back it up." Until now this business had no backup of anything: the vault is in
// no git repository, and the Supabase project is free-tier with no point-in-time recovery. Client
// information moving INTO that database is only an improvement if it also gets copied out of it.
//
// ── WHY A JSON EXPORT AND NOT A pg_dump ──────────────────────────────────────
//
// There is no pg_dump on this machine and no direct Postgres connection string for the hub project
// — only the REST endpoint and a service-role key. So this pages every table out through PostgREST
// into one gzipped JSON document.
//
// That is a DATA backup, not a schema backup, and the distinction is fine here: the schema lives in
// supabase/migrations/ and is applied by scripts/migrate.mjs, so recovery is "run the migrations,
// then load these rows". A dump that captured the schema and lost the rows would be the useless
// half.
//
// client_secrets exports as CIPHERTEXT. The master key is in the macOS Keychain and never in the
// database, so this file — which leaves the machine and lands in Drive — carries no readable
// credential. That property is the entire reason 0035 encrypts rather than merely restricting reads.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { db } from "@/lib/db";
import { baliStartOfDayIso } from "@/lib/briefing";
import { getDrive, driveConfigured } from "@/lib/onboarding/google-drive";

const FOLDER = "application/vnd.google-apps.folder";
const PAGE = 1000;

/**
 * exec_sql returns null for a select, so raising the answer as an exception message is the only
 * way to read a value back through it. Ugly and load-bearing; same trick the RLS audit uses.
 */
async function ask(sql: string): Promise<string> {
  const { error } = await db.rpc("exec_sql", {
    sql: `do $$ declare v text; begin ${sql} raise exception 'ANSWER:%', v; end $$;`,
  });
  return (error?.message ?? "").replace(/^[\s\S]*ANSWER:/, "").trim();
}

export type BackupResult = {
  tables: number; rows: number; bytes: number; name: string;
  driveFileId?: string; pruned?: number; localPath?: string;
};

export async function runBackup(opts: { keepDays?: number; localOnly?: boolean } = {}): Promise<BackupResult> {
  const keepDays = opts.keepDays ?? 30;

  const list = await ask(
    `select string_agg(c.relname, ',' order by c.relname) into v
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r';`
  );
  const tables = list.split(",").filter(Boolean);
  // An empty table list means the introspection failed, not that the database is empty. Writing a
  // "backup" then would replace a real one from yesterday with nothing.
  if (!tables.length) throw new Error("could not enumerate tables — refusing to write an empty backup");

  const dump: Record<string, unknown[]> = {};
  let rows = 0;
  for (const t of tables) {
    const all: unknown[] = [];
    for (let from = 0; ; from += PAGE) {
      // PostgREST silently truncates at its page size and still returns 200. Paging here is not an
      // optimisation, it is the difference between a backup and a partial one that looks complete.
      const { data, error } = await db.from(t).select("*").range(from, from + PAGE - 1);
      if (error) break;
      all.push(...(data ?? []));
      if (!data || data.length < PAGE) break;
    }
    dump[t] = all;
    rows += all.length;
  }

  const stamp = new Date().toISOString().slice(0, 10);
  const name = `bjoorn-db-${stamp}.json.gz`;
  const payload = gzipSync(Buffer.from(JSON.stringify({
    taken_at: new Date().toISOString(),
    project: (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/^https?:\/\//, "").split(".")[0],
    note: "Data only. Schema lives in supabase/migrations/ — restore = migrate, then load these rows.",
    tables: dump,
  }), "utf8"));

  const out = path.join(os.tmpdir(), name);
  fs.writeFileSync(out, payload);
  const base: BackupResult = { tables: tables.length, rows, bytes: payload.length, name };

  if (opts.localOnly) return { ...base, localPath: out };
  if (!driveConfigured()) return { ...base, localPath: out };

  const drive = getDrive();
  const ops = (await drive.files.list({
    q: `name = '04 - OPS & TEAM' and mimeType = '${FOLDER}' and 'root' in parents and trashed = false`,
    fields: "files(id)",
  })).data.files?.[0]?.id;
  if (!ops) throw new Error("04 - OPS & TEAM not found — run scripts/drive-restructure.mts first");
  const backups = (await drive.files.list({
    q: `name = 'Backups' and '${ops}' in parents and trashed = false`, fields: "files(id)",
  })).data.files?.[0]?.id;
  if (!backups) throw new Error("04 - OPS & TEAM/Backups not found");

  // A same-day re-run replaces rather than accumulates: the gate below allows one per day, but a
  // manual run in between should not leave two files both claiming to be today's backup.
  for (const f of (await drive.files.list({
    q: `name = ${JSON.stringify(name)} and '${backups}' in parents and trashed = false`, fields: "files(id)",
  })).data.files ?? []) {
    await drive.files.delete({ fileId: f.id! });
  }

  const up = await drive.files.create({
    requestBody: { name, parents: [backups] },
    media: { mimeType: "application/gzip", body: fs.createReadStream(out) },
    fields: "id",
  });

  const cutoff = Date.now() - keepDays * 864e5;
  let pruned = 0;
  for (const f of (await drive.files.list({
    q: `'${backups}' in parents and trashed = false`, fields: "files(id, name, createdTime)", pageSize: 500,
  })).data.files ?? []) {
    if (!/^bjoorn-db-\d{4}-\d{2}-\d{2}\.json\.gz$/.test(f.name ?? "")) continue;
    if (new Date(f.createdTime ?? 0).getTime() >= cutoff) continue;
    await drive.files.delete({ fileId: f.id! });
    pruned++;
  }

  fs.unlinkSync(out);
  return { ...base, driveFileId: up.data.id ?? undefined, pruned };
}

/**
 * The hourly cron's entry point. Gated on the Bali local DAY, not on an interval, so it lands once
 * per day however many ticks fire — and it records itself in `agent_runs` the same way the briefing
 * does, so "did it run" is answerable from the same place.
 */
export async function maybeBackup(now: Date = new Date()): Promise<Record<string, unknown>> {
  const { data, error } = await db
    .from("agent_runs").select("id").eq("kind", "backup")
    .gte("started_at", baliStartOfDayIso(now)).limit(1);
  // A read failure means "unknown", and unknown must not be read as "not yet" — that would re-run
  // a full export on every tick for the rest of the day.
  if (error) return { skipped: `could not check today's runs (${error.message})` };
  if (data?.length) return { skipped: "already backed up today" };

  const { data: run } = await db
    .from("agent_runs").insert({ kind: "backup", status: "running", args: {} }).select("id").single();
  const runId = (run as { id: string } | null)?.id;

  try {
    const r = await runBackup();
    if (runId) {
      await db.from("agent_runs")
        .update({ status: "done", completed_at: new Date().toISOString(), output: JSON.stringify(r) })
        .eq("id", runId);
    }
    return { ran: true, ...r };
  } catch (e) {
    const message = String(e instanceof Error ? e.message : e);
    if (runId) {
      await db.from("agent_runs")
        .update({ status: "error", completed_at: new Date().toISOString(), error: message }).eq("id", runId);
    }
    return { ran: false, error: message };
  }
}
