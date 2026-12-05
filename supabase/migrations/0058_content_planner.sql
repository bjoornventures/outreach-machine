-- 0058: the content planner (30 Oct 2026). One row per piece of content, for every brand in the hub (Adam, Bjoorn
-- Ventures, Clientb, every future client). Adam: "an overview of what needs to be done … all the posts and everything
-- in one place, so I can get the YouTube video, the thumbnail, the description and tags from the same place … what
-- should be recorded, what has been recorded, the raw files, when it's edited and ready to post, the text hook and the
-- caption." Replaces the stale pipeline_cards board (last used Aug) and Clientb's local /planner (fb_ideas, Sep).
--
--   format     youtube | reel | story | carousel | post
--   stage      idea → record → edit → package → ready → posted
--   parent_id  a piece made FROM another one: the story announcing a YouTube video, its intro cut as a reel
--   role       what a child is to its parent: announce | intro | clip
--   owner      who moves the next step: adam | client (a client-owned step never shows as Adam's to-do)
--   due_date   when the NEXT step must be done ("edit by Tue 3 Nov"); post_date = when it goes live
--   raw_files  where the footage is: one path or link per line (drive folder, Mac path, Google Drive)
--   edit_file  the finished export (path or link)

create table if not exists content_items (
  id             uuid primary key default gen_random_uuid(),
  account_id     uuid not null references accounts(id) on delete cascade,
  parent_id      uuid references content_items(id) on delete set null,
  role           text check (role in ('announce', 'intro', 'clip')),
  format         text not null default 'reel' check (format in ('youtube', 'reel', 'story', 'carousel', 'post')),
  stage          text not null default 'idea' check (stage in ('idea', 'record', 'edit', 'package', 'ready', 'posted')),
  title          text not null default '',
  goal           text check (goal in ('traffic', 'trust', 'sales')),
  owner          text not null default 'adam' check (owner in ('adam', 'client')),
  due_date       date,
  post_date      date,
  text_hook      text,
  verbal_hook    text,
  caption        text,
  script         text,
  notes          text,
  yt_title       text,
  yt_description text,
  yt_tags        text,
  thumbnail_url  text,
  raw_files      text,
  edit_file      text,
  posted_url     text,
  posted_at      timestamptz,
  source         text not null default 'manual',
  legacy_ref     text unique,                    -- fb_ideas:<id> for the one-time Clientb import
  position       double precision not null default 0,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index if not exists content_items_account_stage on content_items (account_id, stage);
create index if not exists content_items_due on content_items (due_date) where stage <> 'posted';
create index if not exists content_items_post on content_items (post_date);
create index if not exists content_items_parent on content_items (parent_id) where parent_id is not null;

alter table content_items enable row level security;
revoke all on content_items from anon;

-- What every YouTube video of a brand brings with it, made the moment the video is planned.
-- { "youtube": ["announce", "intro"] } — Clientb: a story announcing it + the intro as a reel. Default: a story.
alter table accounts add column if not exists content_rules jsonb not null default '{}'::jsonb;
update accounts set content_rules = '{"youtube": ["announce", "intro"]}'::jsonb
  where id = 'dc012f53-c07b-44f6-893d-b45d5a8c2aa3' and content_rules = '{}'::jsonb;
