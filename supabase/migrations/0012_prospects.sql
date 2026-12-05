-- 0012 — the Prospects tab.
--
-- accounts already had everything a prospect needs structurally (meetings, todos, kb_entries,
-- deliverables, deals all key on account_id). What was missing was the material to actually PREPARE
-- with: the scrape stayed on the outreach lead row, and there was nowhere to keep call prep or the
-- state of a concept build. So every discovery call started from a blank page — Clientco's was written
-- by hand in a chat.
--
-- Additive only. Nothing here changes an existing column.

alter table accounts
  -- Language for everything written for them: call prep, brand assets, the concept site.
  -- Swedish or English only, same rule as the outreach messages: located in Sweden → 'sv',
  -- anywhere else → 'en'.
  add column if not exists language         text,
  -- raw_profile + search_profile from the outreach lead, merged. Or captured by Add prospect →
  -- Enrich for people who never came through the LinkedIn funnel (Vilgot Östlund, referrals).
  add column if not exists profile_snapshot jsonb,
  -- Generated discovery-call plan (lib/call-prep.ts). The vault markdown is the readable copy;
  -- this is the structured one the Prep tab renders.
  add column if not exists call_prep        jsonb,
  -- The wide interview-question bank, grouped by topic with the best 2–3 picked. Separate from
  -- call_prep because it's re-picked independently and outlives the call it was written for — the
  -- rest of the bank is what you use for the real client interview once they've signed.
  add column if not exists interview_catalog jsonb,
  -- { dir, url, status, assets[], generated_at } — where the concept build got to.
  add column if not exists concept          jsonb;

alter table accounts drop constraint if exists accounts_language_check;
alter table accounts add constraint accounts_language_check
  check (language is null or language in ('sv', 'en'));

-- The Prospects list is "kind = prospect, ordered by score" on every load.
create index if not exists accounts_prospect_idx on accounts (kind, potential_score desc nulls last);
