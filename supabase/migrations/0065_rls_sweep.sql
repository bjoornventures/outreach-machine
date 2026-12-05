-- 0065: row-level security on every table in public that still lacks it.
-- Supabase's advisor (8 Nov 2026) flagged value_assets (0052) as publicly accessible: it was created after
-- 0035 ran its sweep and without the `enable row level security` line, so the anon key could read it (it holds
-- Mac file paths and clip metadata). Same sweep as 0035, idempotent, so a table made by hand later is caught the
-- next time `npm run migrate` runs. Nothing in the app reads with the anon key (lib/supabase.ts is service role
-- only), so no policy is needed. value_pages stays out for the reason 0035 gives: it is the public prospect page.
do $$
declare
  r record;
  n int := 0;
begin
  for r in
    select c.relname
      from pg_class c
      join pg_namespace ns on ns.oid = c.relnamespace
     where ns.nspname = 'public'
       and c.relkind in ('r', 'p')
       and not c.relrowsecurity
       and c.relname <> 'value_pages'
  loop
    execute format('alter table public.%I enable row level security', r.relname);
    execute format('revoke all on table public.%I from anon, authenticated', r.relname);
    n := n + 1;
    raise notice 'RLS enabled on %', r.relname;
  end loop;
  raise notice '0065: RLS enabled on % table(s)', n;
end $$;
