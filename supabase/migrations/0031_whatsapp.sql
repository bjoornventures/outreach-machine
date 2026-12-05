-- WhatsApp as a first-class channel.
--
-- The change this encodes (Alessandro, 2026-09-06 group call): the yes IS the number. The old
-- mechanic asked for a thumbs up, then a personal Loom, then eight LinkedIn follow-ups chasing a
-- booked call — 38 Looms between 23 Jun and 26 Aug for a handful of calls, because a thumbs up
-- commits them to nothing and leaves the conversation inside the one inbox where every other
-- agency is already sitting. Asking for the number instead trades yes-VOLUME for yes-VALUE, which
-- is the right trade when the bottleneck is servicing, not top of funnel.
--
-- It also moves the warmest part of the funnel off the account that has six restrictions on it.

alter table contacts add column if not exists whatsapp      text;
alter table contacts add column if not exists whatsapp_at   timestamptz;

-- The open-ended weekly nurture. Deliberately NOT a fixed sequence in `touches`: Alessandro's
-- mechanic is "20 or 30 people on WhatsApp, follow up weekly, it lands you a client" — that has no
-- final step, so it is modelled the way `leads.loom_*` modelled its arc, as a cursor on the row.
alter table contacts add column if not exists wa_status  text
  check (wa_status is null or wa_status in ('active','replied','booked','stopped'));
alter table contacts add column if not exists wa_step    int not null default 0;
alter table contacts add column if not exists wa_next_at timestamptz;
alter table contacts add column if not exists wa_note    text;

-- Who is due a check-in today. This is the query /track runs, so it gets the index.
create index if not exists contacts_wa_due_idx
  on contacts (wa_next_at) where wa_status = 'active';
create index if not exists contacts_whatsapp_idx
  on contacts (whatsapp) where whatsapp is not null;

-- 'whatsapp' has to be legal in every place a channel is written, or seeding a touch throws.
--
-- The old constraints are dropped BY DISCOVERY, not by guessed name: a check constraint added
-- inline by `create table` gets whatever name Postgres chose, and a `drop constraint if exists`
-- on a wrong guess is a silent no-op that leaves the old rule in force — the new constraint would
-- sit alongside it and 'whatsapp' would still be rejected, at runtime, in production.
do $$
declare
  c record;
begin
  for c in
    select rel.relname as tbl, con.conname as name
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace ns on ns.oid = rel.relnamespace
    where ns.nspname = 'public'
      and con.contype = 'c'
      and rel.relname in ('sequence_steps','touches','brand_touches')
      and pg_get_constraintdef(con.oid) ilike '%linkedin_dm%'
  loop
    execute format('alter table public.%I drop constraint %I', c.tbl, c.name);
  end loop;
end $$;

alter table sequence_steps add constraint sequence_steps_channel_check check (channel in (
  'email','linkedin_connect','linkedin_dm','instagram_dm','instagram_engage','phone','task','whatsapp'
));

alter table touches add constraint touches_channel_check check (channel in (
  'email','linkedin_connect','linkedin_dm','instagram_dm','instagram_engage','phone','task','whatsapp'
));

alter table brand_touches add constraint brand_touches_channel_check check (channel in (
  'email','phone','linkedin_connect','linkedin_dm','instagram','whatsapp'
));
