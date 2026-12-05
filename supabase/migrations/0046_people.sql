-- 0046: People as the CRM spine, and a queue from the hosted hub to the Mac worker.
--
-- `contacts` is the person; `accounts` stays the engagement (1:1 via accounts.contact_id). A
-- networking contact is a person with no account. Relationship is kept true by a trigger on
-- accounts, so "booked a call" and "became a client" never have to remember to update it.

-- ── 1. agent_runs: a hosted button queues, the worker runs ─────────────────────────────────
alter table agent_runs drop constraint if exists agent_runs_status_check;
alter table agent_runs add constraint agent_runs_status_check
  check (status in ('queued', 'running', 'done', 'error'));

-- ── 2. contacts: who they are to us, how to reach them, how good a fit ───────────────────────
alter table contacts
  add column if not exists relationship        text not null default 'lead',
  add column if not exists tags                text[] not null default '{}',
  add column if not exists youtube_url         text,
  add column if not exists tiktok_handle       text,
  add column if not exists dream100            boolean not null default false,
  add column if not exists qualification       jsonb not null default '{}'::jsonb,  -- { check_key: 'yes' | 'no' | null }
  add column if not exists qualification_score int,                                 -- denormalised for list sort
  add column if not exists met_at              date,
  add column if not exists met_where           text;
alter table contacts drop constraint if exists contacts_relationship_check;
alter table contacts add constraint contacts_relationship_check
  check (relationship in ('lead', 'prospect', 'client', 'network', 'partner', 'past'));
create index if not exists contacts_relationship_idx on contacts (relationship);
create index if not exists contacts_tags_gin         on contacts using gin (tags);
create index if not exists contacts_dream100_idx     on contacts (qualification_score desc nulls last) where dream100;

-- backfill from the engagement that already exists
update contacts c
   set relationship = case a.kind when 'client' then 'client' else 'prospect' end
  from accounts a
 where a.contact_id = c.id and c.relationship = 'lead';
update contacts
   set relationship = 'past'
 where status in ('disqualified', 'unsubscribed') and relationship = 'lead';

-- and keep it true from now on: a prospect account makes a prospect, a client account a client.
-- A client never drops back to prospect from here (that is a deliberate downgrade, done by hand).
create or replace function sync_contact_relationship() returns trigger language plpgsql as $$
declare
  target text := case new.kind when 'client' then 'client' else 'prospect' end;
begin
  if new.contact_id is not null then
    update contacts
       set relationship = target
     where id = new.contact_id
       and relationship is distinct from target
       and not (relationship = 'client' and target = 'prospect');
  end if;
  return new;
end $$;
drop trigger if exists accounts_relationship_sync on accounts;
create trigger accounts_relationship_sync
  after insert or update of kind, contact_id on accounts
  for each row execute function sync_contact_relationship();

-- ── 3. messages: pasted threads, notes and drafts join the sent/received rows ────────────────
alter table messages
  add column if not exists occurred_at timestamptz,                 -- when it was said; created_at = when we learned of it
  add column if not exists source      text not null default 'system';
alter table messages drop constraint if exists messages_source_check;
alter table messages add constraint messages_source_check
  check (source in ('system', 'paste', 'manual', 'worker'));
alter table messages drop constraint if exists messages_direction_check;
alter table messages add constraint messages_direction_check
  check (direction in ('outbound', 'inbound', 'note'));
alter table messages drop constraint if exists messages_status_check;
alter table messages add constraint messages_status_check
  check (status in ('sent', 'failed', 'bounced', 'received', 'draft'));
-- Pasting the same thread twice adds nothing. LinkedIn pastes often carry no time, hence the epoch.
create unique index if not exists messages_paste_dedupe_idx
  on messages (contact_id, channel, coalesce(occurred_at, 'epoch'::timestamptz), md5(coalesce(body, '')))
  where source = 'paste';
create index if not exists messages_contact_time_idx
  on messages (contact_id, coalesce(occurred_at, created_at) desc);

-- ── 4. a work order can belong to a person who has no account yet (the "next move" draft) ───
alter table work_orders add column if not exists contact_id uuid references contacts(id) on delete cascade;
create index if not exists work_orders_contact_idx on work_orders (contact_id);
