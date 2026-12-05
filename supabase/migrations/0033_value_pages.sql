-- Value pages, moved out of the codebase and into the database.
--
-- WHY. The pages were a static Next export: every slug had to exist at BUILD time, so creating
-- one meant editing content/<slug>.ts, editing a registry, rebuilding and redeploying — about a
-- minute of terminal work per prospect, and another full cycle later just to paste in the Loom id
-- once the video was recorded. Adam's requirement is the opposite: say yes, fill a form in the
-- dashboard, send the link. So the content lives here and the site renders it at request time.
-- Creating a page is now one insert, and adding the Loom is one update — both instant.
--
-- The slug IS the secret. These pages are unlisted links sent to one person, noindex at the edge,
-- exactly as they were when they were static files at a guessable path.

create table if not exists value_pages (
  slug        text primary key
              check (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$'),
  lang        text not null default 'sv' check (lang in ('sv','en')),

  for_name    text not null,
  company     text not null,
  -- The one bespoke line. `*word*` renders as accented emphasis, same device as the static pages.
  headline    text not null,
  -- Loom video id (the part after /share/). Empty renders the page with no player rather than a
  -- broken frame — the page is created BEFORE the video is recorded, always.
  loom_id     text not null default '',

  -- Exactly three: [{title, body}, …]. Checked in the app, not here, so a bad payload fails with a
  -- readable message instead of a constraint violation.
  things      jsonb not null default '[]'::jsonb,
  -- { accent, bg?, ink?, logo? } — resolved from their own site by the dashboard.
  brand       jsonb not null default '{"accent":"#000000"}'::jsonb,

  booking_url text not null default 'https://cal.com/your-handle/introduktion',
  agency      text not null default 'Bjoorn Ventures',

  -- Who it was built for, so the page and the person cannot drift apart.
  contact_id  uuid references contacts(id) on delete set null,

  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists value_pages_contact_idx on value_pages(contact_id);

-- RLS footer. Migrations carry no RLS by default in this project and it has been enabled by hand
-- before, which is how a table ends up world-writable — see reference_supabase_rls_not_in_migrations.
alter table value_pages enable row level security;
revoke all on value_pages from anon, authenticated;

-- The ONE exception: the public site renders these, so it needs to read them with the anon key.
-- Read-only, and only this table. The service key never leaves the dashboard.
grant select on value_pages to anon;
drop policy if exists value_pages_public_read on value_pages;
create policy value_pages_public_read on value_pages for select to anon using (true);
