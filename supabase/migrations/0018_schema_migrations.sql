-- 0018_schema_migrations.sql
--
-- Phase 0 of the outreach unification: give this project a real migration ledger.
--
-- Until now migrations were pasted into the Supabase SQL editor by hand, with no record of
-- what had actually been applied. `lib/brief.ts` compensated with MIGRATION_PROBES — a
-- hand-maintained list of "select <column> limit 1" checks, one per migration someone
-- remembered to write a probe for. 0010, 0011 and 0012 never got probes, so nothing in the
-- app could tell whether they were live.
--
-- ⚠ THIS FILE IS THE ONE THAT MUST BE PASTED BY HAND. It bootstraps the ledger and the
-- executor that `npm run migrate` needs; everything after it applies automatically.

create table if not exists schema_migrations (
  version    text primary key,          -- the filename without .sql, e.g. '0016_account_calls'
  name       text,
  checksum   text,                      -- sha256 of the file as applied; drift is reported, never auto-fixed
  applied_at timestamptz not null default now()
);

-- The executor. `npm run migrate` sends one whole migration file per call, so a plpgsql
-- function body gives each file an implicit transaction: a file either applies fully or not
-- at all. Reachable only with the service-role key, which already has unrestricted access to
-- this database via PostgREST — this adds no privilege that key did not already hold.
create or replace function public.exec_sql(sql text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  execute sql;
end;
$$;

revoke all on function public.exec_sql(text) from public;
revoke all on function public.exec_sql(text) from anon;
revoke all on function public.exec_sql(text) from authenticated;
grant execute on function public.exec_sql(text) to service_role;
