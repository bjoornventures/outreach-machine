-- When the brand assets for a person were generated, stamped on the account by the Mac worker.
-- The CRM table and the path strip read it without touching the bjoorn-dashboard project.
alter table accounts add column if not exists onboarding_assets_at timestamptz;
