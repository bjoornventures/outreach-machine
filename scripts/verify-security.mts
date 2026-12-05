// The standing security check. Run it after any migration, any new table, any new public surface.
//
// It exists because the migration ledger has never been the truth about this project's access
// model: none of migrations 0001–0025 contains an `enable row level security` line, and those
// tables had RLS on only because someone switched it on by hand in the dashboard. registry_cache is
// what that costs — it shipped in 0021 without RLS and anon could read and delete org numbers,
// revenue and board contact emails through PostgREST until 0026 closed it five migrations later.
//
// Everything here earned its place by FAILING at least once:
//   • the grants check          → 0035 enabled RLS but left ~28 tables' anon grants intact (0039)
//   • the value_pages check     → a column revoke that silently did nothing (0041), then a
//                                 narrowing that 404'd every live prospect page (0042)
//   • the credential scan       → surfaced only Swedish URL slugs, which exposed the same
//                                 false-positive shape in the secret-scan hook
//   • the portal check          → 14 prospects were holding bearer tokens they could never use
//
//   npx tsx scripts/verify-security.mts            the database + filesystem checks
//   npx tsx scripts/verify-security.mts --drive    also audit Google Drive sharing (slower)

import fs from "node:fs";
import { execFileSync } from "node:child_process";

const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");

/** exec_sql returns null for a select; raising the answer is the only way to read a value back. */
async function ask(sql: string): Promise<string> {
  const { error } = await db.rpc("exec_sql", {
    sql: `do $$ declare v text; begin ${sql} raise exception 'ANSWER:%', v; end $$;`,
  });
  return (error?.message ?? "").replace(/^[\s\S]*ANSWER:/, "").trim();
}

let bad = 0, warn = 0;
const ok = (label: string, pass: boolean, detail: string) => {
  console.log(`${pass ? "  ok   " : "  FAIL "} ${label.padEnd(36)} ${detail}`);
  if (!pass) bad++;
};
const note = (label: string, clean: boolean, detail: string) => {
  console.log(`${clean ? "  ok   " : "  warn "} ${label.padEnd(36)} ${detail}`);
  if (!clean) warn++;
};
const head = (s: string) => console.log(`\n── ${s} ──`);

// ── row level security ───────────────────────────────────────────────────────
head("row level security");
const total = await ask(`select count(*)::text into v from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r';`);
const noRls = await ask(`select coalesce(string_agg(c.relname,', '),'') into v from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and c.relrowsecurity=false;`);
ok("RLS on every public table", noRls === "", noRls === "" ? `all ${total} tables` : `MISSING on: ${noRls}`);

const grants = await ask(`select coalesce(string_agg(distinct table_name,', '),'(none)') into v from information_schema.role_table_grants where table_schema='public' and grantee in ('anon','authenticated') and table_name <> 'value_pages';`);
ok("no anon grants outside value_pages", grants === "(none)", grants);
ok("client_secrets FORCEs RLS", (await ask(`select relforcerowsecurity::text into v from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname='client_secrets';`)) === "true", "owner cannot bypass");

// ── surfaces RLS does not cover ──────────────────────────────────────────────
head("surfaces RLS does not cover");
// A view runs as its OWNER unless security_invoker is set, so a view over a protected table is a
// way around RLS that the RLS check above cannot see.
ok("no views in public", (await ask(`select coalesce(string_agg(table_name,', '),'(none)') into v from information_schema.views where table_schema='public';`)) === "(none)", "views bypass RLS unless security_invoker");
ok("no materialized views", (await ask(`select coalesce(string_agg(matviewname,', '),'(none)') into v from pg_matviews where schemaname='public';`)) === "(none)", "matviews ignore RLS entirely");
const sdAnon = await ask(`select coalesce(string_agg(distinct r.routine_name,', '),'(none)') into v from information_schema.role_routine_grants r join pg_proc p on p.proname=r.routine_name join pg_namespace n on n.oid=p.pronamespace where r.routine_schema='public' and n.nspname='public' and p.prosecdef and r.grantee in ('anon','authenticated','PUBLIC');`);
ok("no SECURITY DEFINER fn for anon", sdAnon === "(none)", sdAnon);
const execG = await ask(`select coalesce(string_agg(grantee,', '),'(none)') into v from information_schema.role_routine_grants where routine_schema='public' and routine_name='exec_sql';`);
ok("exec_sql is service_role only", !/anon|authenticated|PUBLIC/.test(execG), execG);

// ── the one public surface ───────────────────────────────────────────────────
head("the one table anon may read");
ok("value_pages policy intact", (await ask(`select coalesce(string_agg(policyname,', '),'(none)') into v from pg_policies where tablename='value_pages';`)).includes("value_pages_public_read"), "the public site depends on this");
const vpCols = await ask(`select coalesce(string_agg(distinct column_name,', ' order by column_name),'(table-level grant)') into v from information_schema.column_privileges where table_schema='public' and table_name='value_pages' and grantee='anon';`);
note("value_pages grant is column-scoped", vpCols !== "(table-level grant)" && !vpCols.includes("contact_id"),
  vpCols === "(table-level grant)" ? "table-level — contact_id reachable. Deploy value-pages, then re-narrow (see 0042)" : vpCols);

// ── storage ──────────────────────────────────────────────────────────────────
head("storage");
const pub = await ask(`select coalesce(string_agg(name,', '),'(none)') into v from storage.buckets where public;`);
const pubN = await ask(`select coalesce(count(*)::text,'0') into v from storage.objects o join storage.buckets b on b.id=o.bucket_id where b.public;`);
note("public buckets", pub === "(none)" || pubN === "0", pub === "(none)" ? "none" : `${pub} — ${pubN} object(s)`);
ok("storage.objects has RLS", (await ask(`select coalesce((select relrowsecurity::text from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='storage' and c.relname='objects'),'false') into v;`)) === "true", "anon cannot write");

// ── secrets ──────────────────────────────────────────────────────────────────
head("secrets");
ok("pgcrypto installed", (await ask(`select coalesce(string_agg(extname,', '),'(none)') into v from pg_extension where extname='pgcrypto';`)) === "pgcrypto", "client_secrets needs it");
ok("no plaintext in client_secrets", (await ask(`select count(*)::text into v from client_secrets where position('sk-' in encode(value_encrypted,'escape')) > 0;`) || "0") === "0", "values are ciphertext");
const mk = process.env.SECRETS_MASTER_KEY;
ok("SECRETS_MASTER_KEY present", Boolean(mk && mk.length >= 16), mk ? `${mk.length} chars, from the Keychain` : "MISSING");

// A key pasted into a note, a to-do, or logged by an error path would sit in plain text in a table
// nobody thinks of as sensitive — and lands in the nightly Drive backup. \m is a word boundary in
// Postgres regex; without it every Swedish slug containing "sk-" matches.
const RX = "(\\\\msk-[A-Za-z0-9]{4,8}-[A-Za-z0-9]{20,}|\\\\msk-[A-Za-z0-9]{24,}|AIza[0-9A-Za-z_-]{35}|\\\\meyJ[A-Za-z0-9_-]{20,}[.]eyJ[A-Za-z0-9_-]{20,}|\\\\mxox[baprs]-[0-9A-Za-z-]{10}|\\\\mAKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY)";
const scanned = ["accounts","contacts","leads","documents","todos","agent_runs","meetings","kb_entries","messages","settings","deliverables","email_prospects","client_assets","work_orders","research_cache"];
const dirty: string[] = [];
for (const t of scanned) {
  const n = await ask(`select count(*)::text into v from ${t} where row_to_json(${t})::text ~ '${RX}';`);
  if (n !== "0" && n !== "") dirty.push(`${t}(${n})`);
}
ok("no credentials in ordinary data", dirty.length === 0, dirty.length ? dirty.join(", ") : `${scanned.length} tables scanned`);

// ── bearer credentials ───────────────────────────────────────────────────────
head("bearer credentials");
const tokAll = await ask(`select count(*)::text into v from accounts where portal_token is not null;`);
const tokNonClient = await ask(`select coalesce(string_agg(coalesce(company,name),', '),'(none)') into v from accounts where portal_token is not null and kind<>'client';`);
ok("portal tokens only on clients", tokNonClient === "(none)", tokNonClient === "(none)" ? `${tokAll} live token(s), all clients` : `held by non-clients: ${tokNonClient}`);
ok("portal tokens are long enough", Number(await ask(`select coalesce(min(length(portal_token))::text,'99') into v from accounts where portal_token is not null;`)) >= 32, "24 bytes base64url");

// ── the filesystem ───────────────────────────────────────────────────────────
head("this machine");
const found = execFileSync("bash", ["-c",
  `find /Users/you/workspace \\( -name ".env" -o -name ".env.*" -o -name "*.pem" -o -name "id_rsa*" -o -name "*.p12" -o -name "credentials.json" -o -name "service-account*.json" \\) -not -path "*/node_modules/*" -not -name "*.example" -not -name "*.sample" -type f 2>/dev/null | head -20`],
  { encoding: "utf8" }).trim();
ok("no secret files on disk", found === "", found === "" ? "full-depth sweep, including _archive and .netlify" : found.split("\n").join(" · "));
ok("secret-scan hook registered", (() => {
  try {
    const s = JSON.parse(fs.readFileSync("/Users/you/.claude/settings.json", "utf8")) as { hooks?: { PreToolUse?: { hooks?: { command?: string }[] }[] } };
    return (s.hooks?.PreToolUse ?? []).some((g) => (g.hooks ?? []).some((h) => (h.command ?? "").includes("secret-scan.mjs")));
  } catch { return false; }
})(), "blocks writing a key to disk");

// ── Google Drive ─────────────────────────────────────────────────────────────
if (process.argv.includes("--drive")) {
  head("google drive sharing");
  const { getDrive, driveConfigured } = await import("../lib/onboarding/google-drive");
  if (!driveConfigured()) { note("drive", false, "not configured — skipped"); }
  else {
    const drive = getDrive();
    const roots = (await drive.files.list({ q: `'root' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`, fields: "files(id,name)", pageSize: 50 })).data.files ?? [];
    const shared: string[] = [];
    for (const f of roots) {
      const ps = (await drive.permissions.list({ fileId: f.id!, fields: "permissions(type,role,emailAddress)" })).data.permissions ?? [];
      for (const perm of ps) {
        if (perm.type === "anyone" || perm.type === "domain") shared.push(`${f.name} → ${perm.type}:${perm.role}`);
        else if (perm.type === "user" && perm.emailAddress !== "you@yourbrand.example") shared.push(`${f.name} → ${perm.emailAddress}`);
      }
    }
    ok("nothing shared beyond the owner", shared.length === 0, shared.length ? shared.join(" · ") : `${roots.length} top-level folders, owner only`);
  }
}

console.log(bad ? `\n${bad} check(s) FAILED${warn ? `, ${warn} warning(s)` : ""}.` : `\nAll checks passed${warn ? `, ${warn} warning(s).` : "."}`);
process.exit(bad ? 1 : 0);
