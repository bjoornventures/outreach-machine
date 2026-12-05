-- 0056: which questionnaire an account's link shows (29 Oct 2026). Adam, about Emil: "only the ones
-- that we need to create the brand assets and set the foundation for the entire brand … he's gonna
-- do it once in English and once in Swedish."
--
--   onboarding_set              full  = the 75-question client onboarding (default)
--                               brand = the brand-only cut in lib/onboarding/questions.ts BRAND_SET
--   onboarding_submitted_langs  languages already submitted. A brand link takes one submission per
--                               language; a full link still takes one submission, full stop.

alter table accounts add column if not exists onboarding_set text not null default 'full'
  check (onboarding_set in ('full', 'brand'));

alter table accounts add column if not exists onboarding_submitted_langs text[] not null default '{}';

update accounts set onboarding_submitted_langs = array[coalesce(language, 'en')]
  where onboarding_submitted_at is not null and onboarding_submitted_langs = '{}';
