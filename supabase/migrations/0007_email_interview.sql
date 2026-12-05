-- Interview Method extensions: call-prep questions, relentless nurture, booking, and recording/clips.
-- Additive only.

alter table email_prospects add column if not exists call_prep jsonb;          -- generated interview + discovery questions
alter table email_prospects add column if not exists nurture_step int not null default 0; -- relentless post-reply nudges sent
alter table email_prospects add column if not exists nurture_draft text;        -- AI-drafted next nudge (awaiting send/approve)
alter table email_prospects add column if not exists booked_event_uri text;     -- Calendly event uri (idempotent booking sync)
alter table email_prospects add column if not exists booked_at_time timestamptz;-- scheduled call start time (from Calendly)
alter table email_prospects add column if not exists recording_url text;        -- Riverside recording / Drive link
alter table email_prospects add column if not exists recording_status text;     -- pending | processing | clipped | sent
alter table email_prospects add column if not exists clips jsonb;               -- produced clip paths/metadata
