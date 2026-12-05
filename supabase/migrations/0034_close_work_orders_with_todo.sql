-- 0034 — a live work order dies with the to-do that produced it.
--
-- WHAT WENT WRONG: Adam sent Erik the proposal and ticked the to-do. The work order /execute had
-- opened for that to-do stayed `blocked` on the Today screen, still asking "should I use the same
-- commercial terms as the Clientco proposal?" — a question about work that was already done. He saw
-- it hours later and asked where it came from. A board that asks for finished work is the exact
-- failure the evidence loop (0032) was built to end, reintroduced one table over.
--
-- ── WHY A TRIGGER AND NOT CODE ───────────────────────────────────────────────────────────────
-- Same reasoning as the roadmap trigger in 0029. A to-do closes from at least five places now:
-- the Today row, TodosTab, QuickTodo, the evidence loop, and /api/todos/[id]. Whichever one gets
-- forgotten is the one that leaves a stale question on the screen, and "remember to also close the
-- work order" is precisely the kind of instruction that survives in code review and not in code.
--
-- Only RUNNING and BLOCKED orders are touched. `done` and `failed` are history and must not be
-- rewritten — a failed attempt stays failed even after Adam does the job himself.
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
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists todos_close_work_orders on todos;
create trigger todos_close_work_orders
  after update of state on todos
  for each row execute function close_work_orders_with_todo();

-- Heal what is already stale: every live work order whose to-do is finished.
update work_orders w
   set status = 'done', blocked_reason = null, needs = null, updated_at = now()
  from todos t
 where w.todo_id = t.id
   and t.state = 'done'
   and w.status in ('running', 'blocked');
