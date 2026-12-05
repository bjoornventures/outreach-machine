-- Value pages, second template: the high-value page.
--
-- The standard page is four things — headline, the three fixed problems, the Loom, the booker
-- (feedback_outreach_asset_minimal). For hand-picked people Adam does real manual work up front
-- (a website mockup, an audit, a teardown, content examples) and that work has had nowhere to
-- live: it was a Loom and a paragraph, or a separate one-off site.
--
-- `blocks` is where it goes. It renders as ONE new section between the three problems and the
-- Loom, so the skeleton is unchanged and the Loom still does what it always did — break down what
-- is now visible above it.
--
-- WHY A JSONB LIST AND NOT COLUMNS. The block types are open-ended by design: Adam picks whatever
-- that person needs — a write-up, screenshots, a live mockup in an iframe, a second Loom, links to
-- content examples. A table of columns would need a migration every time he wants a new kind; a
-- discriminated union costs one case in the renderer and one in the editor. Shape is validated in
-- lib/value-page.ts, not here, so the error is readable rather than a constraint violation.
--
-- ⚠ NO GRANTS NEEDED. This is an ALTER on an existing table, so the anon `grant select` and the
-- `value_pages_public_read` policy from 0033 already cover the new columns. The public site reads
-- with the ANON key and must never gain write access — see reference_supabase_rls_not_in_migrations,
-- which applies to new TABLES; this is not one.

alter table value_pages
  -- 'standard' = the four-section page, unchanged. 'high_value' = the same page plus the blocks
  -- section. The variant is what the builder switches on; the renderer just draws blocks when
  -- there are any, so an existing row is untouched either way.
  add column if not exists variant text not null default 'standard'
    check (variant in ('standard', 'high_value')),

  -- Ordered list of ValueBlock. See lib/value-page.ts for the union.
  add column if not exists blocks jsonb not null default '[]'::jsonb,

  -- The heading above the blocks section. Empty falls back to a fixed per-language line in the
  -- renderer, so a page never ships with a blank heading if Adam skips the field.
  add column if not exists blocks_title text not null default '';
