-- 0020_io_indexes.sql
--
-- Cut the disk IO the dashboard costs to read.
--
-- Supabase emailed on 2026-08-23: "Your project is depleting its Disk IO Budget." On a nano
-- compute add-on the IO budget is a BURST credit — spend it and the instance throttles to
-- baseline, CPU climbs on IO wait, and it stops answering. That is precisely the outage we saw:
-- every authenticated query timing out at 19.5s behind a Cloudflare 522, including a one-row
-- read from a tiny table.
--
-- The budget went on the migration (3,137 contacts + 21,950 touches written in an afternoon,
-- then a schedule repair, then a re-pace that cleared 3,575 dates and wrote 1,453). That part is
-- spent and done. What matters now is the RECURRING cost, and the funnel is the biggest reader:
-- it runs ~15 filtered counts over `touches` on every load of the Send tab, and without these
-- indexes each one is a sequential scan of 21,950 rows.
--
-- Every index below is deliberately partial or narrow: an index that is itself large costs IO to
-- read, which defeats the point on an instance this size.

-- The funnel's LinkedIn/email stage counts: always channel + status, often + outcome.
create index if not exists touches_channel_status_idx
  on touches (channel, status);

-- "Accepted, not yet messaged" filters on the outcome of a completed connect.
create index if not exists touches_connect_outcome_idx
  on touches (outcome) where channel = 'linkedin_connect' and status = 'done';

-- "Worked by hand today" — done, manual, completed since midnight, no import note.
create index if not exists touches_manual_done_idx
  on touches (completed_at) where auto = false and status = 'done';

-- The live working set. `hold is null` excludes the parked, and the partial predicate keeps the
-- index to the rows the queue actually considers rather than all 3,137.
create index if not exists contacts_live_status_idx
  on contacts (status) where hold is null;

-- Email-stage counts split on whether a thread was ever started.
create index if not exists contacts_email_thread_idx
  on contacts (thread_message_id) where email is not null;

-- The reply candidate query orders by last_outbound_at over contacts with an open thread.
create index if not exists contacts_reply_candidates_idx
  on contacts (last_outbound_at desc) where thread_message_id is not null;

-- "Emails sent today" on both books, and the per-mailbox warm-up cap accounting.
create index if not exists messages_sent_today_idx
  on messages (created_at) where direction = 'outbound' and status = 'sent';

-- Planner statistics after a migration of this size. Stale stats are themselves a cause of
-- sequential scans, and therefore of the IO budget draining.
analyze contacts;
analyze touches;
analyze messages;
