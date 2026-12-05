-- Messages & Follow-up Agenda — adds manual contacts, warm/important flags,
-- a 3-step follow-up cadence (day 0 → +2 → +4, stop at 6), and historical baselines.
-- Apply via the Supabase SQL editor or `supabase db push`.

-- ─── leads: manual contacts + follow-up sequence state ────────────────────────
alter table leads
  add column if not exists channel          text not null default 'linkedin',  -- linkedin / email / x / whatsapp / other
  add column if not exists contact_handle   text,                              -- email / @handle / phone for non-LinkedIn
  add column if not exists is_important     boolean not null default false,    -- ⭐ sorts to top of each day
  add column if not exists is_warm          boolean not null default false,    -- 🔥 provided value / follow up relentlessly
  add column if not exists warm_at          timestamptz,
  add column if not exists warm_note        text,
  add column if not exists loom_sent        boolean not null default false,
  add column if not exists loom_sent_at     timestamptz,
  add column if not exists last_messaged_at timestamptz,
  add column if not exists message_count    int not null default 0,            -- messages sent in the sequence (max 3)
  add column if not exists next_followup_at timestamptz,                       -- agenda date; null = done/replied
  add column if not exists sequence_status  text;                              -- active / complete / replied / paused

-- Manual contacts may have no LinkedIn URL — relax the NOT NULL (unique kept for dedupe).
alter table leads alter column profile_url drop not null;

create index if not exists leads_next_followup_idx on leads (next_followup_at) where next_followup_at is not null;
create index if not exists leads_warm_idx on leads (is_warm) where is_warm = true;

-- ─── settings: editable cadence + historical baselines ────────────────────────
alter table settings
  add column if not exists followup_gaps        jsonb not null default '[2,4]'::jsonb,  -- gaps (days) after msg 1, msg 2
  add column if not exists manual_messages_sent int not null default 0,
  add column if not exists manual_replies       int not null default 0,
  add column if not exists manual_looms_sent    int not null default 0;
