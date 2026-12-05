-- 18 Nov 2026: every call gets its own page in Adam's Notion (Business → Calls), so he opens Notion and the notes
-- are there: "so I can just open Notion instead of having to go into the dashboard, copy, and put into Notion".
-- This column is the hub's record of which page belongs to which call, so a page is made once and never twice:
--   { "intro": { "page_id": "...", "url": "...", "type": "Intro", "at": "2026-11-19T10:00:00+00:00", "written_at": "..." },
--     "concept": { ... }, "other:2026-11-19": { ... } }
-- The page's text is written once. After that it is his: the hub only moves the date if the call moves.
alter table accounts add column if not exists notion_calls jsonb not null default '{}'::jsonb;
