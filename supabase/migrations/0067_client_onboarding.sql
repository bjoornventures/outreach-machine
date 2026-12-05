-- 0067: the path from "yes" to the first weekly call (14 Nov 2026).
--
-- One row per account. `terms` is the terms sheet Adam approves (price, split, commission, scope…,
-- each with the quote from the call behind it). Nothing reaches the client until every review part
-- in `approvals` carries the hash of what it approved; a change after approval makes the hashes
-- differ, which is how an approval is withdrawn without anyone having to remember to withdraw it.
-- `agreement_html` is frozen at signing: what was signed is what is stored, never a re-render.
create table if not exists client_onboarding (
  account_id      uuid primary key references accounts(id) on delete cascade,
  terms           jsonb not null default '{}'::jsonb,
  approvals       jsonb not null default '{}'::jsonb,
  message         text,
  sent_at         timestamptz,
  details         jsonb,
  details_at      timestamptz,
  agreement_html  text,
  agreement_hash  text,
  signed_at       timestamptz,
  signature       jsonb,
  invoices        jsonb not null default '[]'::jsonb,
  stripe_customer_id text,
  uploads_done_at timestamptz,
  call_booked_at  timestamptz,
  call_booking    jsonb,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- Service role only, like every other table (0065). No policy: nothing reads with the anon key.
alter table client_onboarding enable row level security;
