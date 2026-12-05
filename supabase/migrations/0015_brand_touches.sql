-- 0015 — The multi-channel touch log for the brand segment.
--
-- Email steps live on email_prospects (step / last_sent_at / next_due_at) because the sender owns
-- them. The brand sequence is NOT email-only: it runs email → email → PHONE → LinkedIn connect →
-- LinkedIn DM → email. Three of those six touches are things Adam does by hand, and they have
-- outcomes ("gatekeeper", "spoke to the marketing lead", "no answer") that decide what happens next.
--
-- Without this table those touches have nowhere to live, so the dashboard can only ever show half
-- the sequence — and the half it hides is the half Alessandro ranks FIRST (the phone call).
--
-- One row per planned touch, materialised when the first email sends. Email rows auto-complete from
-- the send path; manual rows are completed by Adam in the UI.

create table if not exists brand_touches (
  id uuid primary key default gen_random_uuid(),
  prospect_id uuid not null references email_prospects(id) on delete cascade,

  -- Which channel this touch uses. 'instagram' is present but NOT in the default plan: IG routes
  -- DMs by relationship, not follower count, so a non-follower lands in Requests regardless. It is
  -- here for the warm-up engagement touch, never as a pitch channel.
  channel text not null check (channel in ('email', 'phone', 'linkedin_connect', 'linkedin_dm', 'instagram')),

  seq int not null,                 -- position in the plan, 1-based
  day_offset int not null,          -- cumulative days from the day-0 email
  label text not null,              -- what this touch is FOR — every touch does a different job
  auto boolean not null default false, -- true = the pipeline completes it; false = Adam does it by hand

  status text not null default 'pending' check (status in ('pending', 'done', 'skipped', 'failed')),
  -- Phone outcomes are the reason this table exists: 'no_answer' | 'gatekeeper' | 'spoke' |
  -- 'callback' | 'wrong_number'. Free text for other channels.
  outcome text,
  note text,

  due_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now()
);

-- One row per (prospect, seq) — re-materialising a plan must never double it up.
create unique index if not exists brand_touches_prospect_seq_idx on brand_touches (prospect_id, seq);

-- The "what do I do today" query: pending touches ordered by when they came due.
create index if not exists brand_touches_due_idx on brand_touches (status, due_at)
  where status = 'pending';

create index if not exists brand_touches_prospect_idx on brand_touches (prospect_id);

comment on table brand_touches is 'Multi-channel sequence log for segment=brand. Email touches auto-complete; phone/LinkedIn are marked by hand.';
comment on column brand_touches.auto is 'true = completed by the send pipeline; false = a manual action Adam performs and records';
comment on column brand_touches.outcome is 'phone: no_answer|gatekeeper|spoke|callback|wrong_number';
