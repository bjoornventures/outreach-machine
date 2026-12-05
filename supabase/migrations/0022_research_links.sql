-- Research links: everything about a prospect that isn't their LinkedIn or their homepage.
--
-- A discovery call is only as good as what you knew walking in, and for most prospects the useful
-- material is scattered: a company site AND a personal site, a podcast appearance, a press piece,
-- their YouTube channel. Before this there was exactly one `website` column, so anything else had
-- to be pasted into a Claude Code session by hand — which is why the call prep for half the
-- prospects was thinner than it should have been.
--
-- Shape: [{ url, label, text, chars, fetched_at, error }]. The fetched text is cached on the row so
-- regenerating the prep doesn't re-crawl, and so Adam can see what was actually picked up.
-- Deliberately NOT in ACCOUNT_LIST_COLUMNS — it's detail-page-only, like the other fat bundles.

alter table accounts add column if not exists research_links jsonb not null default '[]'::jsonb;
