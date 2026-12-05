-- 14 Nov 2026: "Send it" on a follow-up card. Adam approves the words and the machine sends them through his browser (operator answers lane), so a
-- card can be 'queued' (approved, on its way) between 'todo' and 'sent'. message_id = the approved draft in `messages` that carries it: when that
-- message goes out (lib/talk answerSent) the card turns to sent by itself.
alter table loom_followups add column if not exists message_id uuid;
alter table loom_followups drop constraint if exists loom_followups_status_check;
alter table loom_followups add constraint loom_followups_status_check check (status in ('todo', 'queued', 'sent', 'skipped'));
create index if not exists loom_followups_message on loom_followups(message_id) where message_id is not null;
