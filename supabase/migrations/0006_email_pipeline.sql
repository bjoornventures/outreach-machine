-- Email outreach — the PROSPECT + SEND pipeline (parallel to the LinkedIn `leads` funnel).
-- Deliberately separate tables so the LinkedIn funnel/Track board/scoring stay untouched.
-- Additive only. Depends on 0005_email.sql (email_domains, email_mailboxes).

-- ── mailbox sending config (SMTP/IMAP) ──────────────────────────────────────
-- The app PASSWORD is never stored here — it lives in an env var whose NAME is `secret_env`
-- (default derived from the address), so no credential ever lands in the database.
alter table email_mailboxes add column if not exists smtp_host text default 'smtppro.zoho.com';
alter table email_mailboxes add column if not exists smtp_port int  default 465;
alter table email_mailboxes add column if not exists imap_host text default 'imappro.zoho.com';
alter table email_mailboxes add column if not exists imap_port int  default 993;
alter table email_mailboxes add column if not exists secret_env text;   -- env var holding the app password
alter table email_mailboxes add column if not exists reply_to  text;    -- optional Reply-To (e.g. real inbox)
alter table email_mailboxes add column if not exists last_synced_at timestamptz; -- last IMAP reply/bounce sync

-- ── prospects (the email equivalent of `leads`) ─────────────────────────────
create table if not exists email_prospects (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,          -- the address we send to (dedup key → can't be emailed twice)
  full_name text,
  first_name text,
  last_name text,
  title text,                          -- job title / role
  company text,
  company_domain text,
  website text,
  linkedin_url text,
  location text,
  country text,
  language text check (language in ('sv','en')) default 'en',
  industry text,
  source text not null default 'manual', -- apollo_import | apollo_apify | apify_email | manual
  raw jsonb,                             -- original row (Apollo export / Apify item) for reference

  -- pipeline stage. sourced → generated (value written) → queued → contacted → replied/bounced/…
  status text not null default 'sourced'
    check (status in (
      'sourced','generated','queued','contacted','replied','booked',
      'bounced','unsubscribed','disqualified','completed'
    )),

  -- scoring (optional; reuse A/B/C tiers)
  score int,
  tier text check (tier in ('A','B','C')),
  score_reason text,

  -- generated value piece + composed copy (subject/body per step), from claude -p
  generated jsonb,                       -- { value_snippet, language, steps:[{subject,body}], model }

  -- ── sending / sequencing ──
  assigned_mailbox_id uuid references email_mailboxes(id) on delete set null, -- ONE inbox owns the whole thread
  sequence_status text not null default 'active'
    check (sequence_status in ('active','complete','replied','paused','snoozed')),
  step int not null default 0,           -- emails sent: 0 none, 1 initial, 2 fu1, 3 fu2
  last_sent_at timestamptz,
  next_due_at timestamptz,               -- when the next step is due (null = nothing scheduled)
  thread_message_id text,                -- Message-ID of the initial email → follow-ups thread onto it
  thread_subject text,                   -- subject of the initial email (follow-ups reuse "Re: …")

  -- outcomes
  replied_at timestamptz,
  bounced_at timestamptz,
  unsub_at timestamptz,
  booked_at timestamptz,
  last_reply_snippet text,               -- first line of their reply, for the Responded view

  is_important boolean not null default false,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists email_prospects_status_idx  on email_prospects (status);
create index if not exists email_prospects_due_idx      on email_prospects (next_due_at);
create index if not exists email_prospects_mailbox_idx  on email_prospects (assigned_mailbox_id);

-- keep updated_at fresh
create or replace function touch_email_prospect() returns trigger as $$
begin new.updated_at = now(); return new; end;
$$ language plpgsql;
drop trigger if exists trg_touch_email_prospect on email_prospects;
create trigger trg_touch_email_prospect before update on email_prospects
  for each row execute function touch_email_prospect();

-- ── message log (every outbound send + inbound reply/bounce) ────────────────
create table if not exists email_messages (
  id uuid primary key default gen_random_uuid(),
  prospect_id uuid not null references email_prospects(id) on delete cascade,
  mailbox_id uuid references email_mailboxes(id) on delete set null,
  direction text not null check (direction in ('outbound','inbound')),
  step int,                              -- outbound: 1 initial / 2 fu1 / 3 fu2
  subject text,
  body text,
  message_id text,                       -- SMTP Message-ID (outbound) or the reply's id (inbound)
  in_reply_to text,
  status text not null default 'sent'
    check (status in ('sent','failed','bounced','received')),
  error text,
  created_at timestamptz not null default now()
);
create index if not exists email_messages_prospect_idx on email_messages (prospect_id);
create index if not exists email_messages_mailbox_day_idx on email_messages (mailbox_id, created_at);

-- ── suppression list (never email these again — hard bounces, unsubs, manual) ─
create table if not exists email_suppression (
  email text primary key,
  reason text not null,                  -- bounced | unsubscribed | complaint | manual
  created_at timestamptz not null default now()
);
