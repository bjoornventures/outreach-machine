-- 0043_document_ownership.sql — who is allowed to write this document.
--
-- WHY: on 8 Sept the hourly mirror overwrote "Sales call 2 notes" an hour before the call it was
-- written for, and dropped Adam's text beside it as a .local-edit.md file. The design said the
-- database was the source of truth and the vault was a read-only render. The design was wrong —
-- not in general, but for that document, because Adam AUTHORED it in Obsidian minutes earlier.
--
-- The bug was never in the sync mechanics. It was in asking "who owns the truth" once, globally,
-- for a table holding two opposite kinds of thing:
--
--   a Fathom transcript      — machine output, must never be hand-edited, regenerated on demand
--   a sales-call prep note   — Adam's writing, edited constantly, Obsidian is the editor
--
-- Both were `kind = 'meeting_note'`. One rule cannot serve both, so no amount of timestamp
-- comparison saves you: last-write-wins still guesses, it just guesses later. `owner` stops the
-- guessing by making ownership an explicit property of each row.
--
--   owner = 'vault'   Obsidian is authoritative. The file is truth, this row is a durable replica
--                     and a search index. NOTHING but Adam ever writes that file. Sync goes UP.
--
--   owner = 'system'  Derived content. The database is truth, the file is a read-only render and
--                     is safe to overwrite because no human wrote it. Sync goes DOWN.
--
-- ── THE DEFAULT IS 'vault', AND THAT IS THE WHOLE POINT ──────────────────────
--
-- A wrong 'system' costs Adam his writing. A wrong 'vault' costs a stale render that the next
-- generator run fixes. Those are not symmetric, so the column defaults to the safe side and a
-- generator must OPT IN to owning its output. If you add a feeder later, set owner='system' at
-- the insert — never by widening a backfill rule in here.

alter table documents add column if not exists owner text not null default 'vault';

do $$ begin
  alter table documents add constraint documents_owner_check check (owner in ('vault', 'system'));
exception when duplicate_object then null; end $$;

-- ── the kinds that were doing double duty ────────────────────────────────────
--
-- 'meeting_note' meant both "the transcript of a call" and "what I wrote before a call". Splitting
-- it is what makes the ownership rule expressible at all: 'transcript' is always system-owned,
-- 'call_notes' is always Adam's. 'client_context' is new in 0044's terms — the regenerated
-- per-account summary that is never edited by hand, which is exactly why it can be system-owned.

alter table documents drop constraint if exists documents_kind_check;
alter table documents add constraint documents_kind_check check (kind in (
  'brand_map', 'brand_blueprint', 'icp', 'knowledge_base',
  'communication_guidelines', 'storyboard', 'common_enemy', 'never_say',
  'strategy', 'offer', 'life_story', 'brand_assets',
  'profile', 'research', 'proposal', 'sales_call', 'call_prep',
  'meeting_note', 'transcript', 'call_notes', 'client_context',
  'analysis', 'script', 'caption', 'other'));

-- A feeder is a distinct provenance from an agent that was asked to write something once.
alter table documents drop constraint if exists documents_source_check;
alter table documents add constraint documents_source_check check (source in (
  'vault_import', 'hub', 'agent', 'meeting', 'sync'));

-- ── backfill ─────────────────────────────────────────────────────────────────
--
-- Every one of the 91 existing rows arrived via scripts/import-vault-docs.mts, i.e. every one of
-- them is a file Adam had in his vault. So the honest backfill is: they are all his, except the
-- handful that are visibly machine output. Research and Profile documents are NOT excepted even
-- though a generator first produced them — he has since edited them by hand, and nothing
-- regenerates them today. When a regenerator lands, it claims them explicitly.

update documents set kind = 'transcript', owner = 'system'
  where kind = 'meeting_note'
    and (title ilike '%transcript%' or vault_path ilike '%transcript%');

update documents set kind = 'call_notes'
  where kind = 'meeting_note';

-- Belt and braces: anything still 'meeting_note' after the two statements above would be a row
-- that arrived between them. There is no such row, and if there ever is, it is Adam's.
update documents set owner = 'vault' where owner is null;

-- ── client_context is a singleton ────────────────────────────────────────────
--
-- One current context document per account; having two would be a contradiction, not a history.
-- 'call_notes' deliberately stays OUT of this list — a client has many call notes and 0037 already
-- makes those unique by title.

drop index if exists documents_singleton_kind_idx;
create unique index if not exists documents_singleton_kind_idx
  on documents (account_id, kind)
  where status = 'current' and kind in (
    'brand_map', 'brand_blueprint', 'icp', 'knowledge_base', 'communication_guidelines',
    'storyboard', 'common_enemy', 'never_say', 'strategy', 'offer', 'life_story',
    'brand_assets', 'profile', 'research', 'proposal', 'call_prep', 'client_context');

-- The mirror asks "give me every system-owned document" on every run, and the feeders ask "does a
-- transcript already exist for this meeting". Both are owner-scoped.
create index if not exists documents_owner_idx on documents (owner, kind, status);
