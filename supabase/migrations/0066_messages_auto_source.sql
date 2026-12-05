-- 13 Nov 2026: the machine's own answers (plan v2, lib/worker/talk-jobs.ts) are drafted with source 'auto' (words only) or 'auto-file'
-- (the video file goes with them), and the operator's answers lane sends only those. The check below still allowed only the four
-- sources of 0046, so every machine answer failed to save ("violates check constraint messages_source_check": Hugh Marsh's "Detta är
-- helt ointressant för mig" got no answer) and the machine never answered anyone by itself.
alter table messages drop constraint if exists messages_source_check;
alter table messages add constraint messages_source_check
  check (source in ('system', 'paste', 'manual', 'worker', 'auto', 'auto-file'));
