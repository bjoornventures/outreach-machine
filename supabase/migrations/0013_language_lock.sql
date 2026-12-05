-- 0013 — stop the DM language from freezing wrong.
--
-- The DM language was written ONCE, at score/generate time, from whatever location data happened to
-- exist at that instant. A lead scored before enrichment locked in the hardcoded "en" default, and
-- when enrichment later returned countryCode 'SE' nothing ever revisited it. Audit on 2026-08-16
-- found 22 Swedes (Stockholm, Gothenburg, Malmö — 4 of them already replied) sitting on an English
-- DM, plus 1 Norwegian on a Swedish one. Their follow-ups and the 8-step Loom sequence read the same
-- flag, so every later touch stayed wrong too.
--
-- The language is now recomputed from the profile on every enrichment refresh. This column marks the
-- leads Adam has deliberately flipped by hand, so the recompute leaves those alone.

alter table leads add column if not exists language_locked boolean not null default false;

-- Leads whose DM has already gone out in a language Adam chose by hand keep that choice.
comment on column leads.language_locked is
  'Adam flipped leads.language manually — auto-recompute from profile location must not override it.';
