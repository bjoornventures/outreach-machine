-- 0028_client_record.sql — the live client record.
--
-- WHY: "This context is now fixed, it's documents. It doesn't live… What I have is a database."
-- Everything that actually defines a client here is currently a document or a memory: the retainer
-- lives in a proposal PDF and in Adam's head, the phone number is in WhatsApp, the brand colours
-- are stranded in a DIFFERENT Supabase project's `clients` table (content-dashboard), and the Drive
-- folder is wherever the onboarding portal happened to put it. So every generator that needs one of
-- those facts either asks Adam or guesses — which is why "where is the logo" is a question at all.
--
-- `accounts` is already the only row that every other table points at (meetings, todos, kb_entries,
-- deals, revenue, contacts). Making it the client record too means there is exactly one place to
-- look, and — the point of M3 — exactly one place for a processed call to WRITE BACK to. A retainer
-- that changed on a call updates the row; nobody edits a PDF.
--
-- All columns are nullable with no backfill. A null retainer means "not established on a call yet",
-- which is honest; inventing a default would put a number on the client card that nobody said.
--
-- No new tables here, so no RLS footer is needed. If a later edit to this file adds one, it MUST
-- carry `enable row level security` + `revoke all … from anon, authenticated` — see 0026: RLS was
-- turned on BY HAND on the older tables and is not otherwise represented in these migrations, so a
-- new table without the footer is world-readable through the anon key.

-- ── Money ────────────────────────────────────────────────────────────────────
-- The number on the per-client card. Kept on `accounts` and NOT derived from `deals` on purpose:
-- deals record what was SOLD (with dates, stages and probabilities), while this is the standing
-- monthly figure Adam wants to see next to the name without a join or a rollup. A call that says
-- "we're going to 65k from October" moves this immediately; the deal row follows when it's signed.
alter table accounts add column if not exists retainer_amount numeric;
alter table accounts add column if not exists retainer_currency text;

-- 'one_off' matters as much as 'monthly': a project fee shown as a monthly retainer overstates MRR,
-- and MRR is the number the whole business is steered by.
alter table accounts add column if not exists retainer_interval text
  check (retainer_interval in ('monthly', 'one_off', 'quarterly'));

-- ── How you actually reach them ──────────────────────────────────────────────
-- WhatsApp is separate from `phone` because for most of these clients it is a DIFFERENT number and
-- the only channel they answer on. `email` and `linkedin_url` already exist on this table.
alter table accounts add column if not exists whatsapp text;
alter table accounts add column if not exists phone text;

-- Free-shape by design: { instagram, tiktok, youtube, linkedin_company, x, … }. A column per
-- network would need a migration every time a client turns up on a new one, and the consumers
-- (portal, content ops) read these by key, never by joining on them.
alter table accounts add column if not exists socials jsonb default '{}';

-- ── Where their stuff lives ──────────────────────────────────────────────────
-- The canonical Drive tree created by lib/provision-client.ts: Clients/<Active|Inactive|Leads>/
-- <Name>/{01 Brand, 02 Raw, 03 Edited, 04 Posted, 05 Docs}. Identical for every client so a
-- generator can address "02 Raw" by name instead of searching for a folder that might be called
-- "Raw footage" or "Footage" or nothing at all. The URL is stored alongside the id purely so the UI
-- can link out without a Drive round-trip.
alter table accounts add column if not exists drive_folder_id text;
alter table accounts add column if not exists drive_folder_url text;

-- The client's private portal link, /p/<token> (M4). Long random string, no login — same UX and
-- same shape as client-dashboard's clients.client_portal_token, whose live tokens get migrated
-- here in M5. Rotating = overwrite this value; the old link dies with it.
alter table accounts add column if not exists portal_token text;

-- Colours, fonts, logo paths — the columns currently stranded in the other project's `clients`
-- table. jsonb rather than columns because the brand kit's shape is still moving.
alter table accounts add column if not exists brand jsonb default '{}';

-- ── State of the relationship ────────────────────────────────────────────────
-- A traffic light Adam sets or a processed call proposes. Deliberately NOT computed from meeting
-- happiness: a client can score 8/10 on a friendly call and still be red because the launch has
-- slipped twice, and a health flag that argues with what he knows is one he stops trusting.
alter table accounts add column if not exists health text
  check (health in ('green', 'amber', 'red'));

-- Distinct from `last_touch_at`, which counts ANY contact including an outreach email. This is
-- "when did we last actually sit down", which is what a client card should show and what makes
-- "no call in six weeks" a question worth asking.
alter table accounts add column if not exists last_meeting_at timestamptz;

-- One line: the next thing this relationship is aiming at ("launch the concept site", "first
-- 30 posts live"). The seed of the M4 Fahrplan, and the answer to "when are we launching?".
alter table accounts add column if not exists next_milestone text;

-- Null = never provisioned. Set by lib/provision-client.ts once the token, Drive tree and vault
-- folder all exist. It is a receipt, not a lock: provisioning is idempotent and re-running it on a
-- stamped account is a no-op, so this is what the backfill and the UI read to say "already done".
alter table accounts add column if not exists provisioned_at timestamptz;

-- The portal route looks an account up BY token, so this index is the lookup path, and UNIQUE is
-- the safety: two accounts sharing a token would mean one client seeing another's meetings.
-- Partial `where not null` because every prospect and every un-provisioned client has a null here
-- and a plain unique index would let exactly one of them exist.
create unique index if not exists accounts_portal_token_idx
  on accounts (portal_token) where portal_token is not null;
