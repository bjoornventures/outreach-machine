-- 0038_agency_assets.sql — not every asset belongs to a client.
--
-- `_shared-assets/` is 3.5 GB of music and 93 MB of sound effects that Adam uses across every
-- client's edits. 0036 made client_assets.account_id NOT NULL, which would have forced that library
-- to be filed under whichever account was least wrong — most likely his own internal one, where it
-- would then show up on the Bjoorn Ventures assets screen as if it were that client's material.
--
-- NULL now means exactly one thing: agency-wide. Alessandro's equivalent is the shared B-roll
-- library his editors browse by category — "if my editors want to make a video, they can just click
-- on business events and they can get all B-Rolls" — which is not any single client's property.

alter table client_assets alter column account_id drop not null;

-- The (account_id, checksum) unique index does not constrain agency rows: in Postgres, NULL is
-- never equal to NULL, so every agency-wide asset would be "unique" no matter how many times it is
-- imported. This second index is what actually makes the uploader idempotent for them.
create unique index if not exists client_assets_agency_checksum_idx
  on client_assets (checksum) where account_id is null and checksum is not null;
