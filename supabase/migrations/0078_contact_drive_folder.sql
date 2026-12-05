-- 25 Nov 2026: a person's own Drive folder, for people who are not an account yet.
--   Adam: "move the client story folders from the Desktop into each client's Drive folder and link them on the dashboard".
--   The story gifts for warm people (Anders, Hugo, Rhys, Mattias, Robin, Tage) were made on the Desktop; most of them
--   are only contacts, so the folder (03 - CLIENT SUCCESS/00 - CLIENTS/LEADS/<name>, the canonical tree) is recorded here.
--   A contact with an account uses the account's folder; the ids are copied here so the card reads one place.
alter table contacts add column if not exists drive_folder_id text;
alter table contacts add column if not exists drive_folder_url text;
alter table contacts add column if not exists stories_folder_url text;
