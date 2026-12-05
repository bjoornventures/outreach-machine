-- Onboarding questionnaire link, minted per account.
--
-- Alessandro's flow (6 Sep 2026 call): "once they're in here, this link gets automatically
-- generated". The token lives on the account in the hub project; the submission itself lands in
-- the bjoorn-dashboard project's `submissions` table (the generate pipeline reads it there), so
-- the hub records the submission id and time back on the account instead of a cross-project FK.
alter table accounts add column if not exists onboarding_token text;
create unique index if not exists accounts_onboarding_token_idx
  on accounts (onboarding_token) where onboarding_token is not null;
alter table accounts add column if not exists onboarding_link_created_at timestamptz;
alter table accounts add column if not exists onboarding_submission_id uuid;
alter table accounts add column if not exists onboarding_submitted_at timestamptz;
