-- 0050: client_photos — the photo library of a client, one row per photo.
--
-- Photos arrive in a drop folder (AirDrop, or the client's Drive "00 Upload/Photos of you"), the
-- brand-kit engine ingests and AI-tags them (scripts/brand-kit/engine/library.py), the originals are
-- uploaded to the client's Drive under "01 Brand/Photo Library", and this table mirrors every entry
-- with its tags so templates (carousels, stories, dumps) can pick photos by chapter without anyone
-- choosing by hand. Source of truth for tags = the brand folder's library/library.json; this is the
-- queryable copy. Written by outreach-dashboard/scripts/photo-library.mts.
create table if not exists client_photos (
  id            uuid primary key default gen_random_uuid(),
  account_id    uuid not null references accounts(id) on delete cascade,
  photo_id      text not null,                 -- library id (first 10 hex of the file sha1)
  source_name   text,                          -- the file name the client sent
  local_path    text,                          -- master on the Mac (projects/brand-kits/<slug>/library/originals/<id>.jpg)
  drive_file_id text,
  drive_url     text,
  width         int,
  height        int,
  orientation   text,                          -- portrait | landscape | square
  taken_at      timestamptz,
  chapter       text,                          -- the story chapter the tagger chose
  quality       int,                           -- 1-10
  use_for       text[] not null default '{}',  -- cover | photo-slide | story | dump | thumbnail | note
  tags          jsonb not null default '{}',   -- the full tag object (subject, setting, place, people, face, mood, …)
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create unique index if not exists client_photos_account_photo_idx on client_photos (account_id, photo_id);
create index if not exists client_photos_chapter_idx on client_photos (account_id, chapter);

-- RLS footer (see 0026/0027): server-only table, reached through supabaseAdmin. Enabled with no
-- policies = deny-by-default for anon/authenticated.
alter table client_photos enable row level security;
revoke all on table client_photos from anon, authenticated;
