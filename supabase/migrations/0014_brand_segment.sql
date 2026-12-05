-- 0014 — Brand segment (the 2026-08-17 pivot).
--
-- The service-business funnel (finance/professional services, person-centric) keeps running
-- untouched. Brands are a SECOND segment in the same table: `email_prospects` already keys on
-- email and already carries company / company_domain / website / linkedin_url / industry / raw,
-- which is exactly a brand record. Everything below is additive and nullable, so nothing in the
-- live pipeline changes behaviour until `segment = 'brand'` is set.

alter table email_prospects
  add column if not exists segment text not null default 'service',
  add column if not exists instagram_handle text,
  add column if not exists phone text,
  add column if not exists signals jsonb;

-- 'service' = the original ICP (owner of a trust-sold service business).
-- 'brand'   = Nordic DTC / B2B-with-a-product; the buyer is a marketing decision-maker.
alter table email_prospects
  drop constraint if exists email_prospects_segment_chk;
alter table email_prospects
  add constraint email_prospects_segment_chk check (segment in ('service', 'brand'));

create index if not exists email_prospects_segment_idx on email_prospects (segment);

-- Brand sourcing resolves the same company from several actors (Meta Ads → domain, Maps → domain,
-- site → domain). Email stays the unique key, but we filter on domain constantly to avoid working
-- three contacts at one brand as three unrelated leads.
create index if not exists email_prospects_domain_idx on email_prospects (company_domain)
  where company_domain is not null;

comment on column email_prospects.segment is 'service = original trust-sold-services ICP; brand = Nordic DTC / B2B-with-product';
comment on column email_prospects.instagram_handle is 'without @; scraped from the brand site footer, drives the signals scrape';
comment on column email_prospects.phone is 'from Google Maps — the day-5 phone touch in the brand sequence';
comment on column email_prospects.signals is 'BrandSignals: followers, avg_views, engagement_pct, video_share_pct, posts_sampled, ad_count';
