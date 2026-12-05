-- 0036_documents.sql — client information becomes rows.
--
-- WHY: from the 6 Sept mentor call — "The problem with that is, this context is now fixed, it's
-- documents. It doesn't live, it's not alive... A PDF is not alive." Every brand map, ICP and
-- knowledge base in this business is a markdown file on one laptop, in no repository, with no
-- backup, readable only by something with filesystem access. This table is the fix.
--
-- ── THE BOUNDARY, AND IT IS NARROWER THAN "THE VAULT" ────────────────────────
--
-- Adam's rule, 7 Sept: "we can't have everything in the vault in the database. It's the things I
-- have in the dashboard that should be in the database. All the client information, everything
-- we're using to create content — not renders or when we create a website. Their information."
--
--   documents      → what an agent REASONS OVER   (brand map, ICP, KB, research, sales calls)
--   client_assets  → what an agent can only POINT AT (logos, fonts, b-roll, music, contracts)
--   the vault      → Adam's OWN layer: daily logs, DUMP, his knowledge base. NOT in here.
--
-- ── WHY ONE TABLE AND NOT TWO ────────────────────────────────────────────────
--
-- The vault grew two incompatible folder schemas. Clients have Brand Map / ICP / Knowledge Base /
-- Storyboard / Communication Guidelines; prospects have Profile / Research / Proposal / Sales Call
-- / Brand Assets. On top of that sits pure drift — "Communication guidelines" and "Communication
-- Guidelines", "Storyboard" and "Story Board", differing only in case and a space. `kind` is where
-- those two schemas and their spelling variants finally merge, which is exactly why splitting this
-- into client_documents and prospect_documents would be a mistake: a prospect who signs would have
-- to have their documents MOVED between tables on the day they become worth the most.

create table if not exists documents (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references accounts(id) on delete cascade,

  -- Deliberately a CHECK and not free text. The whole point of this column is to be the merge
  -- point for the folder-name drift above; a free-text kind would just move the drift in here.
  -- 'other' is the escape hatch, and import reports what lands there rather than hiding it.
  kind        text not null check (kind in (
                'brand_map', 'brand_blueprint', 'icp', 'knowledge_base',
                'communication_guidelines', 'storyboard', 'common_enemy', 'never_say',
                'strategy', 'offer', 'life_story', 'brand_assets',
                'profile', 'research', 'proposal', 'sales_call', 'call_prep',
                'meeting_note', 'analysis', 'script', 'caption', 'other')),

  title       text not null,
  body        text not null default '',
  lang        text not null default 'sv' check (lang in ('sv', 'en')),

  status      text not null default 'current'
                check (status in ('draft', 'current', 'archived')),

  -- Bumped by the trigger below on every body change, alongside a document_versions row.
  version     int  not null default 1,

  source      text not null default 'hub'
                check (source in ('vault_import', 'hub', 'agent', 'meeting')),

  -- Provenance AND mirror target. scripts/mirror-vault.mts writes this row back to this path as a
  -- read-only file, which is how Obsidian keeps working after the database becomes the truth.
  -- Null means the document was born in the hub and has no vault home yet; the mirror derives one.
  vault_path  text,

  -- Set when this document also exists as a Google Doc (a proposal shared with a client, say).
  drive_file_id text,

  -- sha256 of body. The mirror compares this against the file on disk to tell "unchanged" from
  -- "Adam typed into a read-only file", and the importer uses it to skip re-importing.
  checksum    text,

  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- One CURRENT document of each kind per account, enforced rather than hoped for. Drafts and
-- archived versions are unconstrained, so a rewrite can sit next to the live one.
create unique index if not exists documents_account_kind_current_idx
  on documents (account_id, kind) where status = 'current';

create index if not exists documents_account_idx on documents (account_id, kind, status);
create unique index if not exists documents_vault_path_idx on documents (vault_path)
  where vault_path is not null;

-- Full-text search, so an agent asking "what did we say about their pricing" runs one query
-- instead of grepping a laptop it may not be running on. 'simple' rather than 'english' or
-- 'swedish': this corpus is bilingual and stemming it with the wrong language is worse than not
-- stemming it at all.
alter table documents add column if not exists search tsvector
  generated always as (to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(body, ''))) stored;
create index if not exists documents_search_idx on documents using gin (search);

-- ── versions ─────────────────────────────────────────────────────────────────
--
-- This table is what makes it SAFE for the database to be the source of truth. Adam is giving up
-- files he can recover from Time Machine and a folder he can see; in exchange every write here is
-- reversible. Written by a trigger, not by app code, because documents are written from the hub,
-- from import, and from agents, and the writer that forgets is the one that loses the brand map.

create table if not exists document_versions (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid not null references documents(id) on delete cascade,
  version     int  not null,
  title       text,
  body        text not null,
  checksum    text,
  saved_at    timestamptz not null default now()
);

create index if not exists document_versions_doc_idx
  on document_versions (document_id, version desc);

create or replace function documents_keep_version() returns trigger as $$
begin
  -- Only a real content change makes a version. A status flip or a re-checksum should not.
  if new.body is distinct from old.body or new.title is distinct from old.title then
    insert into document_versions (document_id, version, title, body, checksum)
      values (old.id, old.version, old.title, old.body, old.checksum);
    new.version := old.version + 1;
  end if;
  new.updated_at := now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists documents_keep_version_trg on documents;
create trigger documents_keep_version_trg before update on documents
  for each row execute function documents_keep_version();

-- ── client_assets ────────────────────────────────────────────────────────────
--
-- Alessandro, same call: "I cannot take raw clips I get from my client and upload in my database.
-- Makes no sense. I need Google Drive... in my database, I know I have a client called Weltwoche,
-- and his logo is saved somewhere in a Google Drive. So now my AI doesn't need to float around and
-- guess. It knows exactly where it is."
--
-- So this table stores no bytes. It is the index that turns "find their logo" from a search into a
-- lookup.
--
-- NOT called `assets`: that name is taken by a lead-scoped table of GENERATED outreach material
-- (banners, profile copy) from 0001. Two things called assets in one schema is how the wrong one
-- gets joined.

create table if not exists client_assets (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references accounts(id) on delete cascade,
  category    text not null check (category in (
                'logo', 'brand_kit', 'font', 'photo', 'video_raw', 'video_edited',
                'broll', 'music', 'sfx', 'document', 'contract', 'render', 'other')),
  name        text not null,

  -- In Drive. Null for the tier that stays on the external disk.
  drive_file_id text,
  drive_url     text,

  -- Set for anything NOT uploaded — finished renders and source footage, which live on the
  -- external drive by policy. A row with both null would be a lie about where a file is, so the
  -- constraint below refuses one.
  local_path  text,

  mime        text,
  bytes       bigint,
  -- sha256. This is what makes the music de-duplication reportable rather than guessed at, and
  -- what stops a re-run of the uploader from creating a second copy in Drive.
  checksum    text,
  tags        text[] not null default '{}',
  source      text not null default 'upload',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),

  constraint client_assets_has_a_home check (drive_file_id is not null or local_path is not null)
);

create index if not exists client_assets_account_idx on client_assets (account_id, category);
create unique index if not exists client_assets_checksum_idx
  on client_assets (account_id, checksum) where checksum is not null;

-- ── drive_folders ────────────────────────────────────────────────────────────
--
-- accounts.drive_folder_id already names a client's ROOT folder. This names the ones inside it, so
-- "upload this to their 01 Brand" is a lookup rather than a listing call against Drive. Populated
-- by ensureClientTree() via provisionClient().

create table if not exists drive_folders (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references accounts(id) on delete cascade,
  name        text not null,
  folder_id   text not null,
  folder_url  text,
  created_at  timestamptz not null default now()
);

create unique index if not exists drive_folders_account_name_idx
  on drive_folders (account_id, name);

-- RLS footer. Mandatory on every new table — see 0026 and the loop in 0035 for why. Everything
-- here is read server-side through supabaseAdmin, which bypasses RLS; anon and authenticated need
-- no access at all, and documents in particular hold the file Adam keeps ON a prospect.
alter table documents         enable row level security;
alter table document_versions enable row level security;
alter table client_assets     enable row level security;
alter table drive_folders     enable row level security;
revoke all on table documents         from anon, authenticated;
revoke all on table document_versions from anon, authenticated;
revoke all on table client_assets     from anon, authenticated;
revoke all on table drive_folders     from anon, authenticated;
