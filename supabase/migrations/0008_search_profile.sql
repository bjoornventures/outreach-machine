-- 0008 — cache the search actor's Full-mode payload so qualify never re-buys it.
--
-- The HarvestAPI profile-SEARCH actor already runs in `profileScraperMode: "Full"` ($0.004/profile)
-- and returns the COMPLETE profile — verified field-for-field identical to the standalone
-- profile-scraper actor (headline, about, followerCount, connectionsCount, photo, coverPicture,
-- location, currentPosition, experience). We were discarding all of it at insert and paying the
-- profile-scraper another $0.004 for the same bytes at qualify time. This column keeps it.
--
-- Additive and nullable: existing rows stay NULL and fall back to the live profile scrape, so the
-- pipeline behaves exactly as before for anything sourced prior to this migration.

alter table leads add column if not exists search_profile jsonb;

comment on column leads.search_profile is
  'Raw HarvestAPI profile-search Full-mode payload captured at source time. Reused by enrich to skip the duplicate profile scrape.';
