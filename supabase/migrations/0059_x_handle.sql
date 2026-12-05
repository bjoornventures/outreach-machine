-- 0059: X (Twitter) as a channel (30 Oct 2026). Adam: "we should look for their X account as well … being able to
-- send messages on there as well." The handle without @, like tiktok_handle.
alter table contacts add column if not exists x_handle text;
