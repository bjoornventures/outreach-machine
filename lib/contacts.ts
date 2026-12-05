// The contact store — CRUD, dedupe and channel resolution for the unified model.
//
// Replaces lib/leads.ts and lib/email-prospects.ts, which were the same module written twice
// against different tables. The interesting part is not the CRUD; it is the two things that
// used to go wrong at the boundaries:
//
//   DEDUPE. A person sourced from LinkedIn and the same person sourced from a Google Maps
//   email scrape produced two independent rows in two different tables, each running its own
//   cadence. Nobody noticed because nothing joined them. upsertContact() resolves on email
//   first, then LinkedIn URL, then company domain + surname, and MERGES rather than inserting.
//
//   SUPPRESSION. email_suppression is keyed on the address, deliberately — it survives the row
//   being deleted and rebuilt. Every write path that touches an email checks it here, so a
//   bounced or unsubscribed address cannot be resurrected by a re-import.

import { db } from "@/lib/db";
import { fetchAllPages } from "@/lib/supabase";
import { materializePlan } from "@/lib/touches";
import { resolveCompany, findDecisionMakers, rankDecisionMaker } from "@/lib/brand-people";
import { findInstagramHandle, instagramHandleFromUrl } from "@/lib/brand-signals";
import type {
  Contact, ContactHold, ContactStatus, ContactTier, EmailStatus,
} from "@/lib/types";

export type NewContact = Partial<Contact> & { full_name?: string | null };

// ─────────────────────────────────────────────────────────────────────────────
// Reads
// ─────────────────────────────────────────────────────────────────────────────

export async function getContact(id: string): Promise<Contact | null> {
  const { data, error } = await db.from("contacts").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as Contact) ?? null;
}

export interface ListContactsOpts {
  tier?: ContactTier;
  status?: ContactStatus | ContactStatus[];
  segment?: string;
  q?: string;
  includeHeld?: boolean;
  limit?: number;
}

export async function listContacts(opts: ListContactsOpts = {}): Promise<Contact[]> {
  // fetchAllPages, not .limit() — PostgREST silently clamps every response to 1000 rows, and
  // a whole-table read that quietly returns 60% of the pipeline is how 16 duplicate leads got
  // created once. See the comment on fetchAllPages in lib/supabase.ts.
  return fetchAllPages<Contact>((from, to) => {
    let q = db.from("contacts").select("*").order("created_at", { ascending: false }).range(from, to);
    if (opts.tier) q = q.eq("tier", opts.tier);
    if (opts.segment) q = q.eq("segment", opts.segment);
    if (opts.status) {
      q = Array.isArray(opts.status) ? q.in("status", opts.status) : q.eq("status", opts.status);
    }
    if (!opts.includeHeld) q = q.is("hold", null);
    if (opts.q) {
      const term = `%${opts.q.replace(/[%_]/g, "")}%`;
      q = q.or(`full_name.ilike.${term},company.ilike.${term},email.ilike.${term}`);
    }
    return q;
  }, { max: opts.limit });
}

// ─────────────────────────────────────────────────────────────────────────────
// Suppression
// ─────────────────────────────────────────────────────────────────────────────

/** Addresses that must never be mailed again, whatever a fresh import claims. */
export async function suppressedEmails(emails: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  const clean = [...new Set(emails.filter(Boolean).map((e) => e.toLowerCase()))];
  for (let i = 0; i < clean.length; i += 200) {
    const { data, error } = await db.from("email_suppression")
      .select("email, reason").in("email", clean.slice(i, i + 200));
    if (error) throw new Error(error.message);
    for (const r of data ?? []) out.add(String(r.email).toLowerCase());
  }
  return out;
}

export async function isSuppressed(email: string | null | undefined): Promise<boolean> {
  if (!email) return false;
  return (await suppressedEmails([email])).has(email.toLowerCase());
}

// ─────────────────────────────────────────────────────────────────────────────
// Dedupe + upsert
// ─────────────────────────────────────────────────────────────────────────────

function normEmail(e: string | null | undefined): string | null {
  const v = e?.trim().toLowerCase();
  return v && v.includes("@") ? v : null;
}

/** Strip tracking params and trailing slashes so two spellings of one profile match. */
export function normLinkedIn(url: string | null | undefined): string | null {
  const v = url?.trim();
  if (!v || !/^https?:\/\//i.test(v) || v.toLowerCase().startsWith("manual:")) return null;
  try {
    const u = new URL(v);
    return `${u.origin}${u.pathname}`.replace(/\/+$/, "").toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Find an existing row for this person, in decreasing order of confidence.
 *
 * Email and LinkedIn URL are identity. Company domain + surname is a HINT and is deliberately
 * the weakest rung — it is how the same founder found twice under two spellings gets merged,
 * but it is only consulted when neither strong key is present on the incoming record.
 */
export async function findExisting(c: NewContact): Promise<Contact | null> {
  const email = normEmail(c.email);
  if (email) {
    const { data } = await db.from("contacts").select("*").ilike("email", email).maybeSingle();
    if (data) return data as Contact;
  }
  const li = normLinkedIn(c.linkedin_url);
  if (li) {
    const { data } = await db.from("contacts").select("*").ilike("linkedin_url", `${li}%`).limit(1);
    if (data?.length) return data[0] as Contact;
  }
  if (!email && !li && c.company_domain && c.last_name) {
    const { data } = await db.from("contacts").select("*")
      .eq("company_domain", c.company_domain).ilike("last_name", c.last_name).limit(1);
    if (data?.length) return data[0] as Contact;
  }
  return null;
}

/** Fill blanks on the existing row; never overwrite something already known. */
function mergePatch(existing: Contact, incoming: NewContact): Partial<Contact> {
  const patch: Record<string, unknown> = {};
  const fillable: (keyof Contact)[] = [
    "full_name", "first_name", "last_name", "title", "headline", "company", "company_domain",
    "org_number", "website", "location", "country", "industry", "sector_group",
    "email", "linkedin_url", "linkedin_username", "instagram_handle", "phone",
    "signals", "registry", "profile_snapshot", "raw",
  ];
  for (const k of fillable) {
    const cur = existing[k];
    const next = incoming[k];
    if ((cur === null || cur === undefined || cur === "") && next !== null && next !== undefined && next !== "") {
      patch[k] = next;
    }
  }
  // A hand-flipped language must survive re-enrichment — that is what 0013's language_locked
  // was added for, and re-enrichment overwriting it was the bug it fixed.
  if (!existing.language_locked && incoming.language && !existing.language) {
    patch.language = incoming.language;
  }
  // Channel statuses only ever ratchet forward: finding an email again shouldn't downgrade a
  // 'valid' back to 'found'.
  if (incoming.email && existing.email_status === "unknown") patch.email_status = incoming.email_status ?? "found";
  if (incoming.linkedin_url && existing.linkedin_status === "none") patch.linkedin_status = "resolved";
  if (incoming.instagram_handle && existing.instagram_status === "none") patch.instagram_status = "found";
  if (incoming.phone && existing.phone_status === "none") patch.phone_status = "found";
  return patch as Partial<Contact>;
}

export interface UpsertResult { contact: Contact; created: boolean; merged: boolean }

/**
 * Insert a contact, or merge into the one that already represents this person.
 *
 * Suppressed addresses are accepted but land inert: status 'unsubscribed', permanently held,
 * and no plan is materialised, so no email touch can ever be created for them to be clicked.
 */
export async function upsertContact(
  incoming: NewContact,
  opts: { materialize?: boolean } = {}
): Promise<UpsertResult> {
  const email = normEmail(incoming.email);
  const suppressed = email ? await isSuppressed(email) : false;

  const existing = await findExisting(incoming);
  if (existing) {
    const patch = mergePatch(existing, incoming);
    if (!Object.keys(patch).length) return { contact: existing, created: false, merged: false };
    const { data, error } = await db.from("contacts")
      .update(patch).eq("id", existing.id).select("*").single();
    if (error) throw new Error(`upsertContact merge: ${error.message}`);
    return { contact: data as Contact, created: false, merged: true };
  }

  const row = {
    ...incoming,
    email,
    linkedin_url: incoming.linkedin_url ?? null,
    tier: incoming.tier ?? "standard",
    segment: incoming.segment ?? "brand",
    source: incoming.source ?? "manual",
    email_status: (suppressed ? "unsub" : incoming.email_status ?? (email ? "found" : "unknown")) as EmailStatus,
    linkedin_status: incoming.linkedin_url ? "resolved" : "none",
    instagram_status: incoming.instagram_handle ? "found" : "none",
    phone_status: incoming.phone ? "found" : "none",
    status: (suppressed ? "unsubscribed" : incoming.status ?? "new") as ContactStatus,
    hold: (suppressed ? "paused" : incoming.hold ?? null) as ContactHold | null,
    hold_note: suppressed ? "suppressed address — never mail" : incoming.hold_note ?? null,
  };

  const { data, error } = await db.from("contacts").insert(row).select("*").single();
  if (error) throw new Error(`upsertContact insert: ${error.message}`);
  const contact = data as Contact;

  // Suppressed contacts get no plan at all. Materialising one would create a pending email
  // touch that someone could later click — the check has to happen BEFORE the plan exists,
  // not as a guard at send time.
  if (opts.materialize !== false && !suppressed) {
    await materializePlan(contact.id, contact.tier);
  }
  return { contact, created: true, merged: false };
}

export async function updateContact(id: string, patch: Partial<Contact>): Promise<Contact> {
  const { data, error } = await db.from("contacts").update(patch).eq("id", id).select("*").single();
  if (error) throw new Error(`updateContact: ${error.message}`);
  return data as Contact;
}

// ─────────────────────────────────────────────────────────────────────────────
// Channel resolution
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Resolve a contact's LinkedIn profile URL. Called ON SAVE, for every contact.
 *
 * This is the "prepare the connection the moment I get the lead" requirement: by the time the
 * connect touch comes due on day 5, the URL is already sitting on the row and the card is a
 * single click. Resolving it lazily at day 5 would mean an Apify round-trip standing between
 * Adam and the thing he is trying to do.
 *
 * A failure is recorded as `linkedin_status = 'failed'`, NOT swallowed. The connect touch still
 * exists and still surfaces, rendering a "find the profile" prompt — work that needs a human,
 * rather than a step that quietly disappeared from the sequence.
 */
export async function resolveLinkedIn(contactId: string): Promise<{ url: string | null; ok: boolean }> {
  const c = await getContact(contactId);
  if (!c) throw new Error("resolveLinkedIn: no such contact");
  if (c.linkedin_url) return { url: c.linkedin_url, ok: true };
  if (!c.company && !c.company_domain) {
    await updateContact(contactId, { linkedin_status: "failed" });
    return { url: null, ok: false };
  }

  await updateContact(contactId, { linkedin_status: "searching" });
  try {
    const company = await resolveCompany(c.company ?? "", c.company_domain ?? null);
    if (!company?.linkedinUrl) {
      await updateContact(contactId, { linkedin_status: "failed" });
      return { url: null, ok: false };
    }
    const people = await findDecisionMakers({ companyUrls: [company.linkedinUrl], perCompany: 3 });
    // Prefer the person we already have a name for; otherwise the best-ranked decision-maker.
    const surname = c.last_name?.toLowerCase();
    const match = surname
      ? people.find((p) => p.lastName?.toLowerCase() === surname)
      : [...people].sort((a, b) => rankDecisionMaker(b) - rankDecisionMaker(a))[0];

    if (!match?.profileUrl) {
      await updateContact(contactId, { linkedin_status: "failed" });
      return { url: null, ok: false };
    }
    await updateContact(contactId, {
      linkedin_url: match.profileUrl,
      linkedin_status: "resolved",
      // Only fill identity fields we don't already have — never overwrite Adam's own entry.
      full_name: c.full_name ?? match.name,
      first_name: c.first_name ?? match.firstName,
      last_name: c.last_name ?? match.lastName,
      title: c.title ?? match.title,
      email: c.email ?? match.email,
      email_status: c.email ? c.email_status : (match.emailStatus as EmailStatus) ?? "found",
    });
    return { url: match.profileUrl, ok: true };
  } catch (e) {
    await updateContact(contactId, { linkedin_status: "failed" });
    throw e;
  }
}

/**
 * Resolve an Instagram handle. Called LAZILY, only when the Instagram touch comes due.
 *
 * Deliberately not done on save. Instagram is the last step of the cadence (~day 14) and only
 * reached by people who ignored everything before it, so resolving every contact's handle up
 * front would pay Apify for a channel most contacts never get to. The free homepage fetch in
 * findInstagramHandle() is tried first and usually enough.
 */
export async function resolveInstagram(contactId: string): Promise<{ handle: string | null; ok: boolean }> {
  const c = await getContact(contactId);
  if (!c) throw new Error("resolveInstagram: no such contact");
  if (c.instagram_handle) return { handle: c.instagram_handle, ok: true };

  await updateContact(contactId, { instagram_status: "searching" });
  try {
    const fromWebsite = c.website ? await findInstagramHandle(c.website) : null;
    const handle = fromWebsite ?? instagramHandleFromUrl(c.website);
    if (!handle) {
      await updateContact(contactId, { instagram_status: "failed" });
      return { handle: null, ok: false };
    }
    await updateContact(contactId, { instagram_handle: handle, instagram_status: "found" });
    return { handle, ok: true };
  } catch {
    await updateContact(contactId, { instagram_status: "failed" });
    return { handle: null, ok: false };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Outcomes
// ─────────────────────────────────────────────────────────────────────────────

export async function markReplied(
  contactId: string,
  opts: { intent?: Contact["reply_intent"]; body?: string | null; snippet?: string | null } = {}
): Promise<void> {
  await updateContact(contactId, {
    status: "replied",
    replied_at: new Date().toISOString(),
    last_inbound_at: new Date().toISOString(),
    reply_intent: opts.intent ?? null,
    reply_body: opts.body ?? null,
    last_reply_snippet: opts.snippet ?? null,
  });
}

export async function markBooked(contactId: string): Promise<void> {
  await updateContact(contactId, { status: "booked", booked_at: new Date().toISOString() });
}

/** Promote to the high-value lane. Materialises the high-value plan alongside the standard one. */
/**
 * Move a contact into the high-value lane.
 *
 * The standard plan's outstanding steps are CANCELLED, not left running. Promoting used to
 * materialise the high-value plan alongside the standard one and leave both live: sixteen
 * touches, two auto email lanes, two connect requests, two Instagram DMs — the same person
 * worked twice for the same job, and counted twice in a funnel whose whole contract is that
 * every number is a count of people.
 *
 * Completed steps are left alone: they are what actually happened, and the high-value plan is
 * a different cadence, not a rewind.
 */
export async function promoteToHighValue(contactId: string): Promise<Contact> {
  const c = await updateContact(contactId, { tier: "high_value" });

  const { error } = await db.from("touches").update({
    status: "skipped",
    outcome: "superseded",
    note: "superseded by the high-value cadence",
    completed_at: new Date().toISOString(),
    due_at: null,
  }).eq("contact_id", contactId).eq("sequence_key", "standard").in("status", ["pending", "claimed"]);
  if (error) throw new Error(`promoteToHighValue: ${error.message}`);

  await materializePlan(contactId, "high_value");
  return c;
}
