-- 0027_todo_engine.sql — the to-do engine behind the agency "Today" screen.
--
-- WHY: /today has always been an OUTREACH brief (lib/brief.ts, ordered by distance to money).
-- It answers "who do I contact next", never "what have I committed to, for whom, and what is
-- stuck". The `todos` table could not answer that either: a to-do was text + due date + done,
-- so there was no way to express the three states that actually fill a day — I owe this, THEY
-- owe this, and this is blocked on an answer. lib/meetings/process.ts made it worse by
-- extracting only "action items that ADAM must do", silently discarding every commitment the
-- counterparty made on the call.
--
-- This migration adds owner/state/priority and the provenance needed to trust a row (which
-- sentence in which call produced it), plus work_orders for multi-step work that is in flight.
--
-- `done` is KEPT and kept in sync with state='done' by the trigger below. Six places still read
-- it — components/account-tabs.tsx TodosTab, components/QuickTodo.tsx, the AlertBell on
-- /accounts, the sidebar client badges in components/Shell.tsx, /api/accounts/[id]/todos and
-- lib/meetings/process.ts's preserve-done logic. Dropping it would break all of them on deploy;
-- they get migrated to `state` in M2 and `done` becomes a generated read-only mirror then.

-- ── todos: owner, state, priority, provenance ────────────────────────────────

-- Who has the ball. 'client' is the column that makes "5 beim Client" possible — Alessandro's
-- per-client cards split open work into mine vs theirs, and that split is the whole reason the
-- screen is calming rather than alarming: half of what is open is not mine to do today.
alter table todos add column if not exists owner text not null default 'me'
  check (owner in ('me', 'client', 'team'));

-- 'waiting' = handed off, not mine to move. 'blocked' = cannot proceed until a named thing
-- happens (blocked_reason). Both differ from 'open' in that they must NOT appear in "you today".
alter table todos add column if not exists state text not null default 'open'
  check (state in ('open', 'waiting', 'blocked', 'done'));

alter table todos add column if not exists priority text not null default 'normal'
  check (priority in ('urgent', 'normal', 'later'));

-- The Rückfrage: an open question addressed to someone, counted separately in the header strip.
alter table todos add column if not exists question text;
alter table todos add column if not exists blocked_reason text;

-- Provenance. Alessandro's row shows "where's the source, from when" for every to-do; without
-- it a generated to-do is unverifiable and gets ignored. source_url is a Fathom deep link with
-- ?timestamp= so one click lands on the sentence.
alter table todos add column if not exists source_url text;
alter table todos add column if not exists source_quote text;

alter table todos add column if not exists completed_at timestamptz;

-- ── keep `done` and `state` from ever disagreeing ────────────────────────────
-- Writers exist on both sides: QuickTodo and TodosTab set `done`, the new Today screen sets
-- `state`. Reconciling in app code would mean every writer remembering both columns, and the
-- one that forgets makes a completed to-do reappear as overdue. Do it in the database instead.
create or replace function todos_sync_done() returns trigger as $$
begin
  if tg_op = 'INSERT' then
    if new.state = 'done' then new.done := true;
    elsif new.done then new.state := 'done';
    end if;
  else
    -- Whichever column actually changed wins; if both changed, `state` is the newer vocabulary.
    if new.state is distinct from old.state then
      new.done := (new.state = 'done');
    elsif new.done is distinct from old.done then
      new.state := case when new.done then 'done'
                        else (case when old.state = 'done' then 'open' else old.state end) end;
    end if;
  end if;

  if new.state = 'done' and new.completed_at is null then
    new.completed_at := now();
  elsif new.state <> 'done' then
    new.completed_at := null;
  end if;

  return new;
end;
$$ language plpgsql;

drop trigger if exists todos_sync_done_trg on todos;
create trigger todos_sync_done_trg before insert or update on todos
  for each row execute function todos_sync_done();

-- Existing rows: `done` is the only truth there is, so state follows it. Everything else keeps
-- the column defaults — every pre-existing to-do was extracted as Adam's own, so owner='me' is
-- correct rather than a guess.
update todos set state = case when done then 'done' else 'open' end
  where state = 'open' and done = true;

-- The Today screen's hot path: open work, by client, oldest first.
create index if not exists todos_state_owner_idx on todos (state, owner, due_on)
  where state <> 'done';

-- ── work_orders: the "In Arbeit" band ────────────────────────────────────────
-- Multi-step work that an agent run is carrying, with a step counter (Alessandro's 1/4, 3/4)
-- and — the part that matters — a written blocker naming what it needs from Adam. A stalled
-- work order with no reason is indistinguishable from a crashed one.
create table if not exists work_orders (
  id             uuid primary key default gen_random_uuid(),
  account_id     uuid references accounts(id) on delete cascade,
  title          text not null,
  steps          jsonb not null default '[]',        -- [{ label, done }]
  step_done      int  not null default 0,
  status         text not null default 'running'
                   check (status in ('running', 'blocked', 'done', 'failed')),
  blocked_reason text,
  needs          text,                               -- who has to unblock it, e.g. 'Adam'
  agent_run_id   uuid references agent_runs(id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index if not exists work_orders_live_idx on work_orders (updated_at desc)
  where status in ('running', 'blocked');

-- RLS: server-only table, touched exclusively through supabaseAdmin (service role, which
-- bypasses RLS). Enable with no policies = deny-by-default for anon/authenticated, which is the
-- intended access model. See 0026 for why this footer is mandatory on every new table here:
-- RLS was enabled BY HAND on the older tables and is not otherwise in the migrations.
alter table work_orders enable row level security;
revoke all on table work_orders from anon, authenticated;
