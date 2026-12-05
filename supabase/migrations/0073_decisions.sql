-- 14 Nov 2026: the decisions that are Adam's, asked on Today instead of in a chat (Adam: "I don't want to have chats like this on and off all the
-- time … if you need to ask me questions, tell me … it needs to be super easy in the dashboard to actually do it"). Whoever needs his call (a
-- session, the hourly health check) writes one row: the question, the facts behind it, the choices and the one it would pick. He presses a choice
-- on Today. The asker reads the answer, acts on it and stamps applied_at with what it did, which Today shows for a day.
create table if not exists decisions (
  key text primary key,                    -- stable name, so the same question is never asked twice ('sv-floor')
  question text not null,
  why text,                                -- the facts, short
  options jsonb not null default '[]',     -- [{ "key": "1msek", "label": "1 MSEK", "what": "about 21 people come back" }]
  recommended text,                        -- the option key the asker would pick
  answer text,                             -- the option key he pressed
  note text,                               -- anything he typed with it
  asked_at timestamptz not null default now(),
  answered_at timestamptz,
  applied_at timestamptz,                  -- the asker acted on the answer
  applied_note text                        -- what it did, in plain words
);
alter table decisions enable row level security;
revoke all on table decisions from anon, authenticated;
