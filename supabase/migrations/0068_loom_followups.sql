-- 0068 (14 Nov 2026): one follow-up a person after the Loom, already written, for the Loom follow-ups page (/looms/follow-up).
-- Adam: "a very simple system where I can see everything, go through them one by one, already have a drafted message, click one button to
-- open the platform … and just send the follow-up." Its own table so nothing else (Your moves, the talk drafter) picks up or deletes these drafts.
create table if not exists loom_followups (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null references contacts(id) on delete cascade,
  stands text,                     -- one line: where it stands with them
  they_said text,                  -- their last words, short
  body text not null,              -- the drafted follow-up
  subject text,                    -- email only: a Re: subject opens their thread
  channels text[] not null default '{}',   -- where to send it: the platforms the Loom went out on / they answered on, first = best
  status text not null default 'todo' check (status in ('todo', 'sent', 'skipped')),
  sent_on text[] not null default '{}',
  sent_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists loom_followups_contact on loom_followups(contact_id);
alter table loom_followups enable row level security;
revoke all on table loom_followups from anon, authenticated;
