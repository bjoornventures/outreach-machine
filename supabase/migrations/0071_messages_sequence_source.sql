-- 14 Nov 2026: two more sources for the messages on a person's record.
--   'sequence'  a message of the outreach sequence that went out (a first message on one platform, a follow-up, the breakdown, a follow-up after
--               the Loom). Until now these were only ticked in value_plan.cadence.done, so the card showed nothing of what the machine had sent
--               and Adam opened the platform to see where a conversation stood. Never an answer to what they wrote (lib/talk isTalkAnswer).
--   'approved'  a draft Adam pressed "Send it" on: the machine sends it through his browser (operator answers lane), no second look.
alter table messages drop constraint if exists messages_source_check;
alter table messages add constraint messages_source_check
  check (source in ('system', 'paste', 'manual', 'worker', 'auto', 'auto-file', 'sequence', 'approved'));
