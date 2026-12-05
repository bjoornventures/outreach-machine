-- 0017 — The post-Loom sequence for the EMAIL pipeline.
--
-- The LinkedIn side has had this since 0011: the Loom goes out, eight follow-ups go out two days
-- apart, and it ends in a booked call or an explicit no. The email side stamped loom_sent_at and
-- then did nothing at all — so an email prospect who asked for a Loom, got one, and went quiet was
-- never contacted again. Those are the warmest leads in the whole funnel.
--
-- Same three columns, same semantics, same copy (lib/loom-followup.ts). One sequence, both channels.

alter table email_prospects
  -- Follow-ups sent SINCE the Loom. 0 = only the Loom went out.
  add column if not exists loom_step   int not null default 0,
  -- When the next follow-up is due. Null once the sequence ends.
  add column if not exists loom_next_at timestamptz,
  -- active | replied | complete | stopped
  add column if not exists loom_status text not null default 'active';

-- The due queue is read on every Inbox load and by the Today brief.
create index if not exists email_prospects_loom_next_idx
  on email_prospects (loom_next_at)
  where loom_next_at is not null;

-- Backfill: everyone who already got a Loom and never replied enters the sequence now. They are
-- currently sitting at zero follow-ups with nothing scheduled, which is exactly the hole this fixes.
update email_prospects
   set loom_next_at = coalesce(loom_next_at, now()),
       loom_status  = 'active'
 where loom_sent_at is not null
   and loom_next_at is null
   and status not in ('disqualified', 'booked');
