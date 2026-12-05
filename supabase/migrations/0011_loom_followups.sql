-- 0011 — the post-Loom sequence.
--
-- The Loom is the biggest thing given away in the funnel: they thumbs-upped, Adam recorded a
-- personal breakdown and sent it. Until now `/track` had a loomSent column and NOTHING after it, so
-- the most invested leads in the pipeline went quiet by default.
--
-- Eight follow-ups, two days apart, until a call is booked or they say no explicitly. Deliberately
-- separate columns from the pre-Loom cadence (message_count / next_followup_at / sequence_status in
-- 0002): a lead runs the DM sequence first and the Loom sequence after, and collapsing them into one
-- counter would make "follow-up 2" mean two different messages depending on history.

alter table leads
  add column if not exists loom_step    int not null default 0,       -- follow-ups sent since the Loom (0 = only the Loom)
  add column if not exists loom_next_at timestamptz,                  -- when the next one is due; null = nothing scheduled
  add column if not exists loom_status  text not null default 'active'; -- active / replied / complete / stopped

alter table leads drop constraint if exists leads_loom_status_check;
alter table leads add constraint leads_loom_status_check
  check (loom_status in ('active', 'replied', 'complete', 'stopped'));

-- The Loom queue is read by due date, so index the pending ones only.
create index if not exists leads_loom_next_idx on leads (loom_next_at)
  where loom_next_at is not null;

-- Leads whose Loom went out before this migration have no schedule. Start them from the send time
-- so they enter the queue instead of staying invisible — that backlog is the whole reason for this.
update leads
   set loom_next_at = loom_sent_at + interval '2 days'
 where loom_sent = true
   and loom_sent_at is not null
   and loom_next_at is null
   and status not in ('call_booked', 'closed', 'disqualified');

-- ─── settings: editable cadence ──────────────────────────────────────────────
alter table settings
  add column if not exists loom_followup_gap_days int not null default 2,
  add column if not exists loom_followup_steps    int not null default 8;
