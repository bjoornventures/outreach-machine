// The person behind an account. Prospects added by hand had no `contacts` row, so the conversation
// log (notes, pasted WhatsApp/LinkedIn threads, reminders, the timeline) had nowhere to live for
// them. This creates or finds that row and links it, once, in both directions.

import { db } from "@/lib/db";
import { upsertContact, type NewContact } from "@/lib/contacts";
import type { Account } from "@/lib/tracking-types";

type Minimal = Pick<Account, "id" | "name" | "company" | "email" | "linkedin_url" | "website" | "instagram_handle"> &
  Partial<Pick<Account, "whatsapp" | "phone" | "youtube_handle" | "tiktok_handle" | "kind" | "contact_id">>;

export async function ensureContactForAccount(a: Minimal): Promise<{ contactId: string; created: boolean }> {
  if (a.contact_id) return { contactId: a.contact_id, created: false };
  const incoming: NewContact = {
    full_name: a.name,
    company: a.company ?? null,
    email: a.email ?? null,
    linkedin_url: a.linkedin_url ?? null,
    instagram_handle: a.instagram_handle ?? null,
    website: a.website ?? null,
    whatsapp: a.whatsapp ?? null,
    phone: a.phone ?? null,
    youtube_url: a.youtube_handle ? (a.youtube_handle.startsWith("http") ? a.youtube_handle : `https://www.youtube.com/${a.youtube_handle}`) : null,
    tiktok_handle: a.tiktok_handle ?? null,
    relationship: a.kind === "client" ? "client" : "prospect",
    source: "manual",
  } as NewContact;
  const { contact, created } = await upsertContact(incoming, { materialize: false });
  const { error } = await db.from("accounts").update({ contact_id: contact.id }).eq("id", a.id);
  if (error) throw new Error(error.message);
  return { contactId: contact.id, created };
}

/** When the account becomes a client, the person is a client too. */
export async function markContactClient(contactId: string | null | undefined): Promise<void> {
  if (!contactId) return;
  await db.from("contacts").update({ relationship: "client" }).eq("id", contactId);
}
