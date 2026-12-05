import { supabaseAdmin, fetchAllPages } from "./supabase";
import { nextEmailStep, gapsFor } from "./email-sequence";
import { materializePlan, completeEmailTouch } from "./brand-touches";
import type {
  EmailProspect, EmailProspectStatus, EmailMessage, EmailGenerated,
  EmailProspectSource, EmailLanguage, CallPrep, EmailClip, ProspectSegment,
} from "./email-types";
import { EMAIL_PROSPECT_STATUSES } from "./email-types";
import { ensureAccountForProspect } from "./email-accounts";

const db = supabaseAdmin;

// ── prospects ────────────────────────────────────────────────────────────────
// Paginated (see fetchAllPages) — sourcing runs push this table past a single PostgREST page fast,
// and a truncated prospect list looks identical to a complete one.
/** Ordering for prospect lists. "score" = best leads first (score desc, unscored last). */
export type ProspectOrder = "created" | "score";

export async function listProspects(
  opts: { status?: EmailProspectStatus[]; limit?: number; orderBy?: ProspectOrder; segment?: ProspectSegment } = {}
): Promise<EmailProspect[]> {
  return fetchAllPages<EmailProspect>((from, to) => {
    let q = db.from("email_prospects").select("*");
    if (opts.orderBy === "score") {
      // nullsFirst:false keeps unscored leads at the bottom instead of hijacking the top.
      q = q.order("score", { ascending: false, nullsFirst: false });
    }
    q = q.order("created_at", { ascending: false }).range(from, to);
    if (opts.status?.length) q = q.in("status", opts.status);
    if (opts.segment) q = q.eq("segment", opts.segment);
    return q;
  }, { max: opts.limit });
}

export async function getProspect(id: string): Promise<EmailProspect | null> {
  const { data, error } = await db.from("email_prospects").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as EmailProspect) ?? null;
}

export async function updateProspect(id: string, patch: Partial<EmailProspect>): Promise<void> {
  const { error } = await db.from("email_prospects").update(patch).eq("id", id);
  if (error) throw new Error(error.message);
}

export async function setProspectStatus(id: string, status: EmailProspectStatus, patch: Partial<EmailProspect> = {}): Promise<void> {
  await updateProspect(id, { status, ...patch });
}

export interface NewProspect {
  /**
   * ⚠ NULLABLE, and that is the point.
   *
   * This used to be `string`, which quietly made "we found an email for them" a condition of
   * EXISTING. sourceLinkedInWithEmails() therefore threw away every LinkedIn profile whose address
   * the finder could not resolve — people who were perfectly workable on LinkedIn, which is the
   * only channel that has ever booked a call here. The channels are independent: a person can be
   * LinkedIn-only, email-only, or both, and the plan materialises every step either way (the send
   * lane skips an email touch with no address, and the connect board skips a contact with no
   * profile URL). insertProspects() below still drops a null address, because `email_prospects` is
   * keyed on it — that table is the EMAIL lane and nothing else.
   */
  email: string | null;
  full_name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  title?: string | null;
  company?: string | null;
  company_domain?: string | null;
  website?: string | null;
  linkedin_url?: string | null;
  location?: string | null;
  country?: string | null;
  language?: EmailLanguage | null;
  industry?: string | null;
  source: EmailProspectSource;
  raw?: Record<string, unknown> | null;
  // ── Brand segment (migration 0014). Omitted => 'service', the original funnel. ──
  segment?: ProspectSegment;
  instagram_handle?: string | null;
  phone?: string | null;
  signals?: Record<string, unknown> | null;
  registry?: Record<string, unknown> | null;
  org_number?: string | null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Insert prospects, skipping: invalid addresses, ones already in the table, and any on the
 * suppression list (bounced/unsubscribed). Returns { inserted, skipped, suppressed }.
 */
export async function insertProspects(rows: NewProspect[]): Promise<{ inserted: number; duplicates: number; suppressed: number; invalid: number }> {
  const clean = rows
    .map((r) => ({ ...r, email: (r.email || "").trim().toLowerCase() }))
    .filter((r) => r.email);
  const valid = clean.filter((r) => EMAIL_RE.test(r.email));
  const invalid = clean.length - valid.length;
  if (!valid.length) return { inserted: 0, duplicates: 0, suppressed: 0, invalid };

  // Dedup within the incoming batch first (last-write-wins).
  // The address is non-null from here down: `clean` dropped every falsy one above.
  const byEmail = new Map<string, NewProspect & { email: string }>();
  for (const r of valid) byEmail.set(r.email, r);
  const emails = [...byEmail.keys()];

  // Filter out already-present + suppressed addresses.
  const [existing, suppressedSet] = await Promise.all([
    existingEmails(emails),
    suppressedEmails(emails),
  ]);
  const toInsert = [...byEmail.values()].filter((r) => !existing.has(r.email) && !suppressedSet.has(r.email));
  const duplicates = emails.filter((e) => existing.has(e)).length;
  const suppressed = emails.filter((e) => suppressedSet.has(e)).length;
  if (!toInsert.length) return { inserted: 0, duplicates, suppressed, invalid };

  const insertRows = toInsert.map((r) => ({
    email: r.email,
    full_name: (r.full_name ?? [r.first_name, r.last_name].filter(Boolean).join(" ")) || null,
    first_name: r.first_name ?? null,
    last_name: r.last_name ?? null,
    title: r.title ?? null,
    company: r.company ?? null,
    company_domain: r.company_domain ?? null,
    website: r.website ?? null,
    linkedin_url: r.linkedin_url ?? null,
    location: r.location ?? null,
    country: r.country ?? null,
    language: r.language ?? null,
    industry: r.industry ?? null,
    source: r.source,
    raw: r.raw ?? null,
    status: "sourced" as EmailProspectStatus,
    // Brand segment (migration 0014). Absent => 'service', so existing importers are unaffected.
    segment: r.segment ?? "service",
    instagram_handle: r.instagram_handle ?? null,
    phone: r.phone ?? null,
    signals: r.signals ?? null,
    registry: r.registry ?? null,
    org_number: r.org_number ?? null,
  }));

  // ignoreDuplicates guards the unique(email) index against a race with a parallel import.
  const { data, error } = await db
    .from("email_prospects")
    .upsert(insertRows, { onConflict: "email", ignoreDuplicates: true })
    .select("id");
  if (error) throw new Error(error.message);
  return { inserted: data?.length ?? 0, duplicates, suppressed, invalid };
}

function chunk<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

async function existingEmails(emails: string[]): Promise<Set<string>> {
  const seen = new Set<string>();
  for (const batch of chunk(emails, 100)) {
    const { data } = await db.from("email_prospects").select("email").in("email", batch);
    for (const r of data ?? []) seen.add((r as { email: string }).email);
  }
  return seen;
}

async function suppressedEmails(emails: string[]): Promise<Set<string>> {
  const seen = new Set<string>();
  for (const batch of chunk(emails, 100)) {
    const { data } = await db.from("email_suppression").select("email").in("email", batch);
    for (const r of data ?? []) seen.add((r as { email: string }).email);
  }
  return seen;
}

// ── generated copy ───────────────────────────────────────────────────────────
export async function saveGenerated(id: string, generated: EmailGenerated): Promise<void> {
  await updateProspect(id, {
    generated,
    language: generated.language,
    status: "generated",
  });
}

// ── scoring ──────────────────────────────────────────────────────────────────
/** Save a score; disqualified OR tier C drop out of the pipeline (status → disqualified). */
export async function saveScore(id: string, s: { total: number; tier: "A" | "B" | "C"; reason: string; disqualified: boolean }): Promise<void> {
  const patch: Partial<EmailProspect> = { score: s.total, tier: s.tier, score_reason: s.reason };
  if (s.disqualified || s.tier === "C") patch.status = "disqualified";
  await updateProspect(id, patch);
}

// ── call prep ────────────────────────────────────────────────────────────────
export async function saveCallPrep(id: string, prep: CallPrep): Promise<void> {
  await updateProspect(id, { call_prep: prep });
}

// ── relentless nurture (replied → keep chasing until booked) ──────────────────
export async function saveNurtureDraft(id: string, draft: string): Promise<void> {
  await updateProspect(id, { nurture_draft: draft });
}
/** Advance nurture after a nudge is sent: bump the counter, schedule the next in `gapDays`. */
export async function advanceNurture(id: string, step: number, gapDays: number): Promise<void> {
  await updateProspect(id, {
    nurture_step: step,
    nurture_draft: null,
    next_due_at: new Date(Date.now() + gapDays * 86400000).toISOString(),
  });
}

// ── booking (Calendly) ───────────────────────────────────────────────────────
export async function markBookedFromCalendly(id: string, eventUri: string, startTime: string | null): Promise<void> {
  await updateProspect(id, {
    status: "booked", sequence_status: "complete", next_due_at: null,
    booked_at: new Date().toISOString(), booked_event_uri: eventUri, booked_at_time: startTime,
  });
  // A booked call earns an account — that's what puts them on the Prospects tab with the rest of the
  // pipeline instead of stranding them inside the Email section. Never block the booking on it.
  try {
    const p = await getProspect(id);
    if (p) await ensureAccountForProspect(p);
  } catch { /* the daily run re-ensures every booked prospect anyway */ }
}

// ── recording / clips ────────────────────────────────────────────────────────
export async function setRecording(id: string, url: string | null, status: string): Promise<void> {
  await updateProspect(id, { recording_url: url, recording_status: status });
}
export async function saveClips(id: string, clips: EmailClip[], status = "clipped"): Promise<void> {
  await updateProspect(id, { clips, recording_status: status });
}

// ── suppression ──────────────────────────────────────────────────────────────
export async function suppress(email: string, reason: string): Promise<void> {
  const { error } = await db.from("email_suppression").upsert({ email: email.trim().toLowerCase(), reason }, { onConflict: "email" });
  if (error) throw new Error(error.message);
}

// ── message log ──────────────────────────────────────────────────────────────
export async function logMessage(m: {
  prospect_id: string; mailbox_id: string | null; direction: "outbound" | "inbound";
  step?: number | null; subject?: string | null; body?: string | null;
  message_id?: string | null; in_reply_to?: string | null;
  status: EmailMessage["status"]; error?: string | null;
}): Promise<void> {
  const { error } = await db.from("email_messages").insert({
    prospect_id: m.prospect_id, mailbox_id: m.mailbox_id, direction: m.direction,
    step: m.step ?? null, subject: m.subject ?? null, body: m.body ?? null,
    message_id: m.message_id ?? null, in_reply_to: m.in_reply_to ?? null,
    status: m.status, error: m.error ?? null,
  });
  if (error) throw new Error(error.message);
}

export async function getMessages(prospectId: string): Promise<EmailMessage[]> {
  const { data, error } = await db.from("email_messages").select("*").eq("prospect_id", prospectId).order("created_at", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as EmailMessage[];
}

/** Outbound emails a mailbox has SENT today (for the warm-up daily cap). */
/** Total outbound sent today across ALL mailboxes — backs the account-wide daily budget. */
export async function sentTodayTotal(): Promise<number> {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const { count, error } = await db
    .from("email_messages")
    .select("*", { count: "exact", head: true })
    .eq("direction", "outbound")
    .eq("status", "sent")
    .gte("created_at", start.toISOString());
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/**
 * First-touches sent today (step 1). This is the number that actually controls pace: the total
 * send count is a lagging consequence of it, since every new prospect drags two follow-ups behind
 * it. Capping only the total would let day 1 fire the whole budget as initials.
 */
export async function initialsSentToday(): Promise<number> {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const { count, error } = await db
    .from("email_messages")
    .select("*", { count: "exact", head: true })
    .eq("direction", "outbound")
    .eq("status", "sent")
    .eq("step", 1)
    .gte("created_at", start.toISOString());
  if (error) throw new Error(error.message);
  return count ?? 0;
}

export async function sentTodayByMailbox(mailboxId: string): Promise<number> {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const { count, error } = await db
    .from("email_messages")
    .select("*", { count: "exact", head: true })
    .eq("mailbox_id", mailboxId)
    .eq("direction", "outbound")
    .eq("status", "sent")
    .gte("created_at", start.toISOString());
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/**
 * Record a successful send: log the message and advance the sequence (step++, next_due, status).
 * For step 1 it also pins the thread Message-ID + subject so follow-ups thread onto the same email.
 */
export async function recordSent(args: {
  prospect: EmailProspect; mailbox_id: string; step: number;
  subject: string; body: string; message_id: string | null; in_reply_to: string | null;
}): Promise<void> {
  const { prospect, mailbox_id, step, subject, body, message_id, in_reply_to } = args;
  const at = new Date().toISOString();
  await logMessage({
    prospect_id: prospect.id, mailbox_id, direction: "outbound",
    step, subject, body, message_id, in_reply_to, status: "sent",
  });
  const { next_followup_at, sequence_status } = nextEmailStep(at, step, gapsFor(prospect.segment));
  const patch: Partial<EmailProspect> = {
    status: "contacted",
    step,
    last_sent_at: at,
    next_due_at: next_followup_at,
    // computeFollowup only ever yields 'active' | 'complete'; narrow the wider LinkedIn type.
    sequence_status: sequence_status as EmailProspect["sequence_status"],
    assigned_mailbox_id: mailbox_id,
  };
  if (step === 1) {
    patch.thread_message_id = message_id;
    patch.thread_subject = subject;
  }
  await updateProspect(prospect.id, patch);

  // Brands run a six-touch multi-channel plan, not just three emails. The day-0 send is the anchor
  // for the whole schedule, so the plan is materialised here rather than at generate time — a
  // prospect whose copy was written but never sent has no schedule to be late for.
  // Failures are swallowed: the email HAS gone out, and losing the timeline must never make the
  // send look failed and get retried.
  if (prospect.segment === "brand") {
    try {
      if (step === 1) await materializePlan(prospect.id, at);
      await completeEmailTouch(prospect.id, step);
    } catch (e) {
      console.error(`brand touch plan failed for ${prospect.company ?? prospect.email}:`, e instanceof Error ? e.message : e);
    }
  }
}

export async function recordFailure(prospectId: string, mailboxId: string | null, step: number, reason: string): Promise<void> {
  await logMessage({
    prospect_id: prospectId, mailbox_id: mailboxId, direction: "outbound",
    step, status: "failed", error: reason,
  });
}

// ── outcome transitions ──────────────────────────────────────────────────────
/**
 * `receivedAt` is the Date header off their actual email. Without it `replied_at` recorded when the
 * IMAP sync happened to run, which with no cron installed drifted days from when they actually
 * wrote — the Oneflow reply showed as 08-07 because that's when sync ran, not when he sent it.
 */
export async function markReplied(
  id: string, snippet?: string | null, replyMessageId?: string | null, receivedAt?: Date | string | null,
): Promise<void> {
  const at = receivedAt ? new Date(receivedAt) : null;
  const repliedAt = at && !Number.isNaN(at.getTime()) ? at.toISOString() : new Date().toISOString();
  await updateProspect(id, {
    status: "replied", sequence_status: "replied", next_due_at: null,
    replied_at: repliedAt, last_reply_snippet: snippet ?? null,
  });
  await logMessage({
    prospect_id: id, mailbox_id: null, direction: "inbound",
    body: snippet ?? null, message_id: replyMessageId ?? null, status: "received",
  });
}

export async function markBounced(id: string, email: string): Promise<void> {
  await updateProspect(id, { status: "bounced", sequence_status: "complete", next_due_at: null, bounced_at: new Date().toISOString() });
  await suppress(email, "bounced");
}

export async function markUnsubscribed(id: string, email: string): Promise<void> {
  await updateProspect(id, { status: "unsubscribed", sequence_status: "complete", next_due_at: null, unsub_at: new Date().toISOString() });
  await suppress(email, "unsubscribed");
}

export async function markBooked(id: string): Promise<void> {
  await updateProspect(id, { status: "booked", sequence_status: "complete", next_due_at: null, booked_at: new Date().toISOString() });
}

export async function markDisqualified(id: string): Promise<void> {
  await updateProspect(id, { status: "disqualified", sequence_status: "complete", next_due_at: null });
}

export async function snoozeProspect(id: string, days = 7): Promise<void> {
  const until = new Date(Date.now() + days * 86400000).toISOString();
  await updateProspect(id, { sequence_status: "snoozed", next_due_at: until });
}

// ── counts (exact, head-count — not bounded by the row-fetch cap) ─────────────
const countQ = (q: PromiseLike<{ count: number | null }>) => q.then((r) => r.count ?? 0);
const base = () => db.from("email_prospects").select("*", { count: "exact", head: true });

export async function statusCounts(): Promise<Record<string, number>> {
  const entries = await Promise.all(
    EMAIL_PROSPECT_STATUSES.map(async (s) => [s, await countQ(base().eq("status", s))] as const)
  );
  return Object.fromEntries(entries);
}

export async function funnelCounts(): Promise<{
  total: number; generated: number; contacted: number; replied: number; booked: number; bounced: number;
}> {
  const [total, generated, contacted, replied, booked, bounced] = await Promise.all([
    countQ(base()),
    countQ(base().in("status", ["generated", "queued"])),
    countQ(base().in("status", ["contacted", "replied", "booked", "completed"])),
    countQ(base().in("status", ["replied", "booked"])),
    countQ(base().eq("status", "booked")),
    countQ(base().eq("status", "bounced")),
  ]);
  return { total, generated, contacted, replied, booked, bounced };
}
