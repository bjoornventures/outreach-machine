-- 0037_documents_multi.sql — not every kind of document is a singleton.
--
-- 0036 put a unique index on (account_id, kind) where status = 'current', on the reasoning that a
-- client has ONE brand map. That is true of the brand-context documents and false of everything
-- else: Clientone alone has a niche analysis, a partnership plan and a reels teardown, Clientco has
-- twelve call notes, and Adam's sales-call database holds eighteen analyses across nine people.
-- Under 0036's index the second of each would have failed to import, and the failure mode is the
-- bad one — an import that reports success while silently keeping only the first document.
--
-- So: the singleton rule now names the kinds it is actually true of, and a second index makes
-- every OTHER document unique by title instead. That second index is what keeps the importer
-- idempotent: re-running it updates the existing row rather than adding a fourth call note.

drop index if exists documents_account_kind_current_idx;

-- One current brand map / ICP / knowledge base / proposal per account. These are the documents
-- that describe the client, and having two current ones is a contradiction, not a history.
create unique index if not exists documents_singleton_kind_idx
  on documents (account_id, kind)
  where status = 'current' and kind in (
    'brand_map', 'brand_blueprint', 'icp', 'knowledge_base', 'communication_guidelines',
    'storyboard', 'common_enemy', 'never_say', 'strategy', 'offer', 'life_story',
    'brand_assets', 'profile', 'research', 'proposal', 'call_prep');

-- Everything repeatable — call notes, sales-call analyses, one-off analyses, scripts — is unique
-- by its title within its kind. Two documents genuinely called the same thing for the same client
-- are the same document.
create unique index if not exists documents_account_kind_title_idx
  on documents (account_id, kind, title) where status = 'current';
