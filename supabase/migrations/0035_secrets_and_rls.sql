-- 0035_secrets_and_rls.sql
--
-- Two jobs, both prerequisites for putting client information in this database:
--
--   1. client_secrets — somewhere to keep a CLIENT's API keys that is not a file on the laptop.
--   2. RLS, in SQL, on every table that is missing it.
--
-- ── 1. WHY ENCRYPTED, AND WHY THE KEY IS NOT IN HERE ─────────────────────────
--
-- Adam asked Alessandro this exact question on 19 Jul 2026: "do you get all of their API keys and
-- just store them on your computer?" — "Never on the computer. In the database, encrypted
-- variables." The value of that answer is only realised if a stolen database is ALSO useless, so
-- the master key lives in the macOS Keychain (SECRETS_MASTER_KEY, see scripts/secrets.mts) and is
-- passed in per call. Nothing in this database can decrypt its own contents. A pg_dump — which
-- 0035 makes us start taking nightly — therefore carries ciphertext only.
--
-- pgp_sym_encrypt returns bytea and salts each call, so the same key encrypted twice gives two
-- different ciphertexts. That rules out equality lookups on the value, which is correct: you look
-- a secret up by name, never by value.
--
-- ── 2. WHY THE RLS BLOCK LOOPS INSTEAD OF LISTING TABLES ─────────────────────
--
-- None of migrations 0001-0025 contains an `enable row level security` line. Those tables have RLS
-- on ONLY because it was switched on by hand in the Supabase dashboard, so the migration ledger has
-- never been the truth about this project's access model. registry_cache (0021) is what that costs:
-- it shipped without RLS and the anon key could read and delete org numbers, revenue and board
-- contact emails through PostgREST until 0026 closed it, five migrations later.
--
-- A hand-written list of ~28 table names would be stale the day someone adds a table. The loop is
-- the point: it enables RLS and revokes anon/authenticated on every table in `public` that does not
-- already have RLS, so running it is both the fix and the audit. It is idempotent — a second run
-- finds nothing to do.
--
-- RLS ON with NO POLICIES is the intended shape for this project. Everything is read server-side
-- through supabaseAdmin (service role, which bypasses RLS); the browser never talks to Supabase
-- directly in this app. Adding a policy would WIDEN access, not fix anything.

create extension if not exists pgcrypto;

-- ── client_secrets ───────────────────────────────────────────────────────────

create table if not exists client_secrets (
  id            uuid primary key default gen_random_uuid(),
  account_id    uuid not null references accounts(id) on delete cascade,
  key_name      text not null,
  -- Ciphertext. NEVER selected into an API response; see lib/client-secrets.ts, which exposes
  -- listSecretNames() returning names only, mirroring email_mailboxes.secret_env's discipline.
  value_encrypted bytea not null,
  note          text,
  created_at    timestamptz not null default now(),
  rotated_at    timestamptz
);

create unique index if not exists client_secrets_account_key_idx
  on client_secrets (account_id, key_name);

-- Write a secret. The master key is an argument, never a stored value.
create or replace function set_client_secret(
  p_account_id uuid, p_key_name text, p_value text, p_master_key text, p_note text default null
) returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $$
declare v_id uuid;
begin
  if p_master_key is null or length(p_master_key) < 16 then
    raise exception 'master key missing or too short';
  end if;
  insert into client_secrets (account_id, key_name, value_encrypted, note)
    values (p_account_id, p_key_name, pgp_sym_encrypt(p_value, p_master_key), p_note)
  on conflict (account_id, key_name) do update
    set value_encrypted = excluded.value_encrypted,
        note            = coalesce(excluded.note, client_secrets.note),
        rotated_at      = now()
  returning id into v_id;
  return v_id;
end;
$$;

-- Read one secret back. Returns null when the row is absent; RAISES when the key is wrong, so a
-- bad master key can never be mistaken for "no such secret".
create or replace function get_client_secret(
  p_account_id uuid, p_key_name text, p_master_key text
) returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare v_cipher bytea;
begin
  select value_encrypted into v_cipher
    from client_secrets where account_id = p_account_id and key_name = p_key_name;
  if v_cipher is null then return null; end if;
  return pgp_sym_decrypt(v_cipher, p_master_key);
end;
$$;

-- security definer functions are callable by anyone unless revoked. These two are the whole
-- decryption surface of the database; only the service role may reach them.
revoke all on function set_client_secret(uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function get_client_secret(uuid, text, text)             from public, anon, authenticated;
grant execute on function set_client_secret(uuid, text, text, text, text) to service_role;
grant execute on function get_client_secret(uuid, text, text)             to service_role;

alter table client_secrets enable row level security;
revoke all on table client_secrets from anon, authenticated;

-- ── RLS backfill across the whole schema ─────────────────────────────────────

do $$
declare
  r record;
  n int := 0;
begin
  for r in
    select c.relname
      from pg_class c
      join pg_namespace ns on ns.oid = c.relnamespace
     where ns.nspname = 'public'
       and c.relkind  = 'r'
       and c.relrowsecurity = false
       -- value_pages (0033) is DELIBERATELY anon-readable: it is the public per-prospect page.
       -- It already has RLS plus an explicit select policy, so it never reaches this loop; the
       -- exclusion is here so that a future `alter table ... disable` cannot be silently undone
       -- into a state where the revoke below breaks the public site.
       and c.relname <> 'value_pages'
  loop
    execute format('alter table public.%I enable row level security', r.relname);
    execute format('revoke all on table public.%I from anon, authenticated', r.relname);
    n := n + 1;
    raise notice 'RLS enabled on %', r.relname;
  end loop;
  raise notice '0035: RLS enabled on % table(s)', n;
end $$;
