-- 0047: brand_kits — the brand-kit process, one row per account.
--
-- A client's brand is built in stages (inspo → brief → tokens → photos → build → review → handoff).
-- The row holds what Adam collected (inputs), what Claude proposed (tokens = brand.json), what the
-- worker built (outputs: paths, links), and every rule the client set during review (rules). The
-- heavy work (claude -p, python engine, fal) runs on the Mac worker through work_orders titled
-- "Brand kit propose for …" / "Brand kit build for …"; the hosted hub only queues them.
create table if not exists brand_kits (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null unique references accounts(id) on delete cascade,
  status      text not null default 'collecting'
                check (status in ('collecting','proposing','proposed','building','built','reviewing','done','failed')),
  inputs      jsonb not null default '{}',   -- { inspo_paths[], inspo_links[], brief, must_keep, avoid, formats[], photos_path, handle, signature }
  tokens      jsonb,                         -- brand.json as proposed / edited
  outputs     jsonb,                         -- { brand_dir, profile_dir, kit_html, kit_pdf, vault_kit_html, renders[], links{} }
  rules       jsonb not null default '[]',   -- [{ at, text }] — what the client said during review
  notes       text,
  last_error  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists brand_kits_status_idx on brand_kits (status, updated_at desc);

-- RLS footer (see 0026/0027): server-only table, reached through supabaseAdmin. Enabled with no
-- policies = deny-by-default for anon/authenticated.
alter table brand_kits enable row level security;
revoke all on table brand_kits from anon, authenticated;
