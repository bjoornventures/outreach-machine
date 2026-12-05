-- 0026_registry_cache_rls.sql
--
-- Supabase Security Advisor, 31 Aug 2026: `rls_disabled_in_public` on public.registry_cache —
-- the one table in this project without Row-Level Security. 0021 created it without the
-- `enable row level security` line every other table here has, so the anon key could read,
-- write and delete the whole Allabolag cache through PostgREST.
--
-- The fix is RLS ON with NO policies: registry_cache is only ever touched from the server via
-- supabaseAdmin (service-role key, see lib/brand-registry.ts), and the service role bypasses RLS.
-- Deny-by-default for anon/authenticated is exactly the intended access model — adding a policy
-- would widen it, not fix it.

alter table registry_cache enable row level security;

-- Belt and braces: PostgREST decides visibility from grants before RLS is even consulted.
revoke all on table registry_cache from anon, authenticated;
