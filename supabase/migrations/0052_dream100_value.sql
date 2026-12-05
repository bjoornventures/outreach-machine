-- 0052: the Dream 100 value machine.
--
-- Adam's morning (26 Oct 2026): wake up, open the Dream 100, and know exactly which five people
-- to create value for — the clip cut from their own YouTube, the Loom to record, the page to send.
-- Nothing to decide, nothing to find. The evening before, Claude prepared it.
--
--   contacts.pointers   the three-pointer scan (face / buyer / money) — the ONLY qualifying that
--                       happens before value is built. Alessandro's 15-check list stays in
--                       `qualification` for the deal; this is the ten-second grid scan.
--   contacts.value_plan what we are building for them, where it is, and what happens next.
--   value_assets        every piece of value made for a person: a clip, a reel rewrite, a site
--                       mockup, the Loom. One row each, with where it lives and Adam's verdict.

alter table contacts
  add column if not exists pointers   jsonb not null default '{}'::jsonb,  -- { face, buyer, money: 'yes'|'no'|null, note }
  add column if not exists value_plan jsonb not null default '{}'::jsonb;  -- see lib/value-plan.ts

create index if not exists contacts_dream100_value_idx
  on contacts ((value_plan->>'status')) where dream100;

create table if not exists value_assets (
  id          uuid primary key default gen_random_uuid(),
  contact_id  uuid not null references contacts(id) on delete cascade,
  kind        text not null check (kind in ('clip','reel','site','loom','page','other')),
  title       text not null default '',
  source_url  text,                       -- the YouTube video / reel the value was cut from
  local_path  text,                       -- where the file sits on the Mac (worker only)
  public_url  text,                       -- where a prospect can watch it (Supabase Storage)
  meta        jsonb not null default '{}'::jsonb,  -- { hook, start, end, duration, transcript, why }
  status      text not null default 'ready' check (status in ('ready','approved','rejected','sent')),
  feedback    text,                       -- Adam's one line in the morning
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists value_assets_contact_idx on value_assets (contact_id, created_at desc);

-- The public value page gets its clip through `blocks` (kind 'video'); no new column needed there.
