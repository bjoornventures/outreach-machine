import { route, ok, fail } from "@/lib/api";
import { upsertContact, resolveLinkedIn } from "@/lib/contacts";
import { anchorPlan, materializePlan } from "@/lib/touches";
import type { Contact, ContactTier } from "@/lib/types";

export const runtime = "nodejs";

// GET /api/outreach/contacts was removed on 7 Nov 2026: nothing called it and it timed out on the full contact set.

interface AddContactInput {
  full_name?: string | null;
  company?: string | null;
  email?: string | null;
  linkedin_url?: string | null;
  instagram_handle?: string | null;
  phone?: string | null;
  language?: "sv" | "en" | null;
  tier?: ContactTier | null;
  notes?: string | null;
  /**
   * Carried over from addManualContact() in lib/leads.ts, whose three entry points are still
   * the right ones:
   *   new      — not contacted yet; the cadence anchors from now
   *   messaged — already messaged by hand; anchors from first_message_at so the sequence
   *              picks up where it is instead of restarting and touching them twice
   *   inbound  — they came to us; no outbound sequence is enrolled at all
   */
  entry?: "new" | "messaged" | "inbound";
  first_message_at?: string | null;
}

// POST /api/outreach/contacts — add a manual contact.
export const POST = route(async (req) => {
  const body = (await req.json().catch(() => ({}))) as AddContactInput;
  if (!body.full_name && !body.email && !body.company) {
    return fail("need at least a name, an email or a company", 400);
  }

  const tier: ContactTier = body.tier === "high_value" ? "high_value" : "standard";
  const entry = body.entry ?? "new";

  const { contact } = await upsertContact(
    {
      full_name: body.full_name ?? null,
      company: body.company ?? null,
      email: body.email ?? null,
      linkedin_url: body.linkedin_url ?? null,
      instagram_handle: body.instagram_handle?.replace(/^@/, "") ?? null,
      phone: body.phone ?? null,
      language: body.language ?? null,
      notes: body.notes ?? null,
      tier,
      source: "manual",
      status: entry === "inbound" ? "replied" : "new",
    } as Partial<Contact>,
    // An inbound contact gets no outbound plan — sequencing someone who already reached out
    // is how you talk over them.
    { materialize: entry !== "inbound" }
  );

  if (entry === "messaged" && body.first_message_at) {
    await materializePlan(contact.id, tier);
    await anchorPlan(contact.id, body.first_message_at);
  }

  // Resolve LinkedIn immediately — this is the "the connection is prepared the moment I save
  // the lead" requirement. A failure is recorded on the row, never thrown: the connect touch
  // still exists and surfaces as "find profile" work.
  if (!contact.linkedin_url) {
    try { await resolveLinkedIn(contact.id); } catch { /* linkedin_status is already 'failed' */ }
  }

  const { data } = await (await import("@/lib/db")).db
    .from("contacts").select("*").eq("id", contact.id).single();
  return ok({ ok: true, contact: (data as Contact) ?? contact });
});
