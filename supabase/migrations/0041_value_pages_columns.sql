-- 0041_value_pages_columns.sql — make the value_pages grant an explicit column list.
--
-- 0040 tried `revoke select (contact_id) … from anon` and it did nothing, which the verification
-- caught. In Postgres a TABLE-level `grant select` covers every column present and future; you
-- cannot subtract one column from it. The revoke succeeded and changed nothing — the quiet kind of
-- failure, and the reason that check asserts the column is refused rather than assuming.
--
-- The fix is to drop the table-level grant and grant the columns the public page actually reads
-- (value-pages/lib/registry.ts, toPage()). Two consequences worth knowing:
--   • contact_id — the foreign key into the CRM — is no longer reachable with the anon key.
--   • a column ADDED to this table in future is private by default. If a new field belongs on the
--     public page, it must be granted here deliberately. That is the right way round.

revoke select on table value_pages from anon, authenticated;

grant select (
  slug, lang, for_name, company, headline, loom_id, things, brand,
  booking_url, agency, variant, blocks, blocks_title
) on table value_pages to anon;
