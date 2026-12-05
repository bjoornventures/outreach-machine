-- 0040_harden.sql — two narrowings found by an adversarial pass over 0035–0039.
--
-- Neither was an open door. Both remove a way one could be opened later by accident, which is the
-- category that produced registry_cache in the first place.
--
-- ── 1. FORCE row level security on client_secrets ────────────────────────────
--
-- RLS does not apply to a table's OWNER unless FORCE is set. Nothing routine connects as the owner
-- — everything server-side uses the service role, which bypasses RLS anyway — so this changes no
-- behaviour today. It matters for the one table where "no policy exists that would let you read
-- this" should be true of every role without exception, including a future migration or a session
-- opened in the Supabase SQL editor. Deliberately NOT applied to the other 51 tables: forcing RLS
-- with no policies on a table the owner legitimately maintains would break ordinary admin work for
-- no gain.

alter table client_secrets force row level security;

-- ── 2. value_pages: anon does not need contact_id ────────────────────────────
--
-- value_pages is the ONE table the anon key may read, because it backs the public per-prospect
-- page. The key is server-side on Netlify (SUPABASE_ANON_KEY, not NEXT_PUBLIC_), so this is not
-- a live exposure — but the grant is what would matter if that key ever leaked, and the page does
-- not read contact_id at all (see value-pages/lib/registry.ts toPage()). A foreign key into the
-- CRM is the one column here that turns "a marketing page" into "a join into the contact book".
--
-- Column-level revoke, so the public page keeps working unchanged.

revoke select (contact_id) on table value_pages from anon, authenticated;
