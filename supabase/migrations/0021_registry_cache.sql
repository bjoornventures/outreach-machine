-- 0021_registry_cache.sql
--
-- Allabolag lookups are the one qualification step that stayed paid. The direct-fetch replacement
-- the plan called for is not possible: allabolag.se answers a plain fetch with 403, so the PPE
-- actor stays. What we can stop paying for is asking the SAME QUESTION TWICE.
--
-- There is no cache today. Qualifying a company Adam has already looked at costs full price again,
-- and companies repeat constantly — several decision-makers at one employer, a brand that appears
-- in two keyword searches, a re-score of the existing pool.
--
-- Keyed by the normalised NAME, because the org number is the answer, not the question. Negative
-- results are cached too (verdict 'no_match'/'unverified'): a company with no Swedish record is
-- exactly the one that would otherwise be re-queried on every pass.

create table if not exists registry_cache (
  name_key    text primary key,            -- normName(name).join(" ") — see lib/brand-registry.ts
  org_number  text,
  record      jsonb,                       -- RegistryRecord, or null when nothing matched
  verdict     text not null,               -- qualified | rejected | no_match | unverified
  reason      text,
  looked_up_at timestamptz not null default now()
);

create index if not exists registry_cache_org_idx on registry_cache (org_number) where org_number is not null;
