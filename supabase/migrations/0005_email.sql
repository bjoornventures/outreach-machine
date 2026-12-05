-- Email outreach — sending infrastructure (domains + mailboxes) with warm-up tracking.
-- Additive. The email prospect/send pipeline lands in a later migration.

create table if not exists email_domains (
  id uuid primary key default gen_random_uuid(),
  domain text not null unique,
  provider text,                       -- Google Workspace | Zoho | Cloudflare | …
  status text not null default 'pending'
    check (status in ('pending','warming','active','paused')),
  warmup_started_on date,
  target_daily_per_mailbox int not null default 40,   -- safe steady-state per mailbox
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists email_mailboxes (
  id uuid primary key default gen_random_uuid(),
  domain_id uuid not null references email_domains(id) on delete cascade,
  email text not null unique,          -- e.g. you@yourbrand.example
  sender_name text,
  status text not null default 'pending'
    check (status in ('pending','warming','active','paused')),
  warmup_started_on date,
  target_daily int not null default 40,
  notes text,
  created_at timestamptz not null default now()
);
create index if not exists email_mailboxes_domain_idx on email_mailboxes (domain_id);
