-- 0039_revoke_anon_grants.sql — the half of 0035 that 0035 skipped.
--
-- 0035 looped over `pg_class where relrowsecurity = false` and, for each table it found, enabled RLS
-- AND revoked anon/authenticated. That fixed the tables whose RLS was off. It did nothing to the ~28
-- tables whose RLS had been switched on BY HAND in the Supabase dashboard months ago — the loop
-- never saw them, so they kept the grants they were created with. scripts/verify-security.mts
-- caught it the first time it ran.
--
-- Why it matters even though RLS is on: PostgREST checks GRANTS before RLS is consulted. RLS with no
-- policies means a select returns zero rows, so this was not an open door — but it is the difference
-- between "denied" and "denied twice", and 0026 exists precisely because the single-layer assumption
-- failed once already. The comment there calls the revoke "belt and braces"; this migration is the
-- braces actually being fastened on the tables that predate it.
--
-- Unlike 0035 this does NOT filter on relrowsecurity — a table can have RLS on and grants intact,
-- which is exactly the state being repaired.

do $$
declare r record; n int := 0;
begin
  for r in
    select c.relname
      from pg_class c
      join pg_namespace ns on ns.oid = c.relnamespace
     where ns.nspname = 'public'
       and c.relkind  = 'r'
       -- value_pages is the one deliberate exception: it backs the public per-prospect page and
       -- its `grant select ... to anon` (0033) is load-bearing. Revoking it 404s the live site.
       and c.relname <> 'value_pages'
       and exists (
         select 1 from information_schema.role_table_grants g
          where g.table_schema = 'public' and g.table_name = c.relname
            and g.grantee in ('anon', 'authenticated'))
  loop
    execute format('revoke all on table public.%I from anon, authenticated', r.relname);
    n := n + 1;
  end loop;
  raise notice '0039: revoked anon/authenticated on % table(s)', n;
end $$;
