-- Outreach Dashboard — initial schema
-- Run against a NEW, dedicated Supabase project (isolated from bjoorn-dashboard).
-- Apply via the Supabase SQL editor or `supabase db push`.

-- ─── leads ───────────────────────────────────────────────────────────────────
-- The gated pipeline lives in `status`:
--   sourced → connect_queued → connect_sent → accepted → scored →
--   message_queued → message_sent → replied → call_booked → closed (or disqualified)
create table if not exists leads (
  id                uuid primary key default gen_random_uuid(),
  full_name         text not null,
  headline          text,
  company           text,
  profile_url       text not null unique,          -- canonical /in/<username>, dedupe key
  linkedin_username text,
  degree            text,                            -- "2nd" / "1st"
  source            text not null default 'mcp_search',
  location          text,
  country           text,
  language          text check (language in ('sv','en')),
  status            text not null default 'sourced',
  sector_group      text,
  connect_sent_at   timestamptz,
  accepted_at       timestamptz,
  raw_profile       jsonb,                           -- cached HarvestAPI enrichment (enrich once)
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists leads_status_idx on leads (status);
create index if not exists leads_created_idx on leads (created_at desc);

-- ─── lead_scores (8-category opportunity-weighted rubric) ─────────────────────
create table if not exists lead_scores (
  id            uuid primary key default gen_random_uuid(),
  lead_id       uuid not null references leads(id) on delete cascade,
  total         int  not null,                       -- 0–100
  tier          text not null check (tier in ('A','B','C')),
  breakdown     jsonb not null default '{}'::jsonb,  -- per-category sub-scores
  disqualified  boolean not null default false,
  reason        text,
  scored_at     timestamptz not null default now()
);
create unique index if not exists lead_scores_lead_idx on lead_scores (lead_id);

-- ─── assets (generated value: banner / profile_copy / message) ────────────────
create table if not exists assets (
  id          uuid primary key default gen_random_uuid(),
  lead_id     uuid not null references leads(id) on delete cascade,
  type        text not null check (type in ('banner','profile_copy','message')),
  content     text not null,                         -- text, or path/URL to banner PNG
  variant     int  not null default 1,
  created_at  timestamptz not null default now()
);
create index if not exists assets_lead_idx on assets (lead_id);

-- ─── outreach_events (audit trail: throttle accounting + analytics) ───────────
create table if not exists outreach_events (
  id        uuid primary key default gen_random_uuid(),
  lead_id   uuid references leads(id) on delete cascade,
  event     text not null,                           -- connect_sent / accepted / dm_sent / replied …
  at        timestamptz not null default now(),
  meta      jsonb
);
create index if not exists outreach_events_at_idx on outreach_events (at desc);
create index if not exists outreach_events_event_idx on outreach_events (event);

-- ─── agent_runs (durable jobs — mirrors bjoorn-dashboard) ─────────────────────
create table if not exists agent_runs (
  id            uuid primary key default gen_random_uuid(),
  kind          text not null,                       -- source / connect / score / generate / send
  args          jsonb,
  status        text not null default 'running' check (status in ('running','done','error')),
  output        text,
  error         text,
  progress      jsonb,
  started_at    timestamptz not null default now(),
  completed_at  timestamptz
);
create index if not exists agent_runs_status_idx on agent_runs (status, started_at desc);

-- ─── settings (single editable row) ───────────────────────────────────────────
create table if not exists settings (
  id                 int primary key default 1,
  daily_connect_cap  int  not null default 0,   -- 0 = unlimited (send until LinkedIn's own limit)
  weekly_connect_cap int  not null default 0,   -- 0 = unlimited
  score_weights      jsonb not null default '{"social_presence":18,"profile_packaging":15,"buying_power":15,"role":14,"company_size":10,"business_model":10,"content_potential":9,"industry_expertise":9}'::jsonb,
  search_templates   jsonb not null default '{}'::jsonb,
  kill_switch        boolean not null default false,
  updated_at         timestamptz not null default now(),
  constraint settings_singleton check (id = 1)
);
insert into settings (id) values (1) on conflict (id) do nothing;

-- keep updated_at fresh on leads
create or replace function touch_updated_at() returns trigger as $$
begin new.updated_at = now(); return new; end;
$$ language plpgsql;

drop trigger if exists leads_touch on leads;
create trigger leads_touch before update on leads
  for each row execute function touch_updated_at();
