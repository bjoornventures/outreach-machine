-- Allow client-less ("general") to-dos: a to-do can belong to an account or stand alone.
-- Additive/relaxing — existing client-scoped to-dos are unaffected.
alter table todos alter column account_id drop not null;
