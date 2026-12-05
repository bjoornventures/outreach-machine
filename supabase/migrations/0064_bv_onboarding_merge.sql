-- 0064 — the last of the old BV Dashboard project (pezxfrkpjpqmiqqqyvqh) moves into the hub (7 Nov 2026, Adam: "there's no point in
-- having a completely separate project for that when we can have everything … it's better to have everything in one place").
-- The content tables came over in 0030; what was still read from there is the onboarding: the questionnaire answers (submissions),
-- what clients uploaded (material_uploads + the onboarding-uploads bucket, created by scripts/move-bv-onboarding.mts), the brand
-- assets written from them, the old clients lookup the seeder reads, and the run log. Same columns and ids as there, so every
-- account that points at a submission keeps pointing at it. Written defensively like the rest: re-running it changes nothing.

create table if not exists submissions (
  id               uuid primary key default gen_random_uuid(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  client_name      text not null,
  client_email     text,
  business_name    text,
  answers          jsonb not null default '{}'::jsonb,
  status           text not null default 'submitted',
  drive_folder_url text,
  drive_folder_id  text,
  language         text not null default 'sv'
);

create table if not exists material_uploads (
  id            uuid primary key default gen_random_uuid(),
  submission_id uuid not null references submissions(id) on delete cascade,
  label         text,
  file_url      text not null,     -- storage path "onboarding-uploads/<…>" (private bucket)
  file_name     text,
  file_type     text,
  file_size     bigint,
  created_at    timestamptz not null default now()
);
create index if not exists material_uploads_submission_idx on material_uploads (submission_id);

create table if not exists brand_assets (
  id             uuid primary key default gen_random_uuid(),
  submission_id  uuid not null references submissions(id) on delete cascade,
  asset_type     text not null,
  content_md     text not null,
  generated_at   timestamptz not null default now(),
  drive_file_url text
);
create index if not exists brand_assets_submission_idx on brand_assets (submission_id);

-- the old content dashboard's clients; lib/seed.ts still reads it for slugs
create table if not exists clients (
  id                   uuid primary key default gen_random_uuid(),
  slug                 text not null,
  name                 text not null,
  vault_folder         text not null default '',
  instagram_handle     text,
  tiktok_handle        text,
  youtube_handle       text,
  drive_folder_id      text,
  zernio_social_set_id text,
  created_at           timestamptz not null default now(),
  trial_daily_limit    int not null default 10,
  client_portal_token  text,
  primary_color        text,
  accent_color         text,
  heading_font         text,
  body_font            text
);

-- the run log: the hub's agent_runs gains the client a run was for (the onboarding writes its skill into kind)
alter table agent_runs add column if not exists client_id uuid;

-- only the hub's service role reads these
alter table submissions      enable row level security;
alter table material_uploads enable row level security;
alter table brand_assets     enable row level security;
alter table clients          enable row level security;
