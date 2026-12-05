// Promoting a contact into the CRM when a call gets booked.
//
// This is the seam between outreach and delivery. Before the unification there were two
// promotion paths that did the same job differently: lib/import-outreach.ts joined LinkedIn
// leads on a real FK, while lib/email-accounts.ts string-matched on the email address because
// the FK could not hold an email_prospects id. `accounts.contact_id` replaces both.
//
// The rule that matters and cost 514 spurious accounts (and 514 vault folders) once: an ACCOUNT
// IS EARNED BY BOOKING A CALL. Being interested, replying, even asking for pricing is not
// enough. Everything before that stays a contact.

import { db } from "@/lib/db";
import { slugify, uniqueSlug } from "@/lib/accounts";
import type { Contact } from "@/lib/types";

export interface PromoteResult { accountId: string | null; created: boolean; reason?: string }

/** Statuses a prospect row may be moved forward FROM. A client row is never touched. */
const MOVABLE = ["new", "value_given", "call_booked", "discovery_done", "sales_call_booked", "no_show"];

export async function ensureAccountForContact(
  contact: Contact, opts: { callAt?: string | null } = {}
): Promise<PromoteResult> {
  // Already promoted — this is the FK the two old paths never had.
  const { data: linked } = await db.from("accounts")
    .select("id, kind, status").eq("contact_id", contact.id).maybeSingle();

  const startTime = opts.callAt ?? null;

  if (linked) {
    const patch: Record<string, unknown> = {};
    if (linked.kind !== "client" && MOVABLE.includes(linked.status) && linked.status !== "call_booked") {
      patch.status = "call_booked";
    }
    if (startTime) {
      patch.next_call_at = startTime;
      patch.next_call_kind = "discovery";
      // They picked the slot, so it is confirmed — not an invite Adam pushed at them.
      patch.next_call_confirmed = true;
    }
    if (Object.keys(patch).length) await db.from("accounts").update(patch).eq("id", linked.id);
    return { accountId: linked.id, created: false };
  }

  // Fall back to matching an account that predates contact_id, so a person Adam already has
  // in the CRM doesn't get a duplicate row.
  const email = contact.email?.trim().toLowerCase() ?? null;
  if (email) {
    const { data: byEmail } = await db.from("accounts")
      .select("id").ilike("email", email).maybeSingle();
    if (byEmail) {
      await db.from("accounts").update({
        contact_id: contact.id,
        ...(startTime ? { next_call_at: startTime, next_call_kind: "discovery", next_call_confirmed: true } : {}),
      }).eq("id", byEmail.id);
      return { accountId: byEmail.id, created: false };
    }
  }

  const name = contact.full_name?.trim() || contact.company?.trim() || email || "Unnamed";
  const row: Record<string, unknown> = {
    kind: "prospect",
    name,
    company: contact.company ?? null,
    slug: await uniqueSlug(slugify(name)),
    email,
    website: contact.website ?? (contact.company_domain ? `https://${contact.company_domain}` : null),
    linkedin_url: contact.linkedin_url ?? null,
    instagram_handle: contact.instagram_handle ?? null,
    source: "outreach",
    status: "call_booked",
    language: contact.language ?? null,
    contact_id: contact.id,
    potential_score: contact.score ?? null,
    potential_tier: contact.score_tier ?? null,
    notes: contact.title ?? null,
    // Carry everything sourcing and scoring already paid for, so call prep and the concept
    // page don't start from a blank page.
    profile_snapshot: contact.profile_snapshot || contact.signals || contact.registry
      ? {
          ...((contact.profile_snapshot as Record<string, unknown>) ?? {}),
          signals: contact.signals ?? null,
          registry: contact.registry ?? null,
          industry: contact.industry ?? null,
        }
      : null,
    ...(startTime ? { next_call_at: startTime, next_call_kind: "discovery", next_call_confirmed: true } : {}),
  };

  const { data, error } = await db.from("accounts").insert(row).select("id").single();
  if (error) return { accountId: null, created: false, reason: error.message };
  return { accountId: (data as { id: string }).id, created: true };
}
