// The reconciliation report — the gate between "data migrated" and "sending resumed".
//
// Every backfilled contact lands `hold='paused'`, so the import is inert. This module is what
// has to come back green before that changes. It is deliberately a set of COUNTS THAT MUST BE
// ZERO rather than a summary: a summary invites you to skim it, and the failure mode here is
// mailing real people who already had a sequence pointed at them.
//
// Modelled on the MIGRATION_PROBES blocker pattern that lib/brief.ts used to carry — the same
// idea (surface an unsafe state as a blocker on a page Adam actually reads), applied to data
// rather than to DDL.

import { db } from "@/lib/db";
import { fetchAllPages } from "@/lib/supabase";
import { resumeContact } from "@/lib/touches";
import type { Contact, Touch } from "@/lib/types";

export interface Check {
  key: string;
  label: string;
  /** What a failure actually means for Adam, in one sentence. */
  consequence: string;
  ok: boolean;
  count: number;
  /** Must-be-zero checks block the unpause; informational ones never do. */
  blocking: boolean;
  detail?: string[];
}

export interface ReconcileReport {
  at: string;
  checks: Check[];
  /** True only when every blocking check passes. The unpause button reads this. */
  safeToResume: boolean;
  totals: {
    contacts: number;
    paused: number;
    legacyLeads: number;
    legacyProspects: number;
    merged: number;
    touches: number;
    /** Auto sends genuinely landing within the hour, i.e. excluding anything the clamp moves. */
    dueWithinHour: number;
    /** Overdue auto touches that resume will spread forward instead of firing. */
    willBeClamped: number;
  };
}

const NAME = (c: Partial<Contact>) => c.full_name || c.email || c.company || "(unnamed)";

export async function buildReconcileReport(): Promise<ReconcileReport> {
  // COLUMN-PROJECTED. `select("*")` here pulled ~8.4 MB of contact jsonb plus ~11.5 MB of
  // touches on every load of the migration page — about 20 MB uncached, which is precisely the
  // read pattern that exhausted this project's disk IO budget and took it offline for twenty
  // minutes. None of the checks below touch a jsonb blob; they need ids, statuses and dates.
  const contacts = await fetchAllPages<Contact>((f, t) => db.from("contacts")
    .select("id, full_name, email, company, status, hold, hold_note, legacy_lead_id, legacy_prospect_id, channels_extra")
    .range(f, t));
  const touches = await fetchAllPages<Touch>((f, t) => db.from("touches")
    .select("id, contact_id, sequence_key, seq, channel, status, auto, due_at, label")
    .range(f, t));

  const { count: leadCount } = await db.from("leads").select("id", { count: "exact", head: true });
  const { count: prospectCount } = await db.from("email_prospects").select("id", { count: "exact", head: true });

  const suppression = await fetchAllPages<{ email: string }>((f, t) =>
    db.from("email_suppression").select("email").range(f, t));
  const suppressed = new Set(suppression.map((r) => r.email.toLowerCase()));

  const byContact = new Map<string, Touch[]>();
  for (const t of touches) {
    const arr = byContact.get(t.contact_id) ?? [];
    arr.push(t);
    byContact.set(t.contact_id, arr);
  }

  const checks: Check[] = [];
  const nowMs = Date.now();
  const hourMs = nowMs + 60 * 60 * 1000;

  // ── BLOCKING: a suppressed address that isn't marked suppressed ────────────
  const leakedSuppressions = contacts.filter(
    (c) => c.email && suppressed.has(c.email.toLowerCase()) && c.status !== "unsubscribed" && c.email_status !== "unsub" && c.email_status !== "bounced"
  );
  checks.push({
    key: "suppression",
    label: "Suppressed addresses are marked suppressed",
    consequence: "A bounced or unsubscribed address would be mailed again on the first tick after unpause.",
    ok: leakedSuppressions.length === 0,
    count: leakedSuppressions.length,
    blocking: true,
    detail: leakedSuppressions.slice(0, 20).map(NAME),
  });

  // ── BLOCKING: a suppressed contact must have no pending email touch ────────
  const suppressedWithEmailTouch = contacts.filter((c) => {
    if (!c.email || !suppressed.has(c.email.toLowerCase())) return false;
    return (byContact.get(c.id) ?? []).some((t) => t.channel === "email" && t.status === "pending");
  });
  checks.push({
    key: "suppressed_touches",
    label: "No pending email touch on a suppressed address",
    consequence: "The touch would sit in the queue waiting to be clicked, and clicking it would mail someone who opted out.",
    ok: suppressedWithEmailTouch.length === 0,
    count: suppressedWithEmailTouch.length,
    blocking: true,
    detail: suppressedWithEmailTouch.slice(0, 20).map(NAME),
  });

  // ── BLOCKING: exactly one dated pending touch per contact ─────────────────
  // More than one means the reconstruction gave several steps a date, and unpausing would
  // fire them together — the migration-as-a-blast scenario.
  const multiDated = contacts.filter((c) => {
    const dated = (byContact.get(c.id) ?? []).filter((t) => t.status === "pending" && t.due_at);
    return dated.length > 1;
  });
  checks.push({
    key: "multi_dated",
    label: "At most one dated pending touch per contact",
    consequence: "Two dated touches on one person means two messages go out together the moment they resume.",
    ok: multiDated.length === 0,
    count: multiDated.length,
    blocking: true,
    detail: multiDated.slice(0, 20).map((c) => {
      const dated = (byContact.get(c.id) ?? []).filter((t) => t.status === "pending" && t.due_at);
      return `${NAME(c)} — ${dated.length} dated (${dated.map((t) => t.label).join(", ")})`;
    }),
  });

  // ── BLOCKING: every contact accounted for in the ledger ───────────────────
  const withLegacy = contacts.filter((c) => c.legacy_lead_id || c.legacy_prospect_id).length;
  const expected = (leadCount ?? 0) + (prospectCount ?? 0);

  // A merge consumes two legacy rows for one contact, so the arithmetic has to add the
  // absorbed ones back. There are TWO kinds and the first version of this check only counted
  // one of them: a lead merged onto an email prospect (both id columns set), and — the common
  // case in the real data — a lead merged onto another LEAD, whose extra ids live in
  // channels_extra.merged_lead_ids because legacy_lead_id can only hold one.
  const bothIds = contacts.filter((c) => c.legacy_lead_id && c.legacy_prospect_id).length;
  const absorbed = contacts.reduce((n, c) => {
    const ids = (c.channels_extra as Record<string, unknown> | null)?.merged_lead_ids;
    return n + (Array.isArray(ids) ? ids.length : 0);
  }, 0);
  const mergedCount = bothIds + absorbed;
  const accountedFor = withLegacy + mergedCount;
  checks.push({
    key: "row_counts",
    label: "Every legacy row landed somewhere",
    consequence: "A missing row is a person who silently dropped out of the pipeline during the migration.",
    ok: accountedFor >= expected,
    count: Math.max(0, expected - accountedFor),
    blocking: true,
    detail: [
      `${expected} legacy rows (${leadCount ?? 0} leads + ${prospectCount ?? 0} prospects) → ` +
      `${withLegacy} contacts + ${mergedCount} absorbed by a merge (${bothIds} lead↔prospect, ${absorbed} lead↔lead) = ${accountedFor}`,
    ],
  });

  // ── overdue auto touches ───────────────────────────────────────────────────
  //
  // The first version of this check blocked on "nothing is more than a day overdue" — which
  // could never be green, because clearing that backlog is what the resume itself does. It was
  // testing a POST-condition of resume as a PRE-condition, so the gate could never open.
  //
  // What it should catch is an overdue auto touch that NOTHING is going to reschedule. A held
  // contact gets the clamp on resume; an unheld one does not, so an overdue touch there really
  // would fire on the next tick. That is the blocking condition.
  const heldIds = new Set(contacts.filter((c) => c.hold).map((c) => c.id));
  const dayAgo = nowMs - 24 * 60 * 60 * 1000;
  const overdueAuto = touches.filter(
    (t) => t.status === "pending" && t.auto && t.due_at && new Date(t.due_at).getTime() < dayAgo
  );
  const overdueUnclamped = overdueAuto.filter((t) => !heldIds.has(t.contact_id));

  checks.push({
    key: "overdue_unclamped",
    label: "No overdue auto touch outside the migration hold",
    consequence: "A held contact gets rescheduled by the clamp on resume. One that is NOT held does not — its overdue touch fires on the very next tick.",
    ok: overdueUnclamped.length === 0,
    count: overdueUnclamped.length,
    blocking: true,
    detail: overdueUnclamped.slice(0, 20).map((t) => {
      const c = contacts.find((x) => x.id === t.contact_id);
      return `${NAME(c ?? {})} — ${t.label} — due ${t.due_at?.slice(0, 10)}`;
    }),
  });

  checks.push({
    key: "will_be_clamped",
    label: "Overdue touches the clamp will reschedule on resume",
    consequence: "These were already overdue in the old system. Resume spreads them forward rather than firing them together.",
    ok: true,
    count: overdueAuto.length - overdueUnclamped.length,
    blocking: false,
    detail: overdueAuto.slice(0, 20).map((t) => {
      const c = contacts.find((x) => x.id === t.contact_id);
      return `${NAME(c ?? {})} — ${t.label} — due ${t.due_at?.slice(0, 10)}`;
    }),
  });

  // ── INFORMATIONAL: what goes out first ───────────────────────────────────
  // Counted AFTER the clamp, not before. A held contact's overdue touches are all going to be
  // pushed past the spread window on resume, so counting them here as "sends in the first hour"
  // reports a burst that resume itself prevents — the number would be alarming and wrong.
  const dueSoon = touches.filter(
    (t) => t.status === "pending" && t.due_at && new Date(t.due_at).getTime() <= hourMs
      && !heldIds.has(t.contact_id)
  );
  const dueSoonAuto = dueSoon.filter((t) => t.auto);
  checks.push({
    key: "due_soon",
    label: "Sends in the first hour after unpause",
    consequence: "These are the messages that go out first. Read the names before you resume.",
    ok: true,
    count: dueSoonAuto.length,
    blocking: false,
    detail: dueSoonAuto.slice(0, 30).map((t) => {
      const c = contacts.find((x) => x.id === t.contact_id);
      return `${NAME(c ?? {})} — ${t.label}`;
    }),
  });

  // ── INFORMATIONAL: merges, so Adam can eyeball them ──────────────────────
  const merges = contacts.filter((c) => c.legacy_lead_id && c.legacy_prospect_id);
  checks.push({
    key: "merges",
    label: "People who existed in both systems and were merged",
    consequence: "Each of these was one human with two rows. If a merge is wrong, two different people became one.",
    ok: true,
    count: merges.length,
    blocking: false,
    detail: merges.slice(0, 40).map((c) => `${NAME(c)} — ${c.company ?? "no company"} — ${c.email ?? "no email"}`),
  });

  return {
    at: new Date().toISOString(),
    checks,
    safeToResume: checks.filter((c) => c.blocking).every((c) => c.ok),
    totals: {
      contacts: contacts.length,
      paused: contacts.filter((c) => c.hold).length,
      legacyLeads: leadCount ?? 0,
      legacyProspects: prospectCount ?? 0,
      merged: mergedCount,
      touches: touches.length,
      dueWithinHour: dueSoonAuto.length,
      willBeClamped: overdueAuto.length - overdueUnclamped.length,
    },
  };
}

export interface ResumeResult { resumed: number; flattened: number; skipped: number }

/**
 * Lift the migration hold, contact by contact, applying the overdue clamp to each.
 *
 * Refuses to run unless the report is green. That refusal is the point: it is the one place in
 * the whole migration where a mistake becomes irreversible, so it does not take a `force` flag.
 * Contacts held for a reason other than the migration (a real snooze, a suppressed address)
 * keep their hold.
 */
export async function resumeMigratedContacts(): Promise<ResumeResult> {
  const report = await buildReconcileReport();
  if (!report.safeToResume) {
    const failed = report.checks.filter((c) => c.blocking && !c.ok).map((c) => c.label);
    throw new Error(`Reconciliation is not green — refusing to resume. Failing: ${failed.join("; ")}`);
  }

  const migrated = await fetchAllPages<Contact>((f, t) =>
    db.from("contacts").select("*").eq("hold", "paused").range(f, t));

  const out: ResumeResult = { resumed: 0, flattened: 0, skipped: 0 };
  // The slot cursor carries ACROSS contacts. Resetting it per contact would put every first
  // overdue touch in slot 0 and rebuild the pile-up the slots exist to break up.
  let slot = 0;
  for (const c of migrated) {
    // Only the migration's own hold is lifted. A suppressed address stays parked forever.
    if (c.hold_note !== "migrated — awaiting unpause") { out.skipped += 1; continue; }
    const { flattened, nextSlot } = await resumeContact(c.id, { spreadHours: 24, slot });
    slot = nextSlot;
    out.resumed += 1;
    out.flattened += flattened;
  }
  return out;
}
