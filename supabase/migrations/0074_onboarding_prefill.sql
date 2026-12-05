-- Answers a client already gave before the sale (messages, the calls), keyed by question id.
-- The questionnaire leaves those questions out, and the submit route folds the answers back in, so
-- nobody is asked the same thing twice and the brand documents still get everything.
alter table accounts add column if not exists onboarding_prefill jsonb not null default '{}'::jsonb;
