-- 0029_roadmap.sql — the client-facing roadmap (Alessandro's "Fahrplan").
--
-- WHY: from the 6 Sept mentor call — "I want to have clients know what's going on at all times.
-- And they always used to ask me questions about, oh, when are we launching? When is this
-- happening? And I got tired of it. So I had to build something here." A client who cannot see
-- the plan asks for it, and every one of those asks is an interruption that produces nothing.
--
-- This is the ONLY table in the schema that is written for someone other than Adam to read, which
-- is why `visible` exists as an explicit per-row flag rather than being inferred from status: the
-- internal plan and the plan the client sees are not the same document, and conflating them is
-- how an unannounced slip or an internal note ends up in front of a customer.

create table if not exists roadmap_items (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references accounts(id) on delete cascade,
  title       text not null,
  detail      text,
  -- Free text, not an enum: every engagement phases differently and a CHECK constraint here would
  -- mean a migration every time a new kind of work is sold.
  phase       text,
  status      text not null default 'planned'
                check (status in ('planned', 'in_progress', 'done', 'blocked')),
  target_date date,
  -- Ordering within the roadmap. Sparse (10, 20, 30…) so a row can be inserted between two others
  -- without renumbering the rest.
  position    int  not null default 0,
  -- Hidden by default is the wrong default here — an item nobody made visible is an item the
  -- client cannot see, which recreates the problem this table exists to solve. Hide deliberately.
  visible     boolean not null default true,
  -- When set, closing that to-do ticks this item. This is the "it gets marked as done without me
  -- having to tell the client" behaviour from the call.
  todo_id     uuid references todos(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists roadmap_items_account_idx
  on roadmap_items (account_id, position, target_date);

-- Tick the roadmap when the linked to-do is completed. In the database rather than in app code
-- because a to-do can be closed from at least four places (TodosTab, QuickTodo, the Today screen,
-- the execute loop) and the one that forgets to also update the roadmap is the one that makes a
-- client read a stale plan.
create or replace function roadmap_follow_todo() returns trigger as $$
begin
  if new.state = 'done' and (old.state is distinct from 'done') then
    update roadmap_items
       set status = 'done', updated_at = now()
     where todo_id = new.id and status <> 'done';
  elsif old.state = 'done' and new.state <> 'done' then
    -- Re-opening the work re-opens the promise. Leaving it green would be a lie the client acts on.
    update roadmap_items
       set status = 'in_progress', updated_at = now()
     where todo_id = new.id and status = 'done';
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists roadmap_follow_todo_trg on todos;
create trigger roadmap_follow_todo_trg after update on todos
  for each row execute function roadmap_follow_todo();

-- RLS: the portal reads this through the SERVER (supabaseAdmin, service role, which bypasses RLS)
-- after resolving the token — the browser never talks to Supabase directly, so anon needs no
-- access at all. Deny-by-default is the intended model. See 0026 for why this footer is mandatory
-- on every new table: RLS was enabled BY HAND on the older tables and is not in the migrations.
alter table roadmap_items enable row level security;
revoke all on table roadmap_items from anon, authenticated;
