-- 0060: Processes (30 Oct 2026). Adam: "rename that to processes … my content creation process, brand creation
-- process, onboarding, everything in one place so that you have like my entire business in there, all the rules, how
-- it's working … if there is another step between three or four, I need to be able to add a step … an overview of the
-- entire process and then go into the details of the steps … where we can automate everything and where the review
-- steps are."
--
--   processes       one per part of the business (client acquisition, content creation, brand creation, onboarding…)
--   process_steps   ordered steps; `key` (unique, nullable) marks a step the machine reads (lib/playbook.ts: the
--                   client-acquisition steps feed the Mac's prompts); a step without a key is Adam's rules for Claude.
--
-- The 0057 `playbook` rows move into the client-acquisition steps; the table stays for now, unread.

create table if not exists processes (
  id         uuid primary key default gen_random_uuid(),
  slug       text unique not null,
  title      text not null,
  summary    text not null default '',
  sort       double precision not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists process_steps (
  id           uuid primary key default gen_random_uuid(),
  process_id   uuid not null references processes(id) on delete cascade,
  sort         double precision not null default 0,
  key          text unique,
  title        text not null,
  who          text not null default 'You' check (who in ('Mac', 'You', 'Mac + you')),
  review       boolean not null default false,
  how          text not null default '',
  instructions text not null default '',
  examples     jsonb not null default '[]'::jsonb,
  sequence     jsonb not null default '[]'::jsonb,
  numbers      jsonb not null default '{}'::jsonb,
  templates    jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists process_steps_order on process_steps (process_id, sort);
alter table processes enable row level security;
alter table process_steps enable row level security;

-- ── the processes ───────────────────────────────────────────────────────────────────────────────
insert into processes (slug, title, summary, sort) values
  ('client-acquisition', 'Client acquisition', 'A stranger becomes a booked call: found, qualified, given value, messaged on every channel, followed up.', 1),
  ('content-creation', 'Content creation', 'An idea becomes a posted reel: research, hook, script, film, edit, caption, post, learn. For Adam''s brand and for clients.', 2),
  ('brand-creation', 'Brand creation', 'A new client gets a brand: kit, templates, profile, pinned posts, so every piece of content looks like them.', 3),
  ('onboarding', 'Onboarding', 'A signed client is set up: questionnaire, call, the plan, the first content in their hands.', 4)
on conflict (slug) do nothing;

-- ── client acquisition: the steps the machine runs (keys = lib/playbook.ts) ───────────────────────
with p as (select id from processes where slug = 'client-acquisition')
insert into process_steps (process_id, sort, key, title, who, review, how) select p.id, s.sort, s.key, s.title, s.who, s.review, s.how from p, (values
  (1, 'find', 'Find', 'Mac', false, E'Every night the sourcer searches one lane per round: podcasts, YouTube, trading and property, Skool and Instagram, fitness and men, e-com.\nSwedish men who already show their face on camera, sell a product or service through the brand, and can decide alone.\nEveryone found goes straight into Create value. No yes/no list in between.'),
  (2, 'qualify', 'Qualify', 'Mac', false, E'Revenue at least the floor below (price × clients counts when revenue is not public).\nRevenue unknown: two of team, ads running, a high-ticket offer that sells, 20k+ followers.\nBiggest channel at least the audience floor below, unless the company turns over 10 MSEK+. Checked again with the real numbers before any clip.\nNever: women, agencies, recruiters, accountants, 300k+ followers.'),
  (3, 'clip', 'Make the clip', 'Mac', false, E'Their own YouTube, videos of 3–30 min first (up to 90). No channel: podcasts and interviews they were a guest on, checked against their Instagram photo.\nOne 25–50 s moment their audience would stop for. The first sentence carries the hook.\n9:16 in your D style, their brand colour (from their Instagram posts), captions in the language they speak, only words they said.\nYour music bed at your level when their video has none.'),
  (4, 'leaks', 'Leak review + page', 'Mac', false, E'Reads their Instagram, link hub, site and YouTube once (one Apify profile per person).\nThree leaks they can check on their phone in five seconds, a new bio, a pinned reel.\nA value page at hub.yourbrand.example/v/<name>. The Loom goes on it after their yes.'),
  (5, 'message', 'First message', 'Mac', false, E'Your LinkedIn opener with the clip in the banner''s place: I made you a video, free to use, the link, the breakdown, the ask.\nThe ask per channel: your WhatsApp number everywhere, "want me to send it over?" on WhatsApp.\nThe email is the same message with a subject.'),
  (6, 'email', 'Email', 'Mac', false, E'The same first message, with the subject below, from person-c463b@example.com\nFollow-ups go as replies in the same thread.'),
  (7, 'send', 'Send today', 'You', true, E'One page, Send today: every message due today, one row each. Copy + open, paste, send.\nOne touch per person per day in your channel order: the first message on every channel first, then follow-up 1 on every channel, then follow-up 2.\nLinkedIn: connect with no note as soon as they are on the board; LinkedIn joins their messages once they accept.\nThe first touch shows the clip: your review, Not a fit or send.'),
  (8, 'followups', 'Follow-ups', 'Mac', false, E'Written with the first message, per person, for every channel they have.\nFollow-up 1: one line about their leak. Follow-up 2: your close with Henry Ford.\nA reply or Not a fit stops it.'),
  (9, 'reply', 'Reply → Loom', 'Mac + you', true, E'Email replies move the card to Replied by themselves. Other channels: the inbox buttons on Sent, then drag.\nYou record a 2–3 min Loom from the pointers on the card, paste the link, the page goes live.'),
  (10, 'call', 'Book the call', 'You', false, E'The value page has your Cal.com 20-min intro booker (Google Meet).\nReminders before the call; the VSL in the confirmation and the 24 h reminder.\nA booked call moves them to the CRM, From the Dream 100.')
) as s(sort, key, title, who, review, how)
on conflict (key) do nothing;

-- Adam's rules so far (0057 playbook) into the steps
update process_steps ps set instructions = pb.instructions, examples = pb.examples, sequence = pb.sequence, numbers = pb.numbers,
  templates = coalesce(pb.templates, '{}'::jsonb), updated_at = now()
from playbook pb where ps.key = pb.key;

-- ── content creation: seeded from the skills and rules that already exist; Adam fills the rest ───
with p as (select id from processes where slug = 'content-creation')
insert into process_steps (process_id, sort, title, who, review, how, instructions) select p.id, s.sort, s.title, s.who, s.review, s.how, s.rules from p, (values
  (1, 'Research: find what already works', 'Mac + you', true,
    E'The Ideation Board (/ideation): one Google Sheet, one tab per topic. Paste reel links, the Mac fills thumbnail, days ago, share outlier and a Score (outlier × recency), you Approve or Reject.\nThe outlier finder looks for reels far above their account''s normal views.',
    E'Outlier finder: English-speaking men only.\nThe outlier finder and the hook library are two separate things.'),
  (2, 'Hook', 'Mac + you', true,
    E'/hook-engine scores an opening on the four ways a hook dies (delay, confusion, irrelevance, disinterest) and writes three title-hook variants.',
    E'Every hook needs its source and a proof link.\nThe hook is the video''s key theme.'),
  (3, 'Script', 'Mac', false,
    E'/short-form-script (and /script for long form) writes one 20–90 s talking-head script from a proven reel or a topic.',
    E'Rewriting a proven reel: copy the source words, mirror the structure 1:1.'),
  (4, 'Film', 'You', false,
    E'You record the talking head (camera first: MVI_ files). B-roll goes to the library.',
    E''),
  (5, 'Edit', 'Mac + you', true,
    E'/reel-edit turns one raw file into the finished reel in DaVinci Resolve in your D look: clean cut, word-build captions, lockups, cards, camera-first B-roll, audible music, one riser. You grade and export.',
    E'"I want to see" = stop in DaVinci, no export until you say.\nNever more than 10 s with nothing happening on screen.\nCards never all caps. Never a ka-ching sound. Censor f*ck and sh*t in captions.'),
  (6, 'Caption', 'Mac', false,
    E'/caption writes the post caption from the video, in the brand''s voice.',
    E'The hook first. The keyword CTA in the first line when there is a freebie.\nA 5th-grade reading level. A blank line between sentences.'),
  (7, 'Post + learn', 'You', true,
    E'Post, then the numbers and the client''s feedback go back in (/feedback keeps the rules per client).',
    E'')
) as s(sort, title, who, review, how, rules);

-- ── brand creation ────────────────────────────────────────────────────────────────────────────
with p as (select id from processes where slug = 'brand-creation')
insert into process_steps (process_id, sort, title, who, review, how) select p.id, s.sort, s.title, s.who, s.review, s.how from p, (values
  (1, 'Brand kit', 'Mac + you', true, E'/brand-kit builds the kit: colours, fonts, grain, covers, carousels, stories, video frames, thumbnails, in brand.json.'),
  (2, 'Profile', 'Mac', false, E'/profile-optimization writes the Instagram bio, the YouTube description, the My Story and Q&A highlights and the pinned reel scripts.'),
  (3, 'Templates in use', 'You', true, E'The client (or you) makes the first posts from the templates; anything off goes back into the kit.')
) as s(sort, title, who, review, how);

-- ── onboarding ────────────────────────────────────────────────────────────────────────────────
with p as (select id from processes where slug = 'onboarding')
insert into process_steps (process_id, sort, title, who, review, how) select p.id, s.sort, s.title, s.who, s.review, s.how from p, (values
  (1, 'Questionnaire', 'Mac', false, E'The client fills the brand questionnaire at /q/<token> (41 questions, one submission per language).'),
  (2, 'Onboarding call', 'You', false, E'The call, recorded by Fathom; the notes land in the vault.'),
  (3, 'Plan + first content', 'Mac + you', true, E'The plan from the questionnaire and the call, then the brand kit and the first batch of content.')
) as s(sort, title, who, review, how);
