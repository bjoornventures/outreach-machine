-- 0016 — make the brief say WHO and WHEN.
--
-- Today could only ever say "Re-book 1 call" and "Write discovery prep for 1 call", because an
-- account had no idea when its next call was or who last spoke. Adam's words: "I have no idea what
-- call it is or for who." Everything he needed was in his inbox and his calendar; none of it was in
-- the database.
--
-- Additive only.

alter table accounts
  -- The next call in the diary. Populated by the Cal.com sync (lib/account-calls.ts) and editable
  -- by hand for meetings created straight in Google Calendar.
  add column if not exists next_call_at        timestamptz,
  -- 'discovery' = Call 1 (the interview), 'sales' = Call 2 (the close). Different preparation, so
  -- the brief has to know which one is coming.
  add column if not exists next_call_kind      text,
  -- Did THEY accept the invite? An unaccepted invite is not a booked call — Erik rescheduled twice
  -- and then no-showed, and the tell each time was an invite sitting on "needsAction".
  add column if not exists next_call_confirmed boolean not null default false,
  -- The two halves of "who owes whom". last_touch_at collapsed them into one number, so a prospect
  -- Adam had chased three times with no answer looked identical to one who had just replied.
  add column if not exists last_outbound_at    timestamptz,
  add column if not exists last_inbound_at     timestamptz,
  -- Cal.com booking uid, so the sync is idempotent and a reschedule updates rather than duplicates.
  add column if not exists calcom_booking_uid  text;

alter table accounts drop constraint if exists accounts_next_call_kind_check;
alter table accounts add constraint accounts_next_call_kind_check
  check (next_call_kind is null or next_call_kind in ('discovery', 'sales'));

-- "Whose call is next" and "who has gone quiet on me" are both brief queries, run on every load.
create index if not exists accounts_next_call_idx on accounts (next_call_at)
  where next_call_at is not null;
create index if not exists accounts_awaiting_reply_idx on accounts (last_outbound_at)
  where last_outbound_at is not null;

comment on column accounts.next_call_confirmed is
  'They accepted the invite. False on a sent-but-unaccepted invite — which is the state that precedes every no-show.';
