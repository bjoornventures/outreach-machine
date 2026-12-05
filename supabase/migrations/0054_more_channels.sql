-- 0054: every way to reach a person, on the person (Dream 100) and on the account (CRM).
--
-- Adam, 29 Oct 2026: "Facebook is not there … I need to be able to add multiple email addresses
-- because I have one personal to him, but also his support … other links as well … if they have
-- Skool, a community, something like that, which I might be able to message them on."
--
--   facebook_url  contacts only; accounts got theirs in 0049
--   emails        the addresses beyond the main `email` column (support@, the assistant), in order
--   links         [{ label, url }]: Skool, a community, a Calendly, a second channel
--
-- Which channels the Dream 100 opener went out on lives in contacts.value_plan.sent_on (jsonb,
-- lib/value-plan.ts), no column needed.

alter table contacts
  add column if not exists facebook_url text,
  add column if not exists emails       text[] not null default '{}',
  add column if not exists links        jsonb  not null default '[]'::jsonb;

alter table accounts
  add column if not exists emails       text[] not null default '{}',
  add column if not exists links        jsonb  not null default '[]'::jsonb;
