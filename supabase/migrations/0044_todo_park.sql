-- 0044_todo_park.sql — a decision to WAIT is work, and the board has to be able to hold it.
--
-- WHAT WENT WRONG (8 Sep 2026, Cole Vik):
--   Cole replied "Tack! Jag avvaktar!" to the booking nudge. Adam answered the same day ("Avvaktar
--   du tiden eller upplägget?"), she said upplägget, he closed the thread warmly and DECIDED: park
--   her, come back in a few weeks. That decision was real, it was correct, and the system had no
--   column to put it in.
--
--   So two wrong things stayed on /today:
--     1. The to-do "Boka och kör prissamtalet med Cole" sat open, went overdue, and kept counting
--        against him every morning — for a call the prospect has explicitly deferred.
--     2. A work order titled "Draft svar till Cole + fortsätt bygga konceptet", 2/3, FAILED on a
--        `claude -p` timeout on 7 Sep, was still on the screen 36 hours later — proposing to build
--        a concept that has been live at karin-koncept.netlify.app since 1 Sep and that she has
--        already seen and priced.
--
-- Both are the same root cause in two tables: THERE IS NO EXIT THAT ISN'T A LIE. His only options
-- were to leave a row screaming or tick it done, and ticking "book the price call" done means he
-- never books it. A board that can only be silenced by lying to it is a board you stop reading.
--
-- ── 1. PARKING A TO-DO ───────────────────────────────────────────────────────────────────────
-- `state='waiting'` (0027) already means "not mine to move". What it lacked was a DATE — so a
-- waiting row either rots forever in a collapsed section or has to be re-litigated by hand every
-- morning. `snoozed_until` is the wake-up: until that date the row is out of every count, every
-- list and every /execute run; on that date it comes back as open work, due that day.
--
-- This is deliberately NOT the same thing as `due_on`. due_on says when a thing should be finished.
-- snoozed_until says when it should be THOUGHT ABOUT again. Cole's price call has no due date any
-- more — it has a date on which he asks her again.
alter table todos add column if not exists snoozed_until date;

-- Why it was parked, in his own words. Without it, a row that reappears in three weeks is a row
-- with no memory of the conversation that produced it, and he re-derives the whole thread from
-- scratch — which is exactly the tax the parking was supposed to remove.
alter table todos add column if not exists snooze_reason text;

-- The hot path is "wake everything that is due to come back", so index the date on live rows only.
create index if not exists todos_snoozed_idx on todos (snoozed_until)
  where snoozed_until is not null and state <> 'done';

-- ── 2. DISMISSING A WORK ORDER ───────────────────────────────────────────────────────────────
-- 0034 gave a LIVE work order (running/blocked) a way to die with its to-do. It deliberately left
-- `failed` alone: "a failed attempt stays failed even after Adam does the job himself." That was
-- right about history and wrong about the screen — lib/agency-today.ts renders `failed` in the
-- In-progress band (correctly, so a crashed run is never silent), and nothing could ever take one
-- off. The first failure became permanent furniture.
--
-- 'dismissed' is the exit. It is not 'done' — nothing was achieved — and it is not a delete: the
-- row, its steps and its failure reason stay readable in history. It simply stops being today.
alter table work_orders drop constraint if exists work_orders_status_check;
alter table work_orders add constraint work_orders_status_check
  check (status in ('running', 'blocked', 'done', 'failed', 'dismissed'));

alter table work_orders add column if not exists dismissed_reason text;

-- ── 3. PARKING A TO-DO KILLS THE WORK IN FLIGHT FOR IT ───────────────────────────────────────
-- Extends 0034's trigger. Same argument for putting it in the database rather than in code: a
-- to-do's state changes from at least six places now, and "remember to also retire the work order"
-- is the kind of instruction that survives code review and not code.
--
-- 'done' → the work order is done (0034's behaviour, unchanged).
-- 'waiting'/'blocked' → the work order is dismissed. If the job is parked, an agent must not be
-- shown as still carrying it, and /execute must not pick the thread back up tomorrow morning.
create or replace function close_work_orders_with_todo() returns trigger as $$
begin
  if new.state = 'done' and coalesce(old.state, '') <> 'done' then
    update work_orders
       set status = 'done',
           -- Say WHY it closed. A work order that ends with its question still written in
           -- blocked_reason reads, forever after, as though the question was never answered.
           blocked_reason = null,
           needs = null,
           updated_at = now()
     where todo_id = new.id
       and status in ('running', 'blocked');

  elsif new.state in ('waiting', 'blocked') and coalesce(old.state, '') = 'open' then
    update work_orders
       set status = 'dismissed',
           dismissed_reason = coalesce(new.snooze_reason, 'the to-do behind this was parked'),
           blocked_reason = null,
           needs = null,
           updated_at = now()
     where todo_id = new.id
       and status in ('running', 'blocked', 'failed');
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists todos_close_work_orders on todos;
create trigger todos_close_work_orders
  after update of state on todos
  for each row execute function close_work_orders_with_todo();

-- ── 4. HEAL WHAT IS ALREADY STALE ────────────────────────────────────────────────────────────
-- Every failed work order whose to-do has since been finished. This is the Cole row's sibling
-- case and it is free to fix.
update work_orders w
   set status = 'dismissed',
       dismissed_reason = 'the to-do behind this was completed by hand',
       updated_at = now()
  from todos t
 where w.todo_id = t.id
   and t.state = 'done'
   and w.status = 'failed';

-- Orphaned failures. `todo_id` was added in 0031, so every work order opened before it has a NULL
-- link and no trigger can ever reach it — which is literally the Cole card: todo_id null, failed
-- 7 Sep 02:23, still on the screen. A failed run older than three days has either been redone by
-- hand or abandoned; either way it is history, not today.
update work_orders
   set status = 'dismissed',
       dismissed_reason = 'aged out — failed more than 3 days ago and never retried',
       updated_at = now()
 where status = 'failed'
   and updated_at < now() - interval '3 days';
