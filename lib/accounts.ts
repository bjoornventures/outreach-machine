import { db } from "@/lib/db";
import { fetchAllPages } from "@/lib/supabase";
import type { Account, Deal, RevenueEntry } from "@/lib/tracking-types";

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // strip diacritics (Bjöörn → bjoorn)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "account";
}

/**
 * Every account column EXCEPT the four fat jsonb bundles.
 *
 * `profile_snapshot` (the whole LinkedIn/company scrape), `call_prep`, `interview_catalog` and
 * `potential_breakdown` are together ~10 KB per row and NOTHING list-shaped renders them — the
 * prospect card shows a tick, the sidebar shows a name. But `select("*")` shipped all four to the
 * sidebar on every single navigation (DashProvider refetches /api/accounts on mount), which is
 * exactly the mistake that blew the egress cap on the leads table twice. Lists get this; the
 * detail page reads the full row through getAccount().
 */
const ACCOUNT_LIST_COLUMNS = [
  "id", "kind", "name", "company", "slug", "email", "linkedin_url", "website", "instagram_handle",
  "telegram_channel", "vault_folder", "bjoorn_client_slug", "source", "outreach_lead_id", "status",
  "potential_score", "potential_tier", "marketing_overview", "last_touch_at", "notes", "language",
  "concept", "created_at", "updated_at",
  // The questionnaire link and submission (migration 0048) — the CRM table shows them per row.
  "onboarding_token", "onboarding_link_created_at", "onboarding_submission_id", "onboarding_submitted_at", "onboarding_assets_at", "contact_id",
  // WHEN THE NEXT CALL IS. These were missing, and the omission was invisible in the worst way: the
  // Clientco sales call moved from the 21st to the 31st, the row was updated correctly, and the
  // Prospects board showed no change at all — because the board was never sent the date. Scalars,
  // not bundles; the egress rule this list exists for is about the fat jsonb columns.
  "next_call_at", "next_call_kind", "next_call_confirmed", "last_inbound_at", "last_outbound_at",
  // The portal token, so the sidebar can offer a client their own portal link without a second
  // fetch. It is a scalar and it is already public-by-design (the token IS the authentication),
  // so shipping it to an authenticated dashboard costs nothing.
  "portal_token",
  // Presence flags instead of the bundles themselves.
  "has_profile:profile_snapshot", "has_call_prep:call_prep", "has_interview_catalog:interview_catalog",
].join(",");

/** What a list actually gets back: the slim row plus three presence flags in place of the bundles. */
export type AccountListRow = Omit<Account, "profile_snapshot" | "call_prep" | "interview_catalog" | "potential_breakdown"> & {
  has_profile: boolean;
  has_call_prep: boolean;
  has_interview_catalog: boolean;
};

export async function listAccounts(kind?: string): Promise<AccountListRow[]> {
  // Paginated (see fetchAllPages) — the CRM roster must never be silently partial.
  const rows = await fetchAllPages<Record<string, unknown>>((from, to) => {
    let q = db.from("accounts").select(ACCOUNT_LIST_COLUMNS)
      .order("potential_score", { ascending: false, nullsFirst: false }).range(from, to);
    if (kind === "prospect" || kind === "client") q = q.eq("kind", kind);
    // supabase-js can only infer row types from a literal select string; a built one degrades to
    // GenericStringError[]. ACCOUNT_LIST_COLUMNS is the contract — keep it matching AccountListRow.
    return q as unknown as PromiseLike<{ data: Record<string, unknown>[] | null; error: { message: string } | null }>;
  });
  // The aliases come back as the jsonb value (or null); collapse them to the booleans the UI wants.
  return rows.map((r) => ({
    ...r,
    has_profile: r.has_profile != null,
    has_call_prep: r.has_call_prep != null,
    has_interview_catalog: r.has_interview_catalog != null,
  })) as AccountListRow[];
}

export async function getAccount(id: string): Promise<Account | null> {
  const { data } = await db.from("accounts").select("*").eq("id", id).single();
  return (data as Account) ?? null;
}

export async function getAccountDeals(accountId: string): Promise<Deal[]> {
  const { data } = await db
    .from("deals")
    .select("*")
    .eq("account_id", accountId)
    .order("created_at", { ascending: false });
  return (data ?? []) as Deal[];
}

export async function getAccountRevenue(accountId: string): Promise<RevenueEntry[]> {
  const { data } = await db
    .from("revenue_entries")
    .select("*")
    .eq("account_id", accountId)
    .order("received_on", { ascending: false });
  return (data ?? []) as RevenueEntry[];
}

/** Ensure a unique slug by suffixing -2, -3, … if taken. */
export async function uniqueSlug(base: string): Promise<string> {
  const { data } = await db.from("accounts").select("slug").like("slug", `${base}%`);
  const taken = new Set((data ?? []).map((r: { slug: string }) => r.slug));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 100; i++) {
    if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  }
  return `${base}-${Date.now()}`;
}

export async function touchAccount(id: string): Promise<void> {
  await db.from("accounts").update({ last_touch_at: new Date().toISOString() }).eq("id", id);
}
