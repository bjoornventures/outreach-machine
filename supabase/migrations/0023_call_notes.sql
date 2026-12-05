-- Live notes taken DURING a call, next to the plan, instead of in a paper notebook.
--
-- The plan (accounts.call_prep) is what Adam walks in with; this is what comes out. They're separate
-- columns on purpose: regenerating the plan must never wipe what was said on a call, and a prospect
-- has several calls against one evolving plan (discovery, then the close).
--
-- Shape: [{ id, title, started_at, ended_at, notes: {phaseKey: text}, asked: [phaseKey:index],
--           vault_path }]. Newest last. Detail-page only — never in ACCOUNT_LIST_COLUMNS.

alter table accounts add column if not exists call_notes jsonb not null default '[]'::jsonb;
