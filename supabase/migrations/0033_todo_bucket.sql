-- 0033_todo_bucket.sql — remember which of the three buckets a to-do landed in.
--
-- /execute already sorts every open to-do into Alessandro's three questions [00:57:14]:
-- "Can I do it myself? Do I need to ask you questions? Or can I not do it myself?" — and then
-- threw the answer away as soon as the run finished. So the briefing could say what was IN THE
-- WORKS and what NEEDED AN OK (both live on work_orders), but never "and these are the ones only
-- you can do", which is the block Adam actually plans his day around.
--
-- Persisting it makes the morning message match the loop that produced it, and makes a second
-- /execute cheap: a to-do already judged "only Adam can do this" does not need judging again
-- until it changes.
alter table todos add column if not exists bucket text
  check (bucket in ('can_do', 'needs_question', 'cannot_do'));
alter table todos add column if not exists bucket_at timestamptz;

create index if not exists todos_bucket_open_idx on todos (bucket) where state <> 'done';
