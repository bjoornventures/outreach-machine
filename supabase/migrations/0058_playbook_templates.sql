-- 0058: exact-words templates per step (30 Oct 2026). Adam: "literally look at my three messages I had for the
-- LinkedIn outreach and basically replicate them". A template is used word for word ({name}, {video}, {link}, {cta});
-- a step without one is written by Claude from its purpose.
--   templates  { sv: string, en: string }   (message: the first message)
-- Follow-up templates live in playbook.sequence[i].sv / .en.
alter table playbook add column if not exists templates jsonb not null default '{}'::jsonb;
