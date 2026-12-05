// Backfilling the three old systems onto `contacts` + `touches`.
//
// THE RULE: copy, never move; enrol everyone PAUSED; unpause only after a reconciliation
// report has been read. Nothing here mutates `leads`, `email_prospects` or `brand_touches` —
// they stay authoritative until cutover, so the whole import is reversible by deleting rows
// from `contacts` right up until the unpause button is pressed.
//
// The part that would double-send someone if done naively is cadence reconstruction. The
// tempting implementation is "materialise the new plan and let it compute due dates", which
// would re-send step 1 to every person already three emails deep. Instead we reconstruct:
// each planned step is marked `done` if the old tables PROVE it happened, and exactly one
// pending touch inherits the legacy due date verbatim. A prospect due at 09:14 tomorrow is
// still due at 09:14 tomorrow.

import { db } from "@/lib/db";
import { fetchAllPages } from "@/lib/supabase";
import { planFor, sequenceKeyFor } from "@/lib/sequence-plan";
import { suppressedEmails, normLinkedIn } from "@/lib/contacts";
import type { Contact, ContactTier, TouchStatus } from "@/lib/types";

export interface BackfillStats {
  leadsRead: number;
  prospectsRead: number;
  created: number;
  merged: number;
  skipped: number;
  suppressed: number;
  touchesCreated: number;
  /** One line per merge, so the riskiest step in the migration can be eyeballed. */
  merges: string[];
  errors: string[];
}

const emptyStats = (): BackfillStats => ({
  leadsRead: 0, prospectsRead: 0, created: 0, merged: 0,
  skipped: 0, suppressed: 0, touchesCreated: 0, merges: [], errors: [],
});

type Row = Record<string, unknown>;
const s = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const b = (v: unknown): boolean => v === true;
const n = (v: unknown): number | null => (typeof v === "number" ? v : null);

// ─────────────────────────────────────────────────────────────────────────────
// Field mapping
// ─────────────────────────────────────────────────────────────────────────────

function fromProspect(p: Row): Partial<Contact> {
  return {
    legacy_prospect_id: s(p.id),
    full_name: s(p.full_name),
    first_name: s(p.first_name),
    last_name: s(p.last_name),
    title: s(p.title),
    company: s(p.company),
    company_domain: s(p.company_domain),
    org_number: s(p.org_number),
    website: s(p.website),
    location: s(p.location),
    country: s(p.country),
    industry: s(p.industry),
    language: (s(p.language) as "sv" | "en") ?? null,
    email: s(p.email)?.toLowerCase() ?? null,
    linkedin_url: s(p.linkedin_url),
    instagram_handle: s(p.instagram_handle),
    phone: s(p.phone),
    // ⚠ the rename: email_prospects.tier was the A/B/C FIT GRADE, not the lane.
    score_tier: (s(p.tier) as "A" | "B" | "C") ?? null,
    score: n(p.score),
    score_reason: s(p.score_reason),
    segment: (s(p.segment) as Contact["segment"]) ?? "brand",
    generated: (p.generated as Record<string, unknown>) ?? null,
    signals: (p.signals as Record<string, unknown>) ?? null,
    registry: (p.registry as Record<string, unknown>) ?? null,
    assigned_mailbox_id: s(p.assigned_mailbox_id),
    thread_message_id: s(p.thread_message_id),
    thread_subject: s(p.thread_subject),
    replied_at: s(p.replied_at),
    reply_intent: (s(p.reply_intent) as Contact["reply_intent"]) ?? null,
    reply_body: s(p.reply_body),
    last_reply_snippet: s(p.last_reply_snippet),
    bounced_at: s(p.bounced_at),
    unsub_at: s(p.unsub_at),
    booked_at: s(p.booked_at),
    loom_url: s(p.loom_url),
    loom_sent_at: s(p.loom_sent_at),
    last_outbound_at: s(p.last_sent_at),
    source: s(p.source) ?? "email_prospect",
    raw: (p.raw as Record<string, unknown>) ?? null,
    created_at: s(p.created_at) ?? undefined,
  };
}

function fromLead(l: Row): Partial<Contact> {
  const url = s(l.profile_url);
  const usable = url && /^https?:\/\//i.test(url) && !url.toLowerCase().startsWith("manual:");
  return {
    legacy_lead_id: s(l.id),
    full_name: s(l.full_name),
    headline: s(l.headline),
    company: s(l.company),
    location: s(l.location),
    country: s(l.country),
    sector_group: s(l.sector_group),
    language: (s(l.language) as "sv" | "en") ?? null,
    language_locked: b(l.language_locked),
    linkedin_url: usable ? url : null,
    linkedin_username: s(l.linkedin_username),
    // A screenshot/manual import carries a `manual:<channel>:<uuid>` placeholder, not a URL.
    // It is kept for provenance but never written to linkedin_url — hasUsableProfileUrl() in
    // lib/types.ts exists because building a kit from one produced another company's colours.
    channels_extra: usable ? null : (url ? { legacy_profile_url: url } : null),
    email: s(l.channel) === "email" ? s(l.contact_handle)?.toLowerCase() ?? null : null,
    is_important: b(l.is_important),
    loom_url: null,
    loom_sent_at: s(l.loom_sent_at),
    last_outbound_at: s(l.last_messaged_at),
    profile_snapshot: {
      raw_profile: l.raw_profile ?? null,
      search_profile: l.search_profile ?? null,
    },
    source: s(l.source) ?? "linkedin_lead",
    segment: "service",
    created_at: s(l.created_at) ?? undefined,
  };
}

/** Legacy status vocabularies → the one status set. */
function mapProspectStatus(v: string | null): Contact["status"] {
  switch (v) {
    case "replied": return "replied";
    case "booked": return "booked";
    case "bounced": return "bounced";
    case "unsubscribed": return "unsubscribed";
    case "disqualified": return "disqualified";
    case "completed": return "completed";
    case "contacted": case "queued": return "active";
    case "generated": return "ready";
    case "sourced": return "new";
    default: return "new";
  }
}

/**
 * Which status survives when two rows for one person are merged.
 *
 * Terminal states outrank active ones, always. The merge candidates in the real data include
 * people who REPLIED on one row while the other still sat at connect_sent — if the active row
 * won, the merged contact would be chased for a message they had already answered. Ranking
 * safety above recency is the whole point.
 */
const STATUS_RANK: Record<string, number> = {
  booked: 100, replied: 90, unsubscribed: 85, bounced: 80,
  disqualified: 70, completed: 60,
  active: 40, ready: 30, scored: 20, enriching: 10, new: 0,
};

function saferStatus(a: Contact["status"], b: Contact["status"]): Contact["status"] {
  return (STATUS_RANK[b] ?? 0) > (STATUS_RANK[a] ?? 0) ? b : a;
}

function mapLeadStatus(v: string | null): Contact["status"] {
  switch (v) {
    case "replied": return "replied";
    case "call_booked": return "booked";
    case "disqualified": case "declined": return "disqualified";
    case "closed": return "completed";
    case "message_sent": case "loom_queued": return "active";
    case "scored": return "scored";
    case "accepted": case "connect_sent": case "connect_queued": return "active";
    default: return "new";
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Cadence reconstruction
// ─────────────────────────────────────────────────────────────────────────────

/**
 * When an imported step is recorded as having happened.
 *
 * `completed_at` is a record of the PAST — the instant a step went out. Both import paths used to
 * write `history.nextDue` here, which is the legacy *next-action* date and therefore usually in the
 * future. That contradicted the provenance comment beside it ("which for an import is today") and
 * left 58 touches marked done with a completed_at one to three days ahead of now: rows that would
 * later drift into "worked today" as the clock caught up to them.
 *
 * A completion can never be in the future, so the value is clamped. `nextDue` still drives
 * `due_at`, which is exactly what a future instant is for.
 */
function completionStamp(): string {
  return new Date().toISOString();
}

/** Guard for any imported instant: never let a completion be stamped ahead of now. */
export function clampCompletion(iso: string | null | undefined): string {
  const now = Date.now();
  const t = iso ? Date.parse(iso) : NaN;
  return new Date(Number.isFinite(t) ? Math.min(t, now) : now).toISOString();
}

interface LegacyHistory {
  /** How many outbound steps provably went out, from the old message/event tables. */
  sentCount: number;
  /** The legacy next-action instant, copied verbatim — never recomputed. */
  nextDue: string | null;
  /** Parked/ended state carried over from sequence_status. */
  hold: Contact["hold"];
}

function legacyHistoryFromProspect(p: Row, sentByProspect: Map<string, number>): LegacyHistory {
  const seqStatus = s(p.sequence_status);
  return {
    sentCount: sentByProspect.get(String(p.id)) ?? Math.max(0, n(p.step) ?? 0),
    nextDue: s(p.loom_next_at) ?? s(p.next_due_at),
    hold: seqStatus === "snoozed" ? "snoozed" : seqStatus === "paused" ? "paused" : null,
  };
}

function legacyHistoryFromLead(l: Row, eventsByLead: Map<string, number>): LegacyHistory {
  const seqStatus = s(l.sequence_status);
  return {
    sentCount: eventsByLead.get(String(l.id)) ?? Math.max(0, n(l.message_count) ?? 0),
    nextDue: s(l.loom_next_at) ?? s(l.next_followup_at),
    hold: seqStatus === "snoozed" ? "snoozed" : seqStatus === "saved" ? "saved"
        : seqStatus === "paused" ? "paused" : null,
  };
}

/**
 * Build the touch rows for one migrated contact.
 *
 * `sentCount` steps land `done`. Everything after is `pending` with NO date — and then exactly
 * one of them, the first, inherits the legacy instant. Giving dates to more than one pending
 * touch is precisely how a migration turns into a burst of mail.
 */
function reconstructTouches(
  contactId: string, tier: ContactTier, history: LegacyHistory, suppressed: boolean
) {
  const key = sequenceKeyFor(tier);
  const plan = planFor(tier);
  const rows: Row[] = [];
  let datedOne = false;

  for (const step of plan) {
    // A suppressed address gets no email touches at all — not pending ones that could later
    // be clicked. This is why the suppression sweep runs BEFORE materialisation.
    if (suppressed && step.channel === "email") continue;

    const alreadySent = step.seq <= history.sentCount;
    let status: TouchStatus = alreadySent ? "done" : "pending";
    let dueAt: string | null = null;

    if (!alreadySent && !datedOne && history.nextDue && !history.hold) {
      dueAt = history.nextDue;
      datedOne = true;
    }
    // A contact whose legacy sequence had ended keeps the plan visible but inert.
    if (!alreadySent && history.hold) status = "pending";

    rows.push({
      contact_id: contactId,
      sequence_key: key,
      seq: step.seq,
      channel: step.channel,
      day_offset: step.day_offset,
      label: step.label,
      hint: step.hint ?? null,
      auto: step.auto,
      template_key: step.template_key,
      depends_on_seq: step.depends_on_seq ?? null,
      depends_on_outcome: step.depends_on_outcome ?? null,
      status,
      due_at: dueAt,
      // See completionStamp(): this is when we LEARNED the step happened, i.e. now. It used to be
      // history.nextDue, a future date, which is the one thing a completion can never be.
      completed_at: alreadySent ? completionStamp() : null,
      // Provenance. completed_at says WHEN we learned this happened, which for an import is
      // today — so without this marker the "worked by hand today" counter reports the whole
      // import as a day's work. Every import path sets it; the API completion path does not.
      note: alreadySent ? "imported: reconstructed from the legacy pipeline" : null,
    });
  }
  return rows;
}

// ─────────────────────────────────────────────────────────────────────────────
// The backfill
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Idempotent on `legacy_lead_id` / `legacy_prospect_id`: running it twice is a no-op, which is
 * what makes it safe to re-run after fixing a mapping. Every contact lands `hold='paused'`.
 */
export async function runBackfill(opts: { dryRun?: boolean } = {}): Promise<BackfillStats> {
  const stats = emptyStats();
  const dry = opts.dryRun === true;

  const prospects = await fetchAllPages<Row>((f, t) =>
    db.from("email_prospects").select("*").range(f, t));
  const leads = await fetchAllPages<Row>((f, t) =>
    db.from("leads").select("*").range(f, t));
  stats.prospectsRead = prospects.length;
  stats.leadsRead = leads.length;

  // Outbound counts from the old tables — the PROOF that a step went out. Falling back to the
  // `step` / `message_count` counters alone would trust a number that several code paths
  // incremented without a guard.
  const messages = await fetchAllPages<Row>((f, t) =>
    db.from("email_messages").select("prospect_id, direction, status").range(f, t));
  const sentByProspect = new Map<string, number>();
  for (const m of messages) {
    if (s(m.direction) !== "outbound" || s(m.status) !== "sent") continue;
    const k = String(m.prospect_id);
    sentByProspect.set(k, (sentByProspect.get(k) ?? 0) + 1);
  }

  const events = await fetchAllPages<Row>((f, t) =>
    db.from("outreach_events").select("lead_id, event").range(f, t));
  const OUTBOUND_EVENTS = new Set(["dm_sent", "follow_up_sent", "loom_sent", "loom_followup_sent"]);
  const eventsByLead = new Map<string, number>();
  for (const e of events) {
    if (!OUTBOUND_EVENTS.has(s(e.event) ?? "")) continue;
    const k = String(e.lead_id);
    eventsByLead.set(k, (eventsByLead.get(k) ?? 0) + 1);
  }

  // ── suppression sweep, BEFORE anything is materialised ─────────────────────
  const allEmails = [
    ...prospects.map((p) => s(p.email)),
    ...leads.filter((l) => s(l.channel) === "email").map((l) => s(l.contact_handle)),
  ].filter((e): e is string => Boolean(e));
  const suppressed = await suppressedEmails(allEmails);
  stats.suppressed = suppressed.size;

  // Existing rows, so a re-run is a no-op and a merge target can be found by identity.
  const existing = await fetchAllPages<Contact>((f, t) =>
    db.from("contacts").select("*").range(f, t));
  const byLegacyProspect = new Map(existing.filter((c) => c.legacy_prospect_id).map((c) => [c.legacy_prospect_id!, c]));
  const byLegacyLead = new Map(existing.filter((c) => c.legacy_lead_id).map((c) => [c.legacy_lead_id!, c]));
  // Ids absorbed by a previous merge. Without this the re-run check misses them and the
  // backfill stops being a no-op the second time it is run.
  for (const c of existing) {
    const ids = (c.channels_extra as Record<string, unknown> | null)?.merged_lead_ids;
    if (Array.isArray(ids)) for (const id of ids as string[]) byLegacyLead.set(id, c);
  }
  const byEmail = new Map(existing.filter((c) => c.email).map((c) => [c.email!.toLowerCase(), c]));
  const byLinkedIn = new Map(
    existing.filter((c) => normLinkedIn(c.linkedin_url)).map((c) => [normLinkedIn(c.linkedin_url)!, c])
  );

  async function insertContact(patch: Partial<Contact>, tier: ContactTier, history: LegacyHistory) {
    const email = patch.email?.toLowerCase() ?? null;
    const isSuppressed = email ? suppressed.has(email) : false;

    const row = {
      ...patch,
      tier,
      email_status: isSuppressed ? "unsub" : email ? "found" : "unknown",
      linkedin_status: patch.linkedin_url ? "resolved" : "none",
      instagram_status: patch.instagram_handle ? "found" : "none",
      phone_status: patch.phone ? "found" : "none",
      status: isSuppressed ? "unsubscribed" : patch.status ?? "new",
      // ⚠ EVERY migrated contact lands paused. This is the gate the whole migration rests on.
      hold: "paused" as const,
      hold_note: isSuppressed ? "suppressed address — never mail" : "migrated — awaiting unpause",
    };
    if (dry) {
      // A dry run still has to populate the identity maps, or pass 2 can never see the
      // contacts pass 1 would have created and every merge reports as an insert. That false
      // zero is worse than useless: the merge is the one step that can fuse two different
      // people into one, so it is precisely what a rehearsal exists to show.
      stats.created += 1;
      const stub = { ...row, id: `dry:${patch.legacy_prospect_id ?? patch.legacy_lead_id}` } as unknown as Contact;
      if (email) byEmail.set(email, stub);
      const dryLi = normLinkedIn(stub.linkedin_url);
      if (dryLi) byLinkedIn.set(dryLi, stub);
      stats.touchesCreated += reconstructTouches("dry", tier, history, isSuppressed).length;
      return stub;
    }

    const { data, error } = await db.from("contacts").insert(row).select("*").single();
    if (error) { stats.errors.push(`insert ${patch.full_name ?? patch.email}: ${error.message}`); return null; }
    const contact = data as Contact;
    stats.created += 1;

    const touchRows = reconstructTouches(contact.id, tier, history, isSuppressed);
    const { error: tErr } = await db.from("touches")
      .upsert(touchRows, { onConflict: "contact_id,sequence_key,seq", ignoreDuplicates: true });
    if (tErr) stats.errors.push(`touches ${contact.id}: ${tErr.message}`);
    else stats.touchesCreated += touchRows.length;

    if (email) byEmail.set(email, contact);
    const li = normLinkedIn(contact.linkedin_url);
    if (li) byLinkedIn.set(li, contact);
    return contact;
  }

  // ── pass 1: email_prospects ────────────────────────────────────────────────
  for (const p of prospects) {
    if (byLegacyProspect.has(String(p.id))) { stats.skipped += 1; continue; }
    const patch = fromProspect(p);
    patch.status = mapProspectStatus(s(p.status));
    // is_important is the closest existing signal for "this one matters"; Adam re-triages
    // from the tab afterwards.
    const tier: ContactTier = b(p.is_important) ? "high_value" : "standard";
    await insertContact(patch, tier, legacyHistoryFromProspect(p, sentByProspect));
  }

  // ── pass 2: leads, merging onto pass 1 where it's the same person ──────────
  for (const l of leads) {
    if (byLegacyLead.has(String(l.id))) { stats.skipped += 1; continue; }
    const patch = fromLead(l);
    patch.status = mapLeadStatus(s(l.status));

    // THE MERGE. This is where the LinkedIn/email overlap collapses — and, done wrong, where
    // one person ends up with two live cadences pointed at them.
    const li = normLinkedIn(patch.linkedin_url);
    const email = patch.email?.toLowerCase() ?? null;
    const hit = (li && byLinkedIn.get(li)) || (email && byEmail.get(email)) || null;

    if (hit) {
      // The target may itself have come from `leads` (two rows in one table whose profile_url
      // differs only by case or percent-encoding, which the unique index cannot catch) or from
      // `email_prospects`. Say which — they mean different things to a reader.
      const targetKind = hit.legacy_prospect_id ? "email prospect" : "lead";
      stats.merges.push(
        `${patch.full_name ?? "(unnamed)"} — lead "${patch.company ?? "no company"}" ` +
        `→ existing ${targetKind} "${hit.company ?? "no company"}"` +
        `${hit.email ? ` <${hit.email}>` : ""} · matched on ${li && byLinkedIn.get(li) ? "linkedin_url" : "email"}`
      );
      if (dry) { stats.merged += 1; continue; }

      // ⚠ THE TWO THINGS THAT MADE THIS DANGEROUS.
      //
      // (a) HISTORY. The merged contact's touches were reconstructed from whichever row was
      //     processed FIRST. In the real data one duplicate sits at message_count=3 and its
      //     twin at 0 — if the empty row won, the whole sequence would be re-sent to someone
      //     who had already had three messages. Take the max, and mark the extra steps done.
      //
      // (b) PROVENANCE. Overwriting legacy_lead_id with the second row's id dropped the first
      //     one from the ledger, so a RE-RUN would no longer recognise it and would insert it
      //     again as a fresh contact. The backfill would stop being idempotent exactly for the
      //     rows where being idempotent matters most. Keep the first id; record the rest.
      const incoming = legacyHistoryFromLead(l, eventsByLead);
      const { data: existingTouches } = await db.from("touches")
        .select("id, seq, status").eq("contact_id", hit.id).order("seq", { ascending: true });
      const doneNow = (existingTouches ?? []).filter((t) => t.status === "done").length;

      if (incoming.sentCount > doneNow) {
        for (const t of (existingTouches ?? [])) {
          if (t.seq <= incoming.sentCount && t.status !== "done") {
            await db.from("touches")
              // completionStamp(), not incoming.nextDue — a completion is never in the future.
              .update({ status: "done", completed_at: completionStamp(), due_at: null })
              .eq("id", t.id);
          }
        }
      }

      const extra = (hit.channels_extra ?? {}) as Record<string, unknown>;
      const mergedIds = Array.isArray(extra.merged_lead_ids) ? (extra.merged_lead_ids as string[]) : [];
      const keepFirst = Boolean(hit.legacy_lead_id);

      const fill: Record<string, unknown> = keepFirst
        ? { channels_extra: { ...extra, merged_lead_ids: [...mergedIds, patch.legacy_lead_id] } }
        : { legacy_lead_id: patch.legacy_lead_id };

      fill.status = saferStatus(hit.status, patch.status ?? "new");
      // Fill blanks only. The email row is older and generally richer; the lead contributes
      // the LinkedIn identity it alone has.
      if (!hit.linkedin_url && patch.linkedin_url) { fill.linkedin_url = patch.linkedin_url; fill.linkedin_status = "resolved"; }
      if (!hit.linkedin_username && patch.linkedin_username) fill.linkedin_username = patch.linkedin_username;
      if (!hit.headline && patch.headline) fill.headline = patch.headline;
      if (!hit.sector_group && patch.sector_group) fill.sector_group = patch.sector_group;
      if (!hit.profile_snapshot && patch.profile_snapshot) fill.profile_snapshot = patch.profile_snapshot;
      if (patch.language_locked) { fill.language_locked = true; if (patch.language) fill.language = patch.language; }
      if (patch.is_important) fill.is_important = true;

      const { error } = await db.from("contacts").update(fill).eq("id", hit.id);
      if (error) stats.errors.push(`merge ${hit.id}: ${error.message}`);
      else stats.merged += 1;
      continue;
    }

    const tier: ContactTier = b(l.is_important) ? "high_value" : "standard";
    await insertContact(patch, tier, legacyHistoryFromLead(l, eventsByLead));
  }

  return stats;
}
