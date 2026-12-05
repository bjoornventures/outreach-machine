// A client's API keys, kept somewhere other than a file on the laptop.
//
// Adam asked Alessandro this directly on 19 Jul 2026 — "do you get all of their API keys and just
// store them on your computer?" — and the answer was "Never on the computer. In the database,
// encrypted variables." This is that, and the reason it is worth the ceremony is what an API key
// is to the person who handed it over: "imagine somebody uses Stripe to connect payments — through
// the key, maybe I can read their Stripe data without having to log into their account. So it's
// like a secret backdoor password."
//
// ── THE THREE RULES THIS FILE ENFORCES ───────────────────────────────────────
//
// 1. THE DATABASE CANNOT DECRYPT ITSELF. The master key is never a column, never a default, never
//    a Postgres setting. It comes from the macOS Keychain via SECRETS_MASTER_KEY (scripts/
//    secrets.mts) and is passed as an argument on every call. So the nightly pg_dump that now
//    leaves this machine carries ciphertext and nothing else.
//
// 2. VALUES NEVER LEAVE THE SERVER BY ACCIDENT. `listSecrets` returns NAMES. Reading a value takes
//    an explicit `getSecret` for one named key, which is the shape that makes an accidental
//    `select *` into an API response impossible. Same discipline as email_mailboxes.secret_env,
//    which stores the NAME of the env var holding an SMTP password and never the password.
//
// 3. A WRONG KEY IS LOUD. pgp_sym_decrypt raises on a bad key; we let it. Returning null there
//    would make "the master key is wrong" indistinguishable from "no such secret", and the second
//    is the one someone would act on.

import { supabaseAdmin } from "@/lib/supabase";

export type ClientSecret = {
  id: string;
  account_id: string;
  key_name: string;
  note: string | null;
  created_at: string;
  rotated_at: string | null;
};

/** Never selected: value_encrypted. This projection IS the safety property, so keep it explicit. */
const SECRET_COLUMNS = "id, account_id, key_name, note, created_at, rotated_at";

function masterKey(): string {
  const key = process.env.SECRETS_MASTER_KEY;
  if (!key || key.length < 16) {
    throw new Error(
      "SECRETS_MASTER_KEY is missing or too short. It lives in the macOS Keychain — " +
        "run `npx tsx scripts/secrets.mts load` to regenerate .env.local."
    );
  }
  return key;
}

export function secretsConfigured(): boolean {
  return Boolean(process.env.SECRETS_MASTER_KEY && process.env.SECRETS_MASTER_KEY.length >= 16);
}

/** Every secret an account has, by NAME. Safe to render in a UI; safe to log. */
export async function listSecrets(accountId: string): Promise<ClientSecret[]> {
  const { data, error } = await supabaseAdmin
    .from("client_secrets")
    .select(SECRET_COLUMNS)
    .eq("account_id", accountId)
    .order("key_name");
  if (error) throw new Error(`listSecrets: ${error.message}`);
  return (data ?? []) as unknown as ClientSecret[];
}

/**
 * One secret's plaintext. Server-side only, and the caller should hand it straight to whatever
 * needs it rather than parking it in a variable that ends up in a log line or an error message.
 * Returns null when the secret does not exist; THROWS when the master key is wrong.
 */
export async function getSecret(accountId: string, keyName: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin.rpc("get_client_secret", {
    p_account_id: accountId,
    p_key_name: keyName,
    p_master_key: masterKey(),
  });
  if (error) throw new Error(`getSecret(${keyName}): ${error.message}`);
  return (data as string | null) ?? null;
}

/** Store or rotate one secret. Upserts on (account_id, key_name) and stamps rotated_at on replace. */
export async function setSecret(
  accountId: string,
  keyName: string,
  value: string,
  note?: string
): Promise<string> {
  if (!value) throw new Error("setSecret: refusing to store an empty value");
  const { data, error } = await supabaseAdmin.rpc("set_client_secret", {
    p_account_id: accountId,
    p_key_name: keyName,
    p_value: value,
    p_master_key: masterKey(),
    p_note: note ?? null,
  });
  if (error) throw new Error(`setSecret(${keyName}): ${error.message}`);
  return data as string;
}

export async function deleteSecret(accountId: string, keyName: string): Promise<void> {
  const { error } = await supabaseAdmin
    .from("client_secrets")
    .delete()
    .eq("account_id", accountId)
    .eq("key_name", keyName);
  if (error) throw new Error(`deleteSecret(${keyName}): ${error.message}`);
}
