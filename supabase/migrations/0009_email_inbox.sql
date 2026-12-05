-- 0009 — Inbox + Loom composer + "no" handling.
--
-- Everything here is additive and safe to re-run.
--
-- Why: replies currently store only the first line (240 chars) of the message, so reading what
-- someone actually said means opening Zoho across four browser profiles. And a "no" stops the
-- sequence but leaves the prospect eligible for every future campaign.

-- Full inbound text + how we read it, so the Inbox can show the real message and the queue can
-- separate "wants the Loom" from "not now" from "no".
alter table email_prospects add column if not exists reply_body text;
alter table email_prospects add column if not exists reply_intent text
  check (reply_intent in ('interested','not_now','no','auto_reply','unclear'));
alter table email_prospects add column if not exists reply_intent_reason text;

-- The Loom leg: what Adam owes them, and whether it went out.
alter table email_prospects add column if not exists loom_url text;
alter table email_prospects add column if not exists loom_sent_at timestamptz;

-- Anyone who replied and is still owed a Loom — the "record these today" queue.
create index if not exists email_prospects_loom_queue_idx
  on email_prospects (reply_intent, loom_sent_at)
  where status = 'replied';

create index if not exists email_prospects_reply_idx
  on email_prospects (status, replied_at desc);
