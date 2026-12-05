-- 0019_contacts.sql
--
-- The unification. Three parallel outreach systems collapse onto one entity.
--
-- Before this migration a single person could exist three times with nothing linking the
-- rows: as a `leads` row (LinkedIn funnel), an `email_prospects` row (cold email + brands),
-- and an `accounts` row (post-booking CRM). That is what produced three scoring rubrics,
-- three copy generators, four mark-as-sent endpoints and five follow-up cadences.
--
-- Nothing here drops or rewrites the old tables. The backfill copies out of them; they stay
-- authoritative until cutover and are renamed *_legacy long after.

-- ─────────────────────────────────────────────────────────────────────────────
-- contacts — one row per PERSON, whatever channel found them
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists contacts (
  id uuid primary key default gen_random_uuid(),

  -- identity
  full_name       text,
  first_name      text,
  last_name       text,
  title           text,
  headline        text,
  company         text,
  company_domain  text,
  org_number      text,
  website         text,
  location        text,
  country         text,
  industry        text,
  sector_group    text,
  language        text check (language in ('sv','en')),
  -- carried from 0013: a hand-flipped DM language must survive re-enrichment
  language_locked boolean not null default false,

  -- ── channels ───────────────────────────────────────────────────────────────
  -- Denormalised ON PURPOSE. Every queue render needs all four channels at once;
  -- a contact_channels join table would turn each "do now" card into a pivot.
  -- `channels_extra` holds alternates, never the primary.
  email             text,
  email_status      text not null default 'unknown'
    check (email_status in ('unknown','found','valid','risky','invalid','bounced','unsub')),
  linkedin_url      text,
  linkedin_username text,
  -- 'resolved' = we have a URL and the connect touch is ready to send.
  -- 'failed'   = resolution ran and found nothing; the touch still surfaces, as work.
  linkedin_status   text not null default 'none'
    check (linkedin_status in ('none','searching','resolved','requested','connected','failed')),
  instagram_handle  text,
  -- resolved lazily, only when the Instagram touch comes due (~day 14)
  instagram_status  text not null default 'none'
    check (instagram_status in ('none','searching','found','engaged','messaged','failed')),
  phone             text,
  phone_status      text not null default 'none'
    check (phone_status in ('none','searching','found','invalid')),
  channels_extra    jsonb,

  -- ── classification ─────────────────────────────────────────────────────────
  -- ⚠ NAMING: `tier` here is the LANE (Adam's standard/high_value flag).
  -- The A/B/C FIT GRADE that `email_prospects.tier` and `lead_scores.tier` used to
  -- hold is `score_tier` below. TIER_STYLE in the UI keys off score_tier.
  tier    text not null default 'standard' check (tier in ('standard','high_value')),
  segment text not null default 'brand'    check (segment in ('service','brand','person')),

  score           int,
  score_tier      text check (score_tier in ('A','B','C')),
  score_reason    text,
  score_breakdown jsonb,
  disqualified    boolean not null default false,

  -- ── pipeline ───────────────────────────────────────────────────────────────
  status text not null default 'new' check (status in (
    'new','enriching','scored','ready','active','replied','booked',
    'bounced','unsubscribed','disqualified','completed'
  )),
  -- Parking is orthogonal to status, so it gets its own column rather than
  -- overloading sequence_status the way `leads` did (see NOT_PARKED in lib/brief.ts).
  -- hold IS NOT NULL is the single condition that stops every send.
  hold         text check (hold in ('paused','snoozed','saved')),
  hold_until   timestamptz,
  hold_note    text,
  is_important boolean not null default false,

  -- ── provenance + generated material ────────────────────────────────────────
  source           text not null default 'manual',
  raw              jsonb,
  signals          jsonb,   -- BrandSignals (0014): followers, engagement %, video share
  registry         jsonb,   -- Allabolag financials (0016_brand_registry)
  profile_snapshot jsonb,   -- leads.raw_profile + leads.search_profile (0008), merged
  generated        jsonb,   -- { value_snippet, language, steps:[{subject,body}], warnings }
  prep             jsonb,   -- high_value only: research notes, asset paths, concept url

  -- ── email transport state (one mailbox owns a thread) ──────────────────────
  assigned_mailbox_id uuid references email_mailboxes(id) on delete set null,
  thread_message_id   text,
  thread_subject      text,

  -- ── outcomes ───────────────────────────────────────────────────────────────
  replied_at         timestamptz,
  reply_intent       text check (reply_intent in ('interested','not_now','no','auto_reply','unclear')),
  reply_intent_reason text,
  reply_body         text,
  last_reply_snippet text,
  bounced_at         timestamptz,
  unsub_at           timestamptz,
  booked_at          timestamptz,
  loom_url           text,
  loom_sent_at       timestamptz,
  last_outbound_at   timestamptz,
  last_inbound_at    timestamptz,

  -- ── migration provenance ───────────────────────────────────────────────────
  -- These are what make scripts/backfill-contacts.ts idempotent and re-runnable.
  -- No FK on legacy_prospect_id: email_prospects gets renamed later.
  legacy_lead_id     uuid unique references leads(id) on delete set null,
  legacy_prospect_id uuid unique,

  notes      text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Dedupe keys. Partial + lower() so the many manual contacts with no email and no
-- profile URL don't all collide on null. The linkedin index excludes the 'manual:'
-- placeholders that hasUsableProfileUrl() in lib/types.ts already knows are not URLs.
create unique index if not exists contacts_email_key
  on contacts (lower(email)) where email is not null;
create unique index if not exists contacts_linkedin_key
  on contacts (lower(linkedin_url))
  where linkedin_url is not null and linkedin_url not like 'manual:%';

create index if not exists contacts_status_idx on contacts (status);
create index if not exists contacts_tier_idx   on contacts (tier, status);
create index if not exists contacts_domain_idx on contacts (company_domain) where company_domain is not null;
create index if not exists contacts_hold_idx   on contacts (hold_until) where hold is not null;
create index if not exists contacts_created_idx on contacts (created_at desc);

drop trigger if exists contacts_touch on contacts;
create trigger contacts_touch before update on contacts
  for each row execute function touch_updated_at();   -- defined in 0001

-- ─────────────────────────────────────────────────────────────────────────────
-- sequences / sequence_steps — the PLAN SHAPE as data. Copy stays in code.
-- ─────────────────────────────────────────────────────────────────────────────
-- Scheduling shape belongs in the DB so it can be seen and tuned. The message prose
-- does NOT: it is reviewed, language-paired and diffable, so it lives in lib/copy/*
-- and is referenced here by template_key.
create table if not exists sequences (
  key        text primary key,     -- 'standard' | 'high_value' | 'post_loom'
  name       text not null,
  auto_tier  text,                 -- contacts.tier that enrols here automatically
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists sequence_steps (
  id           uuid primary key default gen_random_uuid(),
  sequence_key text not null references sequences(key) on delete cascade,
  seq          int  not null,
  channel      text not null check (channel in (
    'email','linkedin_connect','linkedin_dm','instagram_dm','instagram_engage','phone','task'
  )),
  day_offset   int  not null,
  label        text not null,      -- every touch does a different job; the label says which
  hint         text,
  -- auto = the runner sends it unattended. Only ever true for email: LinkedIn and
  -- Instagram sends are manual by policy (five account restrictions), and Instagram
  -- cold DM is not something Meta's API permits at all.
  auto         boolean not null default false,
  template_key text,
  -- A linkedin_dm is undeliverable until the connect is accepted; a high_value first
  -- email must not fire until the prep tasks are ticked. brand_touches had no way to
  -- say this, so BRAND_PLAN scheduled the day-9 DM whether or not day-7 was accepted.
  depends_on_seq     int,
  depends_on_outcome text,
  unique (sequence_key, seq)
);

-- ─────────────────────────────────────────────────────────────────────────────
-- touches — brand_touches, generalised off email_prospects onto contacts
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists touches (
  id           uuid primary key default gen_random_uuid(),
  contact_id   uuid not null references contacts(id) on delete cascade,
  sequence_key text not null,
  seq          int  not null,

  -- Template fields are COPIED at materialise time, not joined. Editing a template
  -- must never retroactively rewrite someone who is already mid-sequence.
  channel      text not null check (channel in (
    'email','linkedin_connect','linkedin_dm','instagram_dm','instagram_engage','phone','task'
  )),
  day_offset   int  not null,
  label        text not null,
  hint         text,
  auto         boolean not null default false,
  template_key text,
  depends_on_seq     int,
  depends_on_outcome text,

  -- 'claimed' is new and is half the double-send fix: the sender claims a touch with a
  -- conditional UPDATE ... WHERE status='pending' before it does any network I/O.
  status  text not null default 'pending'
    check (status in ('pending','claimed','done','skipped','failed')),
  outcome text,
  note    text,

  -- null = not anchored yet. A pre-created LinkedIn connect touch sits here with no
  -- date until the sequence actually starts, which is what "ready when I need it" means.
  due_at       timestamptz,
  claimed_at   timestamptz,
  completed_at timestamptz,
  created_at   timestamptz not null default now()
);

create unique index if not exists touches_contact_seq_idx
  on touches (contact_id, sequence_key, seq);
create index if not exists touches_due_idx on touches (auto, due_at)
  where status in ('pending','claimed');
create index if not exists touches_contact_idx on touches (contact_id);

-- ─────────────────────────────────────────────────────────────────────────────
-- messages — email_messages, generalised to every channel
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists messages (
  id          uuid primary key default gen_random_uuid(),
  contact_id  uuid not null references contacts(id) on delete cascade,
  touch_id    uuid references touches(id) on delete set null,
  channel     text not null,
  direction   text not null check (direction in ('outbound','inbound')),
  mailbox_id  uuid references email_mailboxes(id) on delete set null,
  seq         int,
  subject     text,
  body        text,
  message_id  text,
  in_reply_to text,
  status      text not null default 'sent'
    check (status in ('sent','failed','bounced','received')),
  error       text,
  created_at  timestamptz not null default now()
);

-- ⚠ THE IDEMPOTENCY GUARD — one successful outbound per touch, enforced by the database.
-- The double-send that reached a real person was possible because nothing below the
-- application layer could say "this step has already gone out". Now a race loses.
create unique index if not exists messages_touch_once_idx
  on messages (touch_id) where direction = 'outbound' and status = 'sent' and touch_id is not null;

create index if not exists messages_contact_idx on messages (contact_id, created_at);
-- mailbox warm-up cap accounting reads this
create index if not exists messages_mailbox_day_idx on messages (mailbox_id, created_at);

-- ─────────────────────────────────────────────────────────────────────────────
-- accounts — one real FK replacing two half-measures
-- ─────────────────────────────────────────────────────────────────────────────
-- Until now the LinkedIn half used accounts.outreach_lead_id (a real FK) and the email
-- half string-matched on the email address in lib/email-accounts.ts, because that FK
-- could not hold an email_prospects id. Both promotion paths now key on contact_id.
-- outreach_lead_id is KEPT as historical link and goes read-only after cutover.
alter table accounts add column if not exists contact_id uuid
  references contacts(id) on delete set null;
create unique index if not exists accounts_contact_key on accounts (contact_id)
  where contact_id is not null;
