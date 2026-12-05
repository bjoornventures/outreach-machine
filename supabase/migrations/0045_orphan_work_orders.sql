-- 0045 — a failed work order that NO trigger can ever reach.
--
-- 0044's heal covers failures whose to-do has since been finished, plus anything failed for more
-- than three days. It misses the case that produced the Cole card in the first place: `todo_id`
-- was only added in 0031, so every work order opened before that has a NULL link. No trigger can
-- reach it, no to-do closing retires it, and the three-day rule leaves it on screen for three days
-- of mornings first.
--
-- An unreachable failure is not pending work — nothing can ever move it — so it ages out in a day
-- rather than three. Reachable failures keep the longer grace period on purpose: those CAN still be
-- retried by re-running /execute against their to-do, and hiding one early would hide a real job.
update work_orders
   set status = 'dismissed',
       dismissed_reason = 'orphaned — opened before work_orders.todo_id existed, so nothing could ever close it',
       updated_at = now()
 where status = 'failed'
   and todo_id is null
   and updated_at < now() - interval '1 day';
