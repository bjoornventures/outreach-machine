-- 0031_work_order_todo.sql — a work order remembers which to-do it came from.
--
-- WHY: the execute loop opens a work order per to-do it classifies, and had no way to know it had
-- already done so. Running it twice in one day therefore produced a second "Draft Erik follow-up"
-- carrying the same question as the first, and a third the next morning. Four of the five work
-- orders in the table on 2026-09-07 were the same commitment, restated. A board that repeats
-- itself is the same failure as a board that forgets: it stops being the answer to "what is in
-- flight".
--
-- The lock (lib/runs.ts) only ever stopped two SIMULTANEOUS loops. This stops the honest,
-- sequential re-run, which is the common case — Adam presses Execute again after answering a
-- question, exactly as he should.

alter table work_orders add column if not exists todo_id uuid references todos(id) on delete cascade;

-- At most ONE live work order per to-do. Finished ones (done/failed) are history and may pile up:
-- a to-do that was attempted, failed, and retried should show both attempts. The constraint is in
-- the database rather than in the loop because the loop is not the only thing that will ever open
-- a work order — /api/execute today, the briefing tomorrow — and the one that forgets is the one
-- that shows Adam the same job twice.
create unique index if not exists work_orders_one_live_per_todo_idx
  on work_orders (todo_id)
  where todo_id is not null and status in ('running', 'blocked');

create index if not exists work_orders_todo_idx on work_orders (todo_id);
