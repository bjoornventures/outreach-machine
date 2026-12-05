-- 0016 — Registry facts for the brand segment (Allabolag).
--
-- The filter that was missing from every previous outreach run: CAN THEY AFFORD ME. Guessing it
-- from job title and follower count is what produced a pipeline full of people who were never
-- going to pay. Swedish AB financials are public, so it doesn't have to be a guess.
--
-- `registry` holds the Allabolag record we qualified on: revenue (kSEK), employees, org number,
-- the registered board contact, and the county. Stored as jsonb rather than columns because it is
-- source data we read as a block, and only Swedish companies have it.

alter table email_prospects
  add column if not exists registry jsonb,
  add column if not exists org_number text;

create index if not exists email_prospects_orgnr_idx on email_prospects (org_number)
  where org_number is not null;

comment on column email_prospects.registry is 'Allabolag record: {revenue_ksek, employees, profit_ksek, orgnr, county, municipality, industry, contact_name, contact_role, accounts_date, home_page}';
comment on column email_prospects.org_number is 'Swedish organisationsnummer — the only truly stable dedupe key for a Swedish company';
