-- ════════════════════════════════════════════════════════════════════════════
-- Tracking CRM — ADDITIVE migration. Adds the client/prospect money-tracking
-- layer on top of the existing outreach schema. Touches NO existing table:
--   * assets  → this layer uses a separate `deliverables` table
--   * agent_runs → this layer uses a separate `tracking_runs` table
-- accounts.outreach_lead_id links a tracked account 1:1 to its originating lead.
-- Safe to run on the live outreach project.
-- ════════════════════════════════════════════════════════════════════════════

-- ── Accounts (prospects + clients; superset of leads) ───────────────────────
create table if not exists accounts (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('prospect','client')),
  name text not null,
  company text,
  slug text not null unique,
  email text,
  linkedin_url text,
  website text,
  instagram_handle text,
  telegram_channel text,
  vault_folder text,
  bjoorn_client_slug text,
  source text not null default 'manual' check (source in ('manual','outreach')),
  outreach_lead_id uuid unique references leads(id) on delete set null,
  status text not null default 'new',
  potential_score int,
  potential_tier text,
  potential_breakdown jsonb,
  marketing_overview jsonb,
  last_touch_at timestamptz,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists accounts_kind_status_idx on accounts (kind, status);

-- ── Money ───────────────────────────────────────────────────────────────────
create table if not exists deals (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts(id) on delete cascade,
  title text not null,
  amount numeric not null,
  currency text not null default 'EUR',
  interval text not null check (interval in ('one_off','monthly')),
  status text not null default 'proposed' check (status in ('proposed','active','ended')),
  started_at date,
  ended_at date,
  notes text,
  created_at timestamptz not null default now()
);
create index if not exists deals_account_idx on deals (account_id);

create table if not exists revenue_entries (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts(id) on delete cascade,
  deal_id uuid references deals(id) on delete set null,
  amount numeric not null,
  received_on date not null,
  note text,
  created_at timestamptz not null default now()
);
create index if not exists revenue_account_idx on revenue_entries (account_id, received_on);

-- ── Pluggable data sources + time-series metrics ────────────────────────────
create table if not exists data_sources (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts(id) on delete cascade,
  type text not null,
  config jsonb not null default '{}'::jsonb,
  enabled boolean not null default true,
  sync_interval_hours int not null default 24,
  last_synced_at timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);
create index if not exists data_sources_account_idx on data_sources (account_id);

create table if not exists metrics (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references data_sources(id) on delete cascade,
  account_id uuid not null references accounts(id) on delete cascade,
  metric text not null,
  value numeric not null,
  captured_on date not null,
  meta jsonb,
  unique (source_id, metric, captured_on)
);
create index if not exists metrics_account_idx on metrics (account_id, metric, captured_on);

-- ── Meetings (Fathom → vault → here) ────────────────────────────────────────
create table if not exists meetings (
  id uuid primary key default gen_random_uuid(),
  account_id uuid references accounts(id) on delete set null,
  vault_path text not null unique,
  title text,
  meeting_date timestamptz,
  fathom_url text,
  participants jsonb,
  status text not null default 'unmatched' check (status in ('unmatched','matched','processed','ignored')),
  summary text,
  happiness int check (happiness between 1 and 10),
  processed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists meetings_status_idx on meetings (status);
create index if not exists meetings_account_idx on meetings (account_id, meeting_date desc);

-- ── To-dos ──────────────────────────────────────────────────────────────────
create table if not exists todos (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts(id) on delete cascade,
  meeting_id uuid references meetings(id) on delete set null,
  text text not null,
  due_on date,
  done boolean not null default false,
  source text not null default 'manual' check (source in ('meeting','manual')),
  created_at timestamptz not null default now()
);
create index if not exists todos_account_idx on todos (account_id, done);

-- ── Knowledge base ──────────────────────────────────────────────────────────
create table if not exists kb_entries (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts(id) on delete cascade,
  category text not null check (category in ('fact','goal','offer','audience','pain_point','testimonial','decision')),
  content text not null,
  source_meeting_id uuid references meetings(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists kb_account_idx on kb_entries (account_id, category);

-- ── Generated value assets (separate from outreach `assets`) ────────────────
create table if not exists deliverables (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts(id) on delete cascade,
  type text not null check (type in ('landing_page','script','offer_doc','analysis','other')),
  title text not null,
  content text not null,
  format text not null default 'html' check (format in ('html','markdown','text')),
  status text not null default 'draft' check (status in ('draft','sent')),
  created_at timestamptz not null default now()
);
create index if not exists deliverables_account_idx on deliverables (account_id, created_at desc);

-- ── Durable jobs (separate from outreach `agent_runs`) ──────────────────────
create table if not exists tracking_runs (
  id uuid primary key default gen_random_uuid(),
  account_id uuid references accounts(id) on delete set null,
  skill text not null,
  args jsonb not null default '{}'::jsonb,
  status text not null default 'running' check (status in ('running','done','error')),
  output text,
  error text,
  progress jsonb,
  started_at timestamptz not null default now(),
  completed_at timestamptz
);
create index if not exists tracking_runs_skill_idx on tracking_runs (skill, started_at desc);

-- updated_at trigger for accounts
create or replace function set_updated_at() returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists accounts_updated_at on accounts;
create trigger accounts_updated_at before update on accounts
  for each row execute function set_updated_at();
