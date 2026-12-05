-- The booking link moved and nothing followed it.
--
-- `https://cal.com/your-handle/introduktion` returned 404 as of 2026-09-07 — the cal.com event
-- type had been renamed to `20-min-intro`. Every value page carrying the old default was sending a
-- warm prospect, who had already watched the walkthrough, to a dead page: the single worst place in
-- the whole funnel to lose someone.
--
-- Existing rows are rewritten, not just the default, because a page already sent is exactly the one
-- that matters.

alter table value_pages alter column booking_url set default 'https://cal.com/your-handle/20-min-intro';

update value_pages
   set booking_url = 'https://cal.com/your-handle/20-min-intro',
       updated_at  = now()
 where booking_url like '%/introduktion%';
