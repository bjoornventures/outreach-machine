// The banner bridge: a `contacts` row on one side, the banner pipeline on the other.
//
// Adam's LinkedIn play is banner-first. The sequence is connect → they accept → build a branded
// banner for THEIR company → send the banner as an image with the message attached to it. The
// copy behind li_dm_first says so out loud: "jag har gjort en banner åt dig". A LinkedIn DM card
// that offers only text is offering half the touch.
//
// The awkward part is that the whole banner pipeline (lib/pipeline.ts → generateBatch) is keyed
// to the OLD `leads` table: enrichment caches on leads.raw_profile, the palette is derived from
// the resolved employer, and the rendered PNG lands in `assets` under `assets.lead_id`. The
// unified model moved everyone to `contacts`. So every contact needs a lead to hang its banner
// on, and this module is the only place that mapping is made.
//
// Three ways a contact reaches its lead, in order of trust:
//
//   1. contacts.legacy_lead_id — written by the backfill. Every banner generated before the
//      migration is already reachable this way; nothing to do.
//   2. leads.profile_url == contacts.linkedin_url — a contact added by hand after the migration
//      has no legacy id but may well have a lead sitting there from the old pipeline. When this
//      hits, the id is WRITTEN BACK to legacy_lead_id so the match is made exactly once.
//   3. Nothing matched — a lead is created from the contact. This is the only path that mints a
//      row in the legacy table, and it is deliberate: a lead is what the renderer needs, not an
//      extra copy of the person.
//
// A banner cannot be built without a real profile URL. The company is otherwise resolved by NAME
// search, whose first hit is a guess — that is how one Stockholm prospect's banner came out in a
// Brazilian ad agency's colours. So a contact with no LinkedIn URL is refused rather than served
// a wrong-brand banner.

import { db } from "@/lib/db";
import { supabaseAdmin } from "@/lib/supabase";
import { findLeadByProfileUrl, getAssets, getLead, setStatus } from "@/lib/leads";
import { hasUsableProfileUrl, type Lead } from "@/lib/types";

export interface BannerContact {
  id: string;
  full_name: string | null;
  company: string | null;
  linkedin_url: string | null;
  language: "sv" | "en" | null;
  legacy_lead_id: string | null;
}

export interface BannerKit {
  contact: BannerContact;
  leadId: string | null;
  /** Public path of the rendered PNG, e.g. /banners/<leadId>-<ts>.png. Null when none exists. */
  banner: string | null;
  /** The stored DM. Preferred over a freshly rendered template — it is the one in the language the kit came out in. */
  message: string | null;
  /** false when there is nothing to build from; `reason` says what's missing. */
  canGenerate: boolean;
  reason: string | null;
}

export async function loadContact(id: string): Promise<BannerContact | null> {
  const { data, error } = await db.from("contacts")
    .select("id,full_name,company,linkedin_url,language,legacy_lead_id")
    .eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as BannerContact) ?? null;
}

/**
 * Find the contact's lead without creating one. Writes back a URL match so the next lookup is a
 * single indexed read rather than a second query against `leads`.
 */
export async function resolveLead(contact: BannerContact): Promise<Lead | null> {
  if (contact.legacy_lead_id) {
    const lead = await getLead(contact.legacy_lead_id);
    if (lead) return lead;
    // The legacy id points at a row that no longer exists (a lead deleted after the migration).
    // Fall through to the URL match rather than reporting "no banner" forever.
  }
  const url = contact.linkedin_url?.trim();
  if (!url) return null;
  const lead = await findLeadByProfileUrl(url);
  if (!lead) return null;
  if (lead.id !== contact.legacy_lead_id) {
    await db.from("contacts").update({ legacy_lead_id: lead.id }).eq("id", contact.id);
  }
  return lead;
}

/** Everything the DM card needs to show: the banner if there is one, and why not if there isn't. */
export async function bannerKit(contact: BannerContact): Promise<BannerKit> {
  const lead = await resolveLead(contact);
  const assets = lead ? await getAssets(lead.id) : [];
  const banner = assets.find((a) => a.type === "banner")?.content?.trim() || null;
  // The stored message is preferred over re-rendering the template: it was written in the
  // language the kit was actually generated in, and a browser-side language guess disagreeing
  // with it is how the wrong-language DM used to get copied.
  const message = assets.find((a) => a.type === "message")?.content?.trim() || null;

  const usable = hasUsableProfileUrl({ profile_url: contact.linkedin_url });
  return {
    contact, leadId: lead?.id ?? null, banner, message,
    canGenerate: usable,
    reason: usable ? null
      : "No LinkedIn URL — without it the company is guessed from the name and the banner comes out in someone else's brand colours.",
  };
}

/**
 * The lead the renderer will build from, creating one if this contact has never had a lead.
 *
 * Also normalises the lead's status. generateBatch() refuses anything outside
 * accepted / message_queued / message_sent, so a bridged lead still sitting at `connect_sent`
 * would make "Generate banner" a silent no-op that reports success and produces nothing. We only
 * ever reach this function for a contact whose connect came back ACCEPTED — the DM step is
 * dependency-blocked until it does — so promoting the lead to `accepted` records something that
 * is already true rather than faking a stage.
 */
export async function leadForGeneration(contact: BannerContact): Promise<Lead> {
  const url = contact.linkedin_url?.trim();
  if (!hasUsableProfileUrl({ profile_url: url })) {
    throw new Error("This contact has no LinkedIn profile URL — paste one before building a banner.");
  }

  let lead = await resolveLead(contact);
  if (!lead) {
    const { data, error } = await supabaseAdmin.from("leads").insert({
      full_name: contact.full_name ?? "Unknown",
      company: contact.company ?? null,
      profile_url: url!,
      channel: "linkedin",
      source: "manual",
      status: "accepted",
      language: contact.language ?? null,
    }).select("*").single();
    if (error) throw new Error(`could not create the lead this banner builds from: ${error.message}`);
    lead = data as Lead;
    await db.from("contacts").update({ legacy_lead_id: lead.id }).eq("id", contact.id);
    return lead;
  }

  const buildable = ["accepted", "message_queued", "message_sent"];
  if (!buildable.includes(lead.status)) {
    await setStatus(lead.id, "accepted");
    lead = { ...lead, status: "accepted" };
  }
  return lead;
}
