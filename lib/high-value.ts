// The high-value lane, as a place rather than a flag.
//
// WHY THIS MODULE EXISTS
//
// Every piece of the high-value machine already existed before this file: the lane
// (`contacts.tier = 'high_value'`), the cadence (HIGH_VALUE_PLAN — three prep tasks that gate
// every personalised message behind them), the prep checklist component, and a `prep` jsonb
// column on the row whose comment has said "high_value only: research notes, asset paths,
// concept url" since 0019. What did not exist was anywhere to STAND. High-value people were
// hand-picked in a document and promoted one at a time from a row action buried in a 1,400-row
// table, and once promoted there was no view that showed only them — so the answer to "who is in
// this lane, what did I promise each of them, and whose turn is it" was the document, not the
// system.
//
// So this module is deliberately thin: it adds no table, no migration and no scheduling. It is
// (1) a parser that turns a pasted document of names and links into contact rows, and (2) a
// reader that shapes the lane into a board. Everything it writes goes through upsertContact and
// workTouch exactly like every other entry point, because a second way to create a contact is
// how the same person ended up in three tables the first time.
//
// THE EMAIL RULE. Adam's rule for this lane is that an email is what makes the work worth doing:
// the asset is researched off their site and delivered to an inbox, and a person with only a
// LinkedIn URL is someone you can talk at, not someone you can build for. But a person without
// an email is still someone he found and still has to chase, so they are NOT rejected at the
// door — they are imported held (`hold='saved'`), which stops every send, and surface as the
// board's first group: "Needs an email". Nothing is lost and the missing piece is the visible
// work. See buildBoard() below.

import { db } from "@/lib/db";
import { upsertContact, updateContact, listContacts, getContact } from "@/lib/contacts";
import { touchesFor } from "@/lib/touches";
import { planFor } from "@/lib/sequence-plan";
import { pageUrl } from "@/lib/value-page";
import type { Contact, Touch } from "@/lib/types";
import {
  HV_STATES, instagramHandleFrom, normaliseUrl, parseOne, websiteFromEmail,
  type ChannelPatch,
  type HVBoard, type HVCard, type HVState, type HVStep, type ParsedPerson,
} from "@/lib/high-value-shared";

// Re-exported so callers have one import for the feature; the split is a bundling constraint,
// not a second concept.
export * from "@/lib/high-value-shared";

// ─────────────────────────────────────────────────────────────────────────────
// Import
// ─────────────────────────────────────────────────────────────────────────────

export interface ImportedPerson {
  name: string | null;
  email: string | null;
  contact_id: string | null;
  outcome: "created" | "merged" | "unchanged" | "failed";
  held: boolean;
  error?: string;
}

/**
 * Write parsed people into the lane.
 *
 * Straight through upsertContact, so dedupe, suppression and plan materialisation all behave
 * exactly as they do for a sourced lead — a hand-picked person who is already in the pipeline
 * gets MERGED into their existing row and promoted, never duplicated next to it.
 *
 * The plan lands unanchored (every due_at null), which is the whole point: a high-value contact
 * is not on a clock until Adam has done the research and built the thing. anchorPlan() runs off
 * the first touch he actually works, in lib/touch-actions.ts.
 */
/**
 * Dedupe for people the normal keys cannot see.
 *
 * findExisting() in lib/contacts.ts resolves on email, then LinkedIn URL, then company domain +
 * surname — three keys a hand-picked person can be missing all of. Re-pasting the document then
 * creates a SECOND row for them, which is exactly the failure this whole tab exists to prevent:
 * verified by running the import twice, where the emailless person came back as "created" the
 * second time.
 *
 * So for those, two weaker keys that are safe BECAUSE this list is hand-curated: an Instagram
 * handle is an identity, and a full name plus a company is one in a list of a few dozen people.
 * A wrong merge here is visible and reversible; a duplicate is neither — it splits one person's
 * history across two rows and two cadences.
 */
async function findHandpicked(p: ParsedPerson): Promise<string | null> {
  if (p.instagram_handle) {
    const { data } = await db.from("contacts").select("id")
      .ilike("instagram_handle", p.instagram_handle).limit(1);
    if (data?.length) return (data[0] as { id: string }).id;
  }
  if (p.name && p.company) {
    const { data } = await db.from("contacts").select("id")
      .ilike("full_name", p.name).ilike("company", p.company).limit(1);
    if (data?.length) return (data[0] as { id: string }).id;
  }
  return null;
}

export async function importPeople(
  people: ParsedPerson[],
  opts: { plan?: string | null } = {}
): Promise<ImportedPerson[]> {
  const out: ImportedPerson[] = [];

  for (const p of people) {
    try {
      const extra: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(p.links)) if (v) extra[k] = v;
      // The addresses that lost the ranking. Kept because these blocks routinely carry a personal
      // one, the company's info@ and a manager's, and which of them answers is not knowable from
      // the document — so the losers stay one click from being promoted rather than discarded.
      if (p.alt_emails.length) extra.emails_alt = p.alt_emails;

      // Only when the strong keys are all absent — otherwise upsertContact's own dedupe, which
      // is the one every other entry point uses, stays in charge.
      const weakId = !p.email && !p.linkedin_url ? await findHandpicked(p) : null;

      const { contact, created, merged } = weakId
        ? { contact: await getContact(weakId) as Contact, created: false, merged: false }
        : await upsertContact({
        full_name: p.name,
        company: p.company,
        email: p.email,
        linkedin_url: p.linkedin_url,
        instagram_handle: p.instagram_handle,
        phone: p.phone,
        website: p.website,
        company_domain: domainOf(p.website),
        channels_extra: Object.keys(extra).length ? extra : null,
        tier: "high_value",
        source: "high_value_import",
        // No email means no send is possible, so the row is parked on arrival rather than sitting
        // in the queue looking workable. Un-parking is one button once the address is filled in.
        hold: p.email ? null : "saved",
        hold_note: p.email ? null : "no email yet — find it before the asset work",
      } as Partial<Contact>);
      if (!contact) throw new Error("contact vanished between the lookup and the write");

      // upsertContact only fills BLANKS on an existing row (mergePatch), which is right for
      // enrichment and wrong for a lane change and for extra links Adam has just supplied by
      // hand. Both are applied explicitly afterwards.
      const patch: Partial<Contact> = {};
      if (contact.tier !== "high_value") patch.tier = "high_value";
      if (Object.keys(extra).length) {
        patch.channels_extra = { ...(contact.channels_extra ?? {}), ...extra };
      }
      if (opts.plan?.trim()) {
        patch.prep = { ...(contact.prep ?? {}), plan: opts.plan.trim(), plan_updated_at: new Date().toISOString() };
      }
      const saved = Object.keys(patch).length ? await updateContact(contact.id, patch) : contact;

      // Promote AFTER the row exists so the standard plan's outstanding steps are cancelled and
      // the high-value cadence is materialised — the same path the Leads row action uses.
      if (!created && saved.tier === "high_value") {
        const { promoteToHighValue } = await import("@/lib/contacts");
        await promoteToHighValue(saved.id);
      }

      out.push({
        name: p.name, email: p.email, contact_id: saved.id,
        outcome: created ? "created" : merged ? "merged" : Object.keys(patch).length ? "merged" : "unchanged",
        held: !p.email,
      });
    } catch (e) {
      out.push({
        name: p.name, email: p.email, contact_id: null, outcome: "failed", held: false,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return out;
}

function domainOf(url: string | null): string | null {
  if (!url) return null;
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return null; }
}

// ─────────────────────────────────────────────────────────────────────────────
// The board
// ─────────────────────────────────────────────────────────────────────────────

/** The denominator for prep progress, read off the plan rather than hard-coded. */
const PREP_TOTAL = planFor("high_value").filter((s) => s.channel === "task").length;

/** Why a step cannot be worked yet, in words. Mirrors the dependency the plan declares. */
function blockedBy(t: Touch, siblings: Touch[]): string | null {
  if (t.depends_on_seq == null) return null;
  const dep = siblings.find((s) => s.seq === t.depends_on_seq && s.sequence_key === t.sequence_key);
  if (!dep) return null;
  if (t.depends_on_outcome) {
    return dep.outcome === t.depends_on_outcome ? null : `waiting on “${dep.label}” to come back ${t.depends_on_outcome}`;
  }
  return dep.status === "done" || dep.status === "skipped" ? null : `waiting on “${dep.label}”`;
}

function stateOf(c: Contact, steps: HVStep[], prepDone: number, sent: number): HVState {
  if (c.status === "replied" || c.status === "booked" || c.replied_at || c.booked_at) return "answered";
  if (c.hold) return c.email ? "parked" : "needs_email";
  if (!c.email) return "needs_email";
  if (sent > 0) return "in_flight";
  if (prepDone < PREP_TOTAL) return "prep";
  void steps;
  return "ready";
}

/** The link extras only. `emails_alt` is an array, so the string test already skips it — which is
 *  the point: an address rendered through the link loop would become a broken anchor. */
function extraLinks(c: Contact): Record<string, string> {
  const src = (c.channels_extra ?? {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(src)) if (typeof v === "string" && v.trim()) out[k] = v;
  return out;
}

function altEmails(c: Contact): string[] {
  const v = (c.channels_extra as Record<string, unknown> | null)?.emails_alt;
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function cardFor(c: Contact, touches: Touch[], now: number, page: HVCard["page"]): HVCard {
  // Only the high-value cadence. A promoted contact still carries their cancelled standard
  // touches, and showing both would make one person look like eighteen steps of work.
  const hv = touches.filter((t) => t.sequence_key === "high_value").sort((a, b) => a.seq - b.seq);

  const steps: HVStep[] = hv.map((t) => ({
    id: t.id, seq: t.seq, channel: t.channel, label: t.label, hint: t.hint,
    status: t.status, auto: t.auto, due_at: t.due_at, outcome: t.outcome,
    blocked: blockedBy(t, hv),
    overdue: t.due_at ? Date.parse(t.due_at) <= now : false,
  }));

  const prepSteps = steps.filter((s) => s.channel === "task");
  const prepDone = prepSteps.filter((s) => s.status === "done").length;
  const sent = steps.filter((s) => s.channel !== "task" && s.status === "done").length;

  const prep = (c.prep ?? {}) as Record<string, unknown>;
  const missing: string[] = [];
  if (!c.email) missing.push("email");
  if (!c.website) missing.push("website");
  if (!c.linkedin_url) missing.push("LinkedIn");

  return {
    id: c.id,
    name: c.full_name,
    company: c.company,
    title: c.title,
    status: c.status,
    state: stateOf(c, steps, prepDone, sent),
    hold: c.hold,
    hold_note: c.hold_note,
    plan: typeof prep.plan === "string" ? prep.plan : null,
    plan_updated_at: typeof prep.plan_updated_at === "string" ? prep.plan_updated_at : null,
    channels: {
      email: c.email,
      email_status: c.email_status,
      linkedin_url: c.linkedin_url,
      instagram_handle: c.instagram_handle,
      website: c.website,
      phone: c.phone,
      alt_emails: altEmails(c),
      extra: extraLinks(c),
    },
    missing,
    prep: { done: prepDone, total: prepSteps.length || PREP_TOTAL },
    steps,
    // The next workable step: first one still pending with nothing blocking it. A step that is
    // waiting on a dependency is not "next", it is a consequence of something else being next.
    next: steps.find((s) => s.status === "pending" && !s.blocked) ?? null,
    page,
    sent,
    replied_at: c.replied_at,
    booked_at: c.booked_at,
    created_at: c.created_at,
  };
}

/**
 * The value page built for each of these people, in one query.
 *
 * One round trip for the whole board rather than one per card — the board renders every person in
 * the lane at once, and a per-card fetch is how a screen of thirty people becomes thirty requests.
 *
 * ⚠ `blocks` is deliberately NOT selected. It holds every write-up and every image URL on the
 * page, none of which the card shows, and pulling it for the whole board is exactly the kind of
 * read that took the project over its egress allowance before.
 */
async function pagesFor(ids: string[]): Promise<Map<string, HVCard["page"]>> {
  const out = new Map<string, HVCard["page"]>();
  if (!ids.length) return out;
  const { data, error } = await db
    .from("value_pages")
    .select("slug, contact_id, loom_id, variant")
    .in("contact_id", ids);
  // A page is an enhancement to the card, not the card. If this read fails the board still has to
  // render — losing the whole lane because a link is missing would be the wrong trade.
  if (error) { console.error("[high-value] pagesFor:", error.message); return out; }
  for (const r of (data ?? []) as { slug: string; contact_id: string | null; loom_id: string; variant: string | null }[]) {
    if (!r.contact_id) continue;
    out.set(r.contact_id, {
      slug: r.slug,
      url: pageUrl(r.slug),
      variant: r.variant === "high_value" ? "high_value" : "standard",
      has_loom: !!r.loom_id,
    });
  }
  return out;
}

/**
 * Read the whole lane.
 *
 * Held contacts are INCLUDED (listContacts hides them by default) — a person parked because
 * nobody has found their email is precisely who this page exists to surface, and hiding them
 * would reproduce the document-outside-the-system problem this replaces.
 */
export async function buildBoard(opts: { q?: string } = {}): Promise<HVBoard> {
  const contacts = await listContacts({ tier: "high_value", includeHeld: true, q: opts.q });
  const map = await touchesFor(contacts.map((c) => c.id));

  // One clock for the whole board. Judging "overdue" per row as it renders means two rows can
  // disagree about what time it is, and it is what makes the row a non-pure render.
  const now = Date.now();
  const pages = await pagesFor(contacts.map((c) => c.id));
  const cards = contacts.map((c) => cardFor(c, map.get(c.id) ?? [], now, pages.get(c.id) ?? null));

  // Inside a column, oldest first: the person who has been sitting in prep for three weeks is
  // the one being neglected, and putting the newest import on top hides exactly that.
  cards.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));

  const counts = Object.fromEntries(HV_STATES.map((s) => [s.key, 0])) as Record<HVState, number>;
  for (const c of cards) counts[c.state] += 1;

  return { cards, counts, total: cards.length };
}

// ─────────────────────────────────────────────────────────────────────────────
// Per-person edits
// ─────────────────────────────────────────────────────────────────────────────

/** Save the free-text plan onto `contacts.prep`, merging rather than replacing the bundle. */
export async function savePlan(contactId: string, plan: string): Promise<Contact> {
  const { data, error } = await db.from("contacts").select("prep").eq("id", contactId).single();
  if (error) throw new Error(`savePlan: ${error.message}`);
  const prev = ((data as { prep: Record<string, unknown> | null })?.prep ?? {});
  return updateContact(contactId, {
    prep: { ...prev, plan: plan.trim() || null, plan_updated_at: new Date().toISOString() },
  });
}


/**
 * Fill in a channel by hand.
 *
 * Filling in the email is the one edit that changes a contact's STATE rather than a field: the
 * row was parked on import precisely because it had none, so supplying one un-parks it and puts
 * the person into prep. Doing that here rather than making him find the un-park button is the
 * difference between the board being a list and being a workflow.
 */
export async function patchChannels(contactId: string, p: ChannelPatch): Promise<Contact> {
  const { data, error } = await db.from("contacts")
    .select("channels_extra, email, website, hold, hold_note").eq("id", contactId).single();
  if (error) throw new Error(`patchChannels: ${error.message}`);
  const cur = data as Pick<Contact, "channels_extra" | "email" | "website" | "hold" | "hold_note">;

  const patch: Partial<Contact> = {};
  if (p.email !== undefined) {
    const email = p.email?.trim().toLowerCase() || null;
    patch.email = email;
    patch.email_status = email ? "found" : "unknown";
    // The address buys the website, here as in the parser — same rule, same reason: the site is
    // what the asset gets researched from, and typing the email is usually the moment the domain
    // becomes known. Never overwrites a site that is already there.
    const guessed = email ? websiteFromEmail(email) : null;
    if (guessed && !cur.website) { patch.website = guessed; patch.company_domain = domainOf(guessed); }

    // Swapping to one of the alternates must not throw the current address away — the one you
    // just demoted is as likely to be the one that answers.
    if (email && cur.email && email !== cur.email.toLowerCase()) {
      const extra = { ...((cur.channels_extra ?? {}) as Record<string, unknown>) };
      const alt = (Array.isArray(extra.emails_alt) ? extra.emails_alt : []) as string[];
      extra.emails_alt = [cur.email, ...alt.filter((a) => a.toLowerCase() !== email)];
      patch.channels_extra = extra;
    }
    // Only lift the hold this module put there. A contact Adam paused on purpose stays paused.
    if (email && !cur.email && cur.hold === "saved" && (cur.hold_note ?? "").startsWith("no email yet")) {
      patch.hold = null;
      patch.hold_note = null;
    }
  }
  if (p.linkedin_url !== undefined) {
    patch.linkedin_url = p.linkedin_url?.trim() || null;
    patch.linkedin_status = p.linkedin_url?.trim() ? "resolved" : "none";
  }
  if (p.instagram_handle !== undefined) {
    const h = p.instagram_handle?.trim().replace(/^@/, "") || null;
    patch.instagram_handle = h && h.startsWith("http") ? instagramHandleFrom(h) : h;
    patch.instagram_status = patch.instagram_handle ? "found" : "none";
  }
  if (p.website !== undefined) {
    const w = p.website?.trim() || null;
    patch.website = w ? normaliseUrl(w) : null;
    patch.company_domain = domainOf(patch.website ?? null);
  }
  if (p.phone !== undefined) {
    patch.phone = p.phone?.trim() || null;
    patch.phone_status = patch.phone ? "found" : "none";
  }
  if (p.extra || p.alt_emails) {
    // Start from whatever the email branch above may already have staged, so promoting an
    // address and editing a link in the same request do not overwrite each other.
    const next = { ...((patch.channels_extra ?? cur.channels_extra ?? {}) as Record<string, unknown>) };
    for (const [k, v] of Object.entries(p.extra ?? {})) {
      if (v && v.trim()) next[k] = normaliseUrl(v.trim()); else delete next[k];
    }
    if (p.alt_emails) {
      const clean = [...new Set(p.alt_emails.map((e) => e.trim().toLowerCase()).filter(Boolean))];
      if (clean.length) next.emails_alt = clean; else delete next.emails_alt;
    }
    patch.channels_extra = Object.keys(next).length ? next : null;
  }

  return updateContact(contactId, patch);
}

/**
 * Merge a free-text blob into one contact — the per-card "I found more" box.
 *
 * Runs the SAME parser the import runs, on the whole blob as a single person, then merges
 * ADDITIVELY: blanks get filled, and anything that would overwrite a value already on the row
 * is kept as an alternate instead. Nothing on the card can be destroyed by pasting, which is
 * what makes it safe to paste the same thing twice or to paste a whole page of noise.
 */
export async function mergePaste(contactId: string, text: string): Promise<{ contact: Contact; added: string[] }> {
  const p = parseOne(text);
  if (!p) return { contact: (await getContact(contactId))!, added: [] };

  const c = await getContact(contactId);
  if (!c) throw new Error("mergePaste: no such contact");

  const added: string[] = [];
  const patch: ChannelPatch = {};

  // Every address in the blob that is not already known. The best one is promoted only if the
  // row has none; otherwise they queue as alternates — a card's primary address is a decision,
  // and a paste is not the place to silently overturn it.
  const known = new Set([c.email?.toLowerCase(), ...altEmails(c).map((e) => e.toLowerCase())].filter(Boolean));
  const fresh = [p.email, ...p.alt_emails].filter((e): e is string => !!e)
    .map((e) => e.toLowerCase()).filter((e) => !known.has(e));
  if (fresh.length) {
    if (!c.email) { patch.email = fresh[0]; added.push(`email ${fresh[0]}`); fresh.shift(); }
    if (fresh.length) {
      patch.alt_emails = [...altEmails(c), ...fresh];
      added.push(`${fresh.length} more address${fresh.length > 1 ? "es" : ""}`);
    }
  }

  if (!c.website && p.website) { patch.website = p.website; added.push("website"); }
  if (!c.linkedin_url && p.linkedin_url) { patch.linkedin_url = p.linkedin_url; added.push("LinkedIn"); }
  if (!c.instagram_handle && p.instagram_handle) { patch.instagram_handle = p.instagram_handle; added.push("Instagram"); }
  if (!c.phone && p.phone) { patch.phone = p.phone; added.push("phone"); }

  const extra: Record<string, string | null> = {};
  const have = extraLinks(c);
  for (const [kind, url] of Object.entries(p.links)) {
    if (url && !have[kind]) { extra[kind] = url.split(" ")[0]; added.push(kind); }
  }
  if (Object.keys(extra).length) patch.extra = extra;

  if (!added.length) return { contact: c, added: [] };
  return { contact: await patchChannels(contactId, patch), added };
}
