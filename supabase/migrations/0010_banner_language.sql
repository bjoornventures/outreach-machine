-- 0010 — split banner language from DM language.
--
-- `leads.language` keeps its meaning: the DM language, decided by the prospect's profile LOCATION.
-- The banner and profile rewrite now follow the language the prospect actually WRITES in, detected
-- from their posts/about (lib/copy.ts:languageFromPosts) — the banner sits on their profile in front
-- of their own audience, so it has to match the feed it lives in. A Swede who posts in English gets
-- an English banner and a Swedish DM.
--
-- This column is the MANUAL OVERRIDE only. Null (the normal case) means "auto-detect".

alter table leads add column if not exists banner_language text
  check (banner_language in ('sv', 'en'));

comment on column leads.banner_language is
  'Manual override for banner + profile-rewrite language. Null = auto-detect from their posts.';
