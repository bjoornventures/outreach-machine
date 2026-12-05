// Types for the live client record (migration 0028).
//
// These belong on `Account` in lib/tracking-types.ts and will move there when that file is next
// touched — it is owned by another workstream right now, so they live here and are imported. Every
// consumer should import from here; nothing casts `accounts` rows by hand.

/** How often the retainer is charged. Mirrors the CHECK on accounts.retainer_interval. */
export type RetainerInterval = "monthly" | "one_off" | "quarterly";

/** Adam's traffic light on the relationship. Mirrors the CHECK on accounts.health. */
export type AccountHealth = "green" | "amber" | "red";

/**
 * Free-shape by design — a column per network would need a migration every time a client turns up
 * somewhere new. Keys are handles or URLs as given; consumers read by key.
 */
export interface AccountSocials {
  instagram?: string;
  tiktok?: string;
  youtube?: string;
  linkedin?: string;
  facebook?: string;
  x?: string;
  [k: string]: string | undefined;
}

/** Brand kit facts — the columns currently stranded in content-dashboard's `clients` table. */
export interface AccountBrand {
  colors?: string[];
  fonts?: string[];
  logo_url?: string;
  [k: string]: unknown;
}

/** The 0028 columns, as they come back from a `select *` on `accounts`. */
export interface ClientRecordFields {
  retainer_amount: number | null;
  retainer_currency: string | null;
  retainer_interval: RetainerInterval | null;
  whatsapp: string | null;
  phone: string | null;
  socials: AccountSocials | null;
  drive_folder_id: string | null;
  drive_folder_url: string | null;
  portal_token: string | null;
  brand: AccountBrand | null;
  health: AccountHealth | null;
  last_meeting_at: string | null;
  next_milestone: string | null;
  provisioned_at: string | null;
}

/**
 * What a processed meeting is allowed to change on the record.
 *
 * A strict subset of ClientRecordFields: nothing infrastructural (portal_token, drive_folder_id,
 * provisioned_at) can ever be proposed by a model — those are facts about what the system did, not
 * about what was said on a call, and a hallucinated Drive id would silently point every generator
 * at the wrong folder.
 */
export interface MeetingRecordUpdates {
  retainer_amount?: number | null;
  retainer_currency?: string | null;
  retainer_interval?: RetainerInterval | null;
  whatsapp?: string | null;
  phone?: string | null;
  socials?: AccountSocials | null;
  next_milestone?: string | null;
  health?: AccountHealth | null;
}

/** Per-step outcome of provisioning, so the UI can say what actually happened. */
export type ProvisionStepStatus =
  | "created"      // did the work this run
  | "existing"     // was already there — the idempotent path
  | "skipped"      // deliberately not attempted (e.g. no Drive credentials)
  | `failed: ${string}`;

export interface ProvisionResult {
  ok: boolean;
  steps: Record<string, string>;
  error?: string;
}
