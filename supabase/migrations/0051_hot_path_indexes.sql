-- The sidebar's worker dot reads "newest agent_runs row" on every page; without an index on
-- started_at that is a full sort of the whole table (measured 21 s on 25 Oct 2026). The to-do
-- counts on /accounts and the per-account lookups are the other every-page reads.
create index if not exists agent_runs_started_at_idx on agent_runs (started_at desc);
create index if not exists todos_open_account_idx on todos (account_id) where done = false;
create index if not exists accounts_onboarding_submission_idx on accounts (onboarding_submission_id) where onboarding_submission_id is not null;
create index if not exists accounts_contact_id_idx on accounts (contact_id) where contact_id is not null;
