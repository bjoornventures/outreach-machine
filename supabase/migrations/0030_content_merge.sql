-- 0030_content_merge.sql — the content operation moves into the hub.
--
-- WHY: a client's truth has been split across two Supabase projects for a year. `accounts`,
-- `meetings`, `todos`, `kb_entries` and `deals` live here (hnrjtxaprfdcyfgvalxr); the entire
-- content operation — the pipeline board, the scripts, the scraped competitor reels, the hook
-- library, the scheduler — lives in a SECOND project (pezxfrkpjpqmiqqqyvqh) behind its own app,
-- its own auth and its own `clients` table. So the question "what is happening with Clientco" has
-- two different answers depending on which dashboard is open, and nothing that reasons about a
-- client can see both halves: the meeting that says "we're going weekly on Reels" cannot reach the
-- pipeline board that would have to schedule them.
--
-- This migration recreates the content tables HERE, keyed on `accounts` instead of `clients`.
-- The rows are copied by scripts/migrate-content-data.mts, which runs after this file.
--
-- ── `clients` is NOT recreated ───────────────────────────────────────────────────────────────
-- It is `accounts`. The overlap was already near-total — slug, name, vault_folder,
-- instagram_handle, drive_folder_id, and the portal token all exist on both — so a second client
-- table here would be the same split problem in one database instead of two. Every `client_id uuid
-- references clients(id)` below therefore becomes `account_id uuid references accounts(id)`.
-- The four brand columns (primary_color / accent_color / heading_font / body_font) do NOT become
-- four new columns: 0028 already added `accounts.brand jsonb` for exactly this, and the brand kit's
-- shape is still moving. `clients.client_portal_token` maps onto the existing `accounts.portal_token`
-- (0028), which already carries the unique partial index the portal lookup needs.
--
-- ── `agent_runs` is NOT recreated or altered ────────────────────────────────────────────────
-- The hub has had `agent_runs` since 0001 with a compatible shape (id / args / status / output /
-- error / progress / started_at / completed_at). The only difference is the discriminator column:
-- the hub calls it `kind`, the content project called it `skill`. That is a rename in the porting
-- code, not a schema change — adding a second column, or a nullable `client_id` nobody in the hub
-- writes, would leave two ways to say the same thing in the table the durable-job UI reads.
--
-- ── RLS ──────────────────────────────────────────────────────────────────────────────────────
-- EVERY new table below carries `enable row level security` + `revoke all … from anon,
-- authenticated`. This is mandatory and it is not decoration — see 0026: RLS was turned on BY HAND
-- on this project's older tables and is not otherwise represented in these migrations, so a table
-- created without the footer is readable AND writable by anyone holding the anon key, which is
-- shipped to the browser. Every one of these tables is only ever touched server-side through
-- supabaseAdmin (service role, which bypasses RLS), so deny-by-default with no policies is the
-- intended access model, not a gap in it.
--
-- Idempotent throughout (`if not exists` / `add column if not exists`), so it is safe on a database
-- where some of this was already applied by hand.

-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- 1. accounts — the last four fields `clients` had that `accounts` did not
-- ═════════════════════════════════════════════════════════════════════════════════════════════

-- 0028 gave accounts drive_folder_id, portal_token and brand jsonb. `instagram_handle` has been
-- here since 0003. These four are what is left, and each one is read by code being ported:
-- the research scraper resolves a client's own reels from the handles, the publisher addresses
-- Zernio by social-set id, and the trial-reel batch is capped by trial_daily_limit.
alter table accounts add column if not exists tiktok_handle text;
alter table accounts add column if not exists youtube_handle text;
alter table accounts add column if not exists zernio_social_set_id text;

-- Advisory, not enforced by Instagram — Adam tunes it down when IG starts warning. Default 10
-- matches the content project's default so no client changes behaviour on the move.
alter table accounts add column if not exists trial_daily_limit int not null default 10;

-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- 2. scripts — the written half of the content operation
-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- vault_path is the absolute path to the .md in Obsidian. The vault sync upserts on it, which is
-- why the unique index below is load-bearing rather than hygiene: without it PostgREST's
-- onConflict:"vault_path" is rejected outright and the sync silently syncs nothing. Plain unique
-- is correct — NULLs never conflict with each other, so an unsaved script is not blocked.
create table if not exists scripts (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references accounts(id) on delete cascade,
  title       text not null,
  format      text not null check (format in ('short-form','youtube','data-post','news-post','quote-post')),
  content     text not null default '',
  vault_path  text,
  source_url  text,
  status      text not null default 'draft' check (status in ('draft','ready','scheduled','published')),
  created_at  timestamptz default now(),
  updated_at  timestamptz default now()
);
create index if not exists scripts_account_id_idx on scripts(account_id);
create index if not exists scripts_status_idx on scripts(status);
create unique index if not exists scripts_vault_path_key on scripts(vault_path);

alter table scripts enable row level security;
revoke all on table scripts from anon, authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- 3. pipeline_cards — the board
-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- The stage list is the WIDE one from migration_repo_truth: the content project's original schema
-- omitted 'review', so on a freshly-provisioned database every post-generation update violated the
-- CHECK and the generated script was silently lost. That bug does not get re-imported here.
--
-- The client_* columns are the client portal's write-back: did they approve the script, what did
-- they say, which clips did they upload. They stay on the card rather than in a side table because
-- the card is the thing Adam looks at, and a review that lives elsewhere is a review he misses.
create table if not exists pipeline_cards (
  id                 uuid primary key default gen_random_uuid(),
  account_id         uuid not null references accounts(id) on delete cascade,
  title              text not null,
  stage              text not null check (stage in ('ideas','review','scripting','editing','scheduled','published')),
  script_id          uuid references scripts(id) on delete set null,
  position           integer not null default 0,
  notes              text,
  video_path         text,
  client_status      text not null default 'pending'
                       check (client_status in ('pending','approved','changes_requested')),
  client_feedback    text,
  client_reviewed_at timestamptz,
  -- [{ driveFileId, name, webViewLink, uploadedAt }] — recorded when the client uploads footage.
  client_uploads     jsonb not null default '[]',
  created_at         timestamptz default now()
);
create index if not exists pipeline_cards_account_id_idx on pipeline_cards(account_id);
create index if not exists pipeline_cards_client_status_idx on pipeline_cards(account_id, client_status);

alter table pipeline_cards enable row level security;
revoke all on table pipeline_cards from anon, authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- 4. post_categories — colour-coding for the scheduler calendar
-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- `kind` is internal plumbing for filename auto-tagging and is never shown: it lets auto-tag
-- survive a rename or a recolour. NULL kind = manual-only. Created before scheduled_posts because
-- scheduled_posts.category_id points at it.
create table if not exists post_categories (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references accounts(id) on delete cascade,
  name        text not null,
  color       text not null,
  position    integer not null default 0,
  kind        text,                    -- 'journey' | 'bali' | 'snippet' | null
  created_at  timestamptz default now()
);
create index if not exists post_categories_account_id_idx on post_categories(account_id);

alter table post_categories enable row level security;
revoke all on table post_categories from anon, authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- 5. scheduled_posts — the publishing spine
-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- `publishing_started_at` records when the current publish attempt claimed the row, so a crashed
-- publish can be reclaimed after 20 minutes instead of locking the post at 'publishing' forever.
-- `trial_variant_id` is added further down: trial_variants does not exist yet, and trial_winners
-- points BACK at this table, so the cycle has to be broken somewhere.
create table if not exists scheduled_posts (
  id                    uuid primary key default gen_random_uuid(),
  account_id            uuid not null references accounts(id) on delete cascade,
  script_id             uuid references scripts(id) on delete set null,
  pipeline_card_id      uuid references pipeline_cards(id) on delete set null,
  category_id           uuid references post_categories(id) on delete set null,
  drive_file_id         text,
  mp4_url               text,
  platforms             text[] not null default '{}',
  captions              jsonb,              -- { instagram: "…", tiktok: "…" }
  status                text not null default 'ready'
                          check (status in ('ready','scheduled','publishing','posted','failed')),
  scheduled_at          timestamptz,
  posted_at             timestamptz,
  publishing_started_at timestamptz,
  zernio_post_ids       jsonb default '{}',
  permalinks            jsonb,
  failure_reason        text,
  is_trial              boolean not null default false,
  created_at            timestamptz default now()
);
create index if not exists scheduled_posts_account_id_idx on scheduled_posts(account_id);
create index if not exists scheduled_posts_status_idx on scheduled_posts(status);
create index if not exists scheduled_posts_category_idx on scheduled_posts(category_id);
create index if not exists scheduled_posts_pipeline_card_idx on scheduled_posts(pipeline_card_id);

alter table scheduled_posts enable row level security;
revoke all on table scheduled_posts from anon, authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- 6. trial_winners / trial_variants — the trial-reel recycle engine
-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- The pool of proven winners, and the ffmpeg-generated trivial variants of each. The variants
-- exist so we never ship two byte-identical files to Instagram; transform_params records exactly
-- which tweaks were applied, and the rotation index picks the least-recently-posted one.
create table if not exists trial_winners (
  id                       uuid primary key default gen_random_uuid(),
  account_id               uuid not null references accounts(id) on delete cascade,
  label                    text not null,
  source_mp4_url           text not null,
  source_scheduled_post_id uuid references scheduled_posts(id) on delete set null,
  caption                  text,
  followers_gained         integer,
  graduation_strategy      text not null default 'MANUAL'
                             check (graduation_strategy in ('MANUAL','SS_PERFORMANCE')),
  is_active                boolean not null default true,
  created_at               timestamptz default now()
);
create index if not exists trial_winners_account_id_idx on trial_winners(account_id);
create index if not exists trial_winners_active_idx on trial_winners(account_id, is_active);

alter table trial_winners enable row level security;
revoke all on table trial_winners from anon, authenticated;

create table if not exists trial_variants (
  id               uuid primary key default gen_random_uuid(),
  winner_id        uuid not null references trial_winners(id) on delete cascade,
  account_id       uuid not null references accounts(id) on delete cascade,
  variant_mp4_url  text,                        -- scratch path until uploaded, then the Zernio URL
  transform_params jsonb not null default '{}', -- { saturation, brightness, contrast, volume, speed, zoom }
  times_posted     integer not null default 0,
  last_posted_at   timestamptz,
  created_at       timestamptz default now()
);
create index if not exists trial_variants_winner_idx on trial_variants(winner_id);
create index if not exists trial_variants_rotation_idx on trial_variants(account_id, last_posted_at, times_posted);

alter table trial_variants enable row level security;
revoke all on table trial_variants from anon, authenticated;

-- The back-edge of the cycle, now that trial_variants exists. Trial posts are tagged on the
-- existing publishing spine rather than kept in a parallel table — one publish path, one place to
-- look for "what went out".
alter table scheduled_posts
  add column if not exists trial_variant_id uuid references trial_variants(id) on delete set null;
create index if not exists scheduled_posts_trial_idx on scheduled_posts(account_id, is_trial, posted_at);

-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- 7. ideas — the top of the funnel
-- ═════════════════════════════════════════════════════════════════════════════════════════════
create table if not exists ideas (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references accounts(id) on delete cascade,
  title       text not null,
  hook        text,
  platform    text,
  source      text,                    -- 'research' | 'capture' | 'manual'
  created_at  timestamptz default now()
);
create index if not exists ideas_account_id_idx on ideas(account_id);

alter table ideas enable row level security;
revoke all on table ideas from anon, authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- 8. hooks — the hook library
-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- `text` is the SPOKEN opening. `caption` is kept only for reference and must never be stored as
-- the hook: when transcription fails the row is flagged with needs_transcript rather than being
-- filled with the caption, because a library of captions-pretending-to-be-hooks is worse than an
-- empty one — it trains every generated script on the wrong thing.
--
-- text_norm + the unique index are what make a re-scrape an upsert instead of a duplicate. The
-- library accumulates (it has memory now); without dedup it would grow by its whole size every run.
create table if not exists hooks (
  id               uuid primary key default gen_random_uuid(),
  account_id       uuid not null references accounts(id) on delete cascade,
  text             text not null,
  source           text not null,      -- 'own' | 'competitor' | 'format' | 'generated'
  handle           text,
  views            bigint,
  platform         text,
  url              text,
  caption          text,
  needs_transcript boolean default false,
  -- Unsaved = incoming, awaiting review. Scraped and AI-generated hooks land unsaved; Adam saves
  -- the keepers. A manually-added format lands saved, because adding one is already a decision.
  saved            boolean not null default false,
  created_at       timestamptz default now(),
  last_seen        timestamptz default now(),
  text_norm        text generated always as (lower(regexp_replace(btrim(text), '\s+', ' ', 'g'))) stored
);
create unique index if not exists hooks_account_textnorm_idx on hooks(account_id, text_norm);
create index        if not exists hooks_account_source_idx   on hooks(account_id, source);
create index        if not exists hooks_account_saved_idx    on hooks(account_id, saved);

alter table hooks enable row level security;
revoke all on table hooks from anon, authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- 9. own_posts — the client's own reels
-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- Stored by shortcode so each reel is scraped ONCE and the full history can be ranked by views —
-- that is what makes "all-time top posts" true rather than "top of the last 12 we happened to
-- pull". Mirrors competitor_posts on purpose so the same analysis engine runs over both.
create table if not exists own_posts (
  id              uuid primary key default gen_random_uuid(),
  account_id      uuid not null references accounts(id) on delete cascade,
  handle          text not null,
  shortcode       text not null,
  platform        text not null default 'instagram',
  caption         text,
  hook            text,
  views           int not null default 0,
  likes           int not null default 0,
  comments        int not null default 0,
  url             text,
  video_url       text,                -- direct CDN .mp4, for on-demand transcription later
  thumbnail       text,
  posted_at       timestamptz,
  transcript      text,
  analysis        jsonb,
  outlier_score   double precision,    -- per-reel overperformance, recomputed on each refresh
  last_scraped_at timestamptz default now(),
  created_at      timestamptz default now(),
  unique (account_id, shortcode)
);
create index if not exists own_posts_account_views_idx on own_posts(account_id, views desc);

alter table own_posts enable row level security;
revoke all on table own_posts from anon, authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- 10. scrape_state — the cost control
-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- One row per (account, handle, kind). `last_scraped_at` becomes Apify's onlyPostsNewerThan, so a
-- refresh pulls only NEW reels and costs pennies instead of re-paying for the back catalogue every
-- time. `deep_scanned_at` records the last deliberate full pull.
create table if not exists scrape_state (
  id              uuid primary key default gen_random_uuid(),
  account_id      uuid not null references accounts(id) on delete cascade,
  handle          text not null,
  kind            text not null,       -- 'own' | 'competitor'
  last_scraped_at timestamptz,
  deep_scanned_at timestamptz,
  reel_count      int default 0,
  followers       int,
  updated_at      timestamptz default now(),
  unique (account_id, handle, kind)
);

alter table scrape_state enable row level security;
revoke all on table scrape_state from anon, authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- 11. competitors / competitor_posts — the inspiration set
-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- `followers` is refreshed on every scrape because outlier scoring is views-over-followers: a
-- 200k-view reel from a 2M account is not a signal, the same reel from a 20k account is.
create table if not exists competitors (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references accounts(id) on delete cascade,
  platform    text not null,           -- 'instagram' | 'tiktok' | 'youtube'
  handle      text not null,
  label       text,
  followers   int,
  created_at  timestamptz default now()
);
create index if not exists competitors_account_id_idx on competitors(account_id);

alter table competitors enable row level security;
revoke all on table competitors from anon, authenticated;

-- `analysis` is the structured deconstruction (hook mechanism / retention / reward / structure);
-- `concepts` is the three ready-to-make ideas derived from it and rewritten for THIS brand;
-- `brand_fit` is how well the reel's concept suits the client, so the board is not filled with
-- excellent videos we would never make.
create table if not exists competitor_posts (
  id                uuid primary key default gen_random_uuid(),
  account_id        uuid not null references accounts(id) on delete cascade,
  competitor_handle text not null,
  platform          text not null,
  shortcode         text,
  caption           text,
  hook              text,
  views             bigint,
  likes             bigint,
  comments          bigint,
  url               text,
  video_url         text,
  thumbnail         text,
  posted_at         timestamptz,
  transcript        text,
  analysis          jsonb,
  concepts          jsonb,
  brand_fit         int,
  brand_fit_reason  text,
  outlier_score     double precision,
  last_scraped_at   timestamptz default now(),
  created_at        timestamptz default now()
);
create index if not exists competitor_posts_account_id_idx on competitor_posts(account_id);
-- Partial: rows scraped before shortcodes existed have NULL and must not collide with each other.
create unique index if not exists competitor_posts_account_shortcode_idx
  on competitor_posts(account_id, shortcode) where shortcode is not null;

alter table competitor_posts enable row level security;
revoke all on table competitor_posts from anon, authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- 12. trending_topics — generated from inspiration captions on each scrape
-- ═════════════════════════════════════════════════════════════════════════════════════════════
create table if not exists trending_topics (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references accounts(id) on delete cascade,
  topic       text not null,
  hook_angle  text,
  rating      text,                    -- 'High' | 'Medium'
  created_at  timestamptz default now()
);
create index if not exists trending_topics_account_id_idx on trending_topics(account_id);

alter table trending_topics enable row level security;
revoke all on table trending_topics from anon, authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- 13. research_cache — raw scraper payloads
-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- Kept so a re-render of the Research tab does not re-pay Apify. Deliberately raw: the parser has
-- changed three times and each change wanted to re-read responses we had already bought.
create table if not exists research_cache (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references accounts(id) on delete cascade,
  platform    text not null,           -- 'instagram' | 'tiktok' | 'youtube'
  raw         jsonb not null,
  fetched_at  timestamptz default now()
);
create index if not exists research_cache_account_platform_idx on research_cache(account_id, platform);

alter table research_cache enable row level security;
revoke all on table research_cache from anon, authenticated;

-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- 14. winning_patterns — one synthesized "what makes YOUR content work" per client
-- ═════════════════════════════════════════════════════════════════════════════════════════════
-- account_id is the PRIMARY KEY, not just a FK: there is exactly one current synthesis per client
-- and every write is an upsert onto it. `history` keeps the last few snapshots so a shift in what
-- works is visible as a change rather than only as a new paragraph.
create table if not exists winning_patterns (
  account_id   uuid primary key references accounts(id) on delete cascade,
  patterns     jsonb not null,         -- { summary, hookPatterns[], topics[], structures[], doMore[], recentShift }
  source_count int default 0,
  history      jsonb not null default '[]'::jsonb,
  generated_at timestamptz default now()
);

alter table winning_patterns enable row level security;
revoke all on table winning_patterns from anon, authenticated;
