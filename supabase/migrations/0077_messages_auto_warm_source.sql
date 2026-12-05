-- 24 Nov 2026: one more source for the messages on a person's record.
--   'auto-warm'  an answer the reply writer wrote freely (not one of the fixed kinds) that is not Adam's alone: no price, no open deal, no client,
--                no promise only he can keep. The operator's answers lane sends it after the second look and the conversation check, ten minutes
--                after it was written (Adam: "I thought I told you to start answering people … they have just piled up in the dashboard").
--                Until now such an answer was source 'worker' and waited for his press.
alter table messages drop constraint if exists messages_source_check;
alter table messages add constraint messages_source_check
  check (source in ('system', 'paste', 'manual', 'worker', 'auto', 'auto-file', 'auto-warm', 'sequence', 'approved'));
