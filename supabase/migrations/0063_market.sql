-- 0063: which market a person's outreach belongs to (2 Nov 2026). Adam: "we should have a separate page with the English
-- because that basically opens up a whole new market". Not the same as `language`: a Swede with an English brand (Brandco)
-- gets English words and still belongs on the Swedish list. 'sv' | 'en'; everyone so far is Swedish.
alter table contacts add column if not exists market text not null default 'sv';
create index if not exists contacts_dream100_market on contacts (market) where dream100;
