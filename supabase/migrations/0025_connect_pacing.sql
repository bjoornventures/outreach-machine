-- Daily connect pacing.
--
-- WHY: LinkedIn restricted the account for the sixth time on 2026-08-27, and the message was the
-- SCRAPING detector again ("en ovanligt stor mängd profilinformation") — the one that counts
-- PROFILE PAGE LOADS cumulatively over weeks. Every connection request is a profile load, so the
-- only lever that moves that counter is how many go out per day. The board had no idea: marking a
-- request sent wrote linkedin_status='requested' and nothing else, so "how many did I send today"
-- was unanswerable and the queue rendered all 1,100+ candidates as one undifferentiated column.
--
-- This column is the day counter. It is set by /api/track/contact when a card is marked Requested
-- and cleared when that is undone, and lib/track-board.ts counts today's rows to decide how many
-- cards the "Today" column is still allowed to show.
alter table contacts add column if not exists linkedin_requested_at timestamptz;

-- Partial: only 'requested' rows carry a value, and the only query is "since local midnight".
create index if not exists contacts_linkedin_requested_at_idx
  on contacts (linkedin_requested_at desc) where linkedin_requested_at is not null;

-- Backfill is deliberately NOT attempted. 616 contacts are already 'requested' and nothing
-- recorded when — inventing a date would put fake sends into today's count. They stay null, which
-- reads correctly as "sent, date unknown" and never inflates a day.
