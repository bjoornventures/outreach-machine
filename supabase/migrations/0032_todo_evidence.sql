-- 0032_todo_evidence.sql — a to-do can be closed by EVIDENCE, not only by Adam ticking a box.
--
-- THE COMPLAINT THIS ANSWERS: "the to-do list is not getting updated. It's not working
-- automatically. I have already followed up with Erik... we have already scheduled Tuesday."
-- The board still said to email him and to book the call. Both had happened. Both facts were
-- already IN this database — accounts.email is person-e49af@example.com, and the Google Calendar
-- sync had written next_call_at = Tue 8 Sep 10:00, accepted — and nothing read them.
--
-- Alessandro's version of the same point, 57:14: "you need, in your database, your client names
-- and all emails that they're using to have calls with you. Then from there, you can do an
-- extraction of to-dos." The emails are the join key. This migration is what lets a to-do be
-- matched against them.
--
-- ── why `kind` ───────────────────────────────────────────────────────────────────────────────
-- Evidence is only meaningful against an intent. "Email Dean a scheduling link" is closed by an
-- outbound email; "Build a tailored concept" is closed by nothing observable and must never be
-- auto-closed. So each to-do says what KIND of act would satisfy it, and only the observable
-- kinds are ever resolved automatically.
alter table todos add column if not exists kind text
  check (kind in ('email', 'call', 'message', 'other'));

-- Who closed it, and what proved it. A row that closed itself has to be able to say why, or the
-- first wrong auto-close destroys trust in every other one.
alter table todos add column if not exists closed_by text
  check (closed_by in ('adam', 'auto', 'dismissed'));
alter table todos add column if not exists evidence text;
alter table todos add column if not exists evidence_at timestamptz;

-- ── dismissal is not completion ──────────────────────────────────────────────────────────────
-- "69 replies unanswered" was a standing accusation. Adam: "if I don't answer to a reply, there's
-- a reason for it — they were not qualified." Not replying is a DECISION, and a board that cannot
-- record a decision keeps billing you for it forever. Dismissed work is out of the counts and
-- keeps the reason, so the pattern stays readable later.
alter table todos add column if not exists dismissed_reason text;

create index if not exists todos_kind_open_idx on todos (kind, state) where state <> 'done';
