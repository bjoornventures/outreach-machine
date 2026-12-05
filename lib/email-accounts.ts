// Booked email prospect → a row on the top-level Prospects tab.
//
// A booked call is what earns someone an account: meetings, todos, KB entries, call prep and the
// concept build all key on account_id, so until the account exists none of that can attach to them.
// The LinkedIn half already does this (lib/import-outreach.ts). This is the email half — without it
// an email prospect who booked a call only ever showed up inside the Email section, which is the
// opposite of having everyone in one place.
//
// Idempotent on EMAIL, not on a foreign key: accounts.outreach_lead_id is `references leads(id)` so
// it can't hold an email_prospects id, and email is the same join key lib/account-calls.ts already
// uses to hang Cal.com bookings on accounts. One account per address, no DDL needed.

import { supabaseAdmin } from "./supabase";
import { slugify, uniqueSlug } from "./accounts";
import type { AccountStatus } from "./tracking-types";
import type { EmailProspect } from "./email-types";

const db = supabaseAdmin;

// Same rule as lib/account-calls.ts: never drag someone Adam has already decided about — a partner,
// a not-a-fit, a won deal, a client — back into "call booked".
const MOVABLE: AccountStatus[] = ["new", "value_given", "call_booked", "discovery_done", "sales_call_booked", "no_show", "on_hold"];

interface AccountRow { id: string; kind: string; status: AccountStatus; next_call_at: string | null; email: string | null }
export type AccountsByEmail = Map<string, AccountRow>;

/**
 * The whole account roster keyed by lowercased email. Loaded in one query and matched in JS rather
 * than filtered per-prospect: PostgREST's `ilike` treats `_` as a single-character wildcard, and `_`
 * is perfectly legal in an email address — `a_b@x.com` would happily match `axb@x.com` and hang a
 * booking on the wrong account. Same one-read-then-match shape lib/account-calls.ts uses.
 */
export async function loadAccountsByEmail(): Promise<AccountsByEmail> {
  const { data } = await db.from("accounts").select("id, kind, status, next_call_at, email");
  const map: AccountsByEmail = new Map();
  for (const a of (data ?? []) as AccountRow[]) {
    if (a.email) map.set(a.email.trim().toLowerCase(), a);
  }
  return map;
}

export interface EnsureResult { accountId: string | null; created: boolean }

/**
 * Make sure a booked email prospect has an account, and that it's sitting at "Discovery booked"
 * with the call time on it. Safe to call repeatedly — the daily run does.
 */
export async function ensureAccountForProspect(p: EmailProspect, roster?: AccountsByEmail): Promise<EnsureResult> {
  const email = (p.email || "").trim().toLowerCase();
  if (!email) return { accountId: null, created: false };

  const byEmail = roster ?? (await loadAccountsByEmail());
  const existing = byEmail.get(email);
  const startTime = p.booked_at_time ?? null;

  if (existing) {
    const patch: Record<string, unknown> = {};
    // Only ever move a prospect forward, and never touch a client row.
    if (existing.kind !== "client" && MOVABLE.includes(existing.status) && existing.status !== "call_booked") {
      patch.status = "call_booked";
    }
    if (startTime && existing.next_call_at !== startTime) {
      patch.next_call_at = startTime;
      patch.next_call_kind = "discovery";
      // They picked the slot themselves — that's an acceptance, not an invite Adam pushed.
      patch.next_call_confirmed = true;
    }
    if (Object.keys(patch).length) await db.from("accounts").update(patch).eq("id", existing.id);
    return { accountId: existing.id, created: false };
  }

  const name = p.full_name?.trim() || p.company?.trim() || email;
  const row: Record<string, unknown> = {
    kind: "prospect",
    name,
    company: p.company ?? null,
    slug: await uniqueSlug(slugify(name)),
    email,
    website: p.website ?? (p.company_domain ? `https://${p.company_domain}` : null),
    linkedin_url: p.linkedin_url ?? null,
    instagram_handle: p.instagram_handle ?? null,
    source: "outreach",
    status: "call_booked",
    language: p.language ?? null,
    potential_score: p.score ?? null,
    potential_tier: p.tier ?? null,
    notes: p.title ?? null,
    // Everything sourcing/scoring already paid for, so call prep and the concept aren't starting cold.
    profile_snapshot:
      p.raw || p.signals || p.registry
        ? { ...(p.raw ?? {}), signals: p.signals ?? null, registry: p.registry ?? null, industry: p.industry ?? null }
        : null,
  };
  if (startTime) {
    row.next_call_at = startTime;
    row.next_call_kind = "discovery";
    row.next_call_confirmed = true;
  }

  const { data: inserted, error } = await db.from("accounts").insert(row).select("id, kind, status, next_call_at, email").single();
  if (error || !inserted) return { accountId: null, created: false };
  const acc = inserted as AccountRow;
  byEmail.set(email, acc); // keep a caller's roster honest for the rest of its loop
  return { accountId: acc.id, created: true };
}

export interface EnsureAccountsResult { checked: number; created: number; names: string[]; error?: string }

/** Every booked email prospect gets an account. Covers historical bookings too, not just new ones. */
export async function ensureAccountsForBookedProspects(): Promise<EnsureAccountsResult> {
  const { data, error } = await db
    .from("email_prospects")
    .select("*")
    .eq("status", "booked")
    .order("booked_at", { ascending: false })
    .limit(200);
  if (error) return { checked: 0, created: 0, names: [], error: error.message };

  const rows = (data ?? []) as EmailProspect[];
  const roster = await loadAccountsByEmail();
  const names: string[] = [];
  for (const p of rows) {
    const r = await ensureAccountForProspect(p, roster);
    if (r.created) names.push(p.full_name || p.email);
  }
  return { checked: rows.length, created: names.length, names };
}
