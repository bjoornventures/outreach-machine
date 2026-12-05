-- 0053: client_media — the client's media brain: every video, graphic and audio file of the brand in one place,
-- searchable by place, shoot, date, format and tags (photos stay in client_photos; the Media tab merges both).
--
-- First user: Adam's B-roll library. Clips are cut from his own footage (the best moments of his YouTube projects,
-- matched against the finished exports, plus phone clips) by scripts/broll/, filed on the drive under
-- FOOTAGE/LIBRARY/B-ROLL/<Horizontal|Vertical>/<Place>/<Category>/, AI-tagged, uploaded to the client's Drive under
-- "02 Raw/B-roll/…" (same tree) with a poster frame, and mirrored here. Brand-kit graphics, finished clips and audio
-- use the same table with another `source`. Source of truth for B-roll = library.json on the drive.
-- Written by scripts/media-library.mts.
create table if not exists client_media (
  id              uuid primary key default gen_random_uuid(),
  account_id      uuid not null references accounts(id) on delete cascade,
  media_id        text not null,                 -- library id, e.g. YT6-MVI_2473-0290 (project, source clip, in-point ×10)
  kind            text not null,                 -- video | graphic | audio
  source          text not null,                 -- broll | brand | clip | other
  file_name       text not null,
  library_path    text,                          -- where the file lives on the Mac / drive
  orientation     text,                          -- landscape | portrait | square
  place           text,                          -- folder name: Old Life (Sweden) | Bali | Dubai | Singapore | …
  category        text,                          -- folder name inside the place: working | Working Bali | travel | …
  shoot           text,                          -- the shoot / project it came from, e.g. "YT6 - Dubai"
  taken_at        timestamptz,
  duration        real,
  width           int,
  height          int,
  size_bytes      bigint,
  description     text,
  tags            text[] not null default '{}',
  quality         int,                           -- 1-10 from the tagger
  used_in         text,                          -- the edit the moment was used in (null = never used)
  source_path     text,                          -- the raw clip it was cut from + in/out, so it can be re-cut longer
  source_in       real,
  source_out      real,
  meta            jsonb not null default '{}',   -- the full tag object (subject, shot, motion, lighting, notes, …)
  drive_file_id   text,
  drive_url       text,
  poster_drive_id text,                          -- jpg poster frame on Drive (fast thumbnails, no video processing wait)
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create unique index if not exists client_media_account_media_idx on client_media (account_id, media_id);
create index if not exists client_media_browse_idx on client_media (account_id, kind, orientation, place, category);
create index if not exists client_media_tags_idx on client_media using gin (tags);

-- RLS footer (see 0026/0027): server-only table, reached through supabaseAdmin.
alter table client_media enable row level security;
revoke all on table client_media from anon, authenticated;
