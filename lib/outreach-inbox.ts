// Reply + bounce detection for the UNIFIED pipeline (`contacts` + `touches`).
//
// WHY THIS FILE EXISTS
// --------------------
// The cron was cut over from the old email-only runner to lib/outreach-day.ts, which sends
// against `contacts`. Reply detection was NOT cut over: runOutreachDay() still called
// syncAllMailboxes(), which matches inbound mail against `email_prospects` rows whose status is
// 'contacted' or 'queued'. The 26 first emails sent through the new pipeline left their legacy
// prospect rows (where one existed at all) on their old status, so none of those people were in
// the match map. Their replies would have been scanned, ignored, and lost — and a missed reply is
// the single most expensive failure in the whole system.
//
// This module supplies the `contacts` half of the answer. It owns NO IMAP code: the connection
// handling, the `since` window, the bounce heuristics and the DSN recipient extraction all stay
// in lib/email-inbox.ts and are driven here through an injected InboxHandler. A fix to the bounce
// regexes lands in both pipelines at once, by construction.

import { markReplied as markValueReplied, takeOffBoard } from "@/lib/value-actions";
import { db } from "@/lib/db";
import { scanMailbox, sendableMailboxes, type InboxHandler, type InboundMail, type SyncResult, type RepliedPerson } from "@/lib/email-inbox";
import { bouncedAddresses, isBounce, isExplicitNo, readReply, type ReplyRead } from "@/lib/email-reply";
import { markReplied, updateContact } from "@/lib/contacts";
import { updateValuePlan } from "@/lib/people";
import { stopSequence } from "@/lib/touches";
import { CLOSED_CONTACT_STATUSES, type Contact } from "@/lib/types";
import type { EmailMailbox } from "@/lib/email";

/**
 * Hard ceiling on the candidate set. This is NOT pagination — it is a refusal to page.
 *
 * The legacy version fetchAllPages()'d `email_prospects` with `select("*")` on every cron tick,
 * pulling every stored reply body across the wire to build a Map of email → row. That pattern is
 * a large part of why this project blew its Supabase egress allowance. Here the query is bounded,
 * projected to the handful of columns the matcher actually reads, and ordered so that if the cap
 * is ever hit it is the coldest threads that fall off the end — never the ones just sent.
 */
const CANDIDATE_LIMIT = 2000;

/** The columns the matcher and the appliers need. Deliberately excludes reply_body / raw / jsonb. */
const CANDIDATE_COLUMNS =
  "id, full_name, company, email, tier, status, thread_message_id, loom_sent_at, reply_intent, last_outbound_at" +
  ",emails,dream100";

/** The subset of a contact this module works with — the projection above, nothing more. */
export type ContactCandidate = Pick<
  Contact,
  "id" | "full_name" | "company" | "email" | "tier" | "status"
  | "thread_message_id" | "loom_sent_at" | "reply_intent" | "last_outbound_at"
> & { emails?: string[] | null; dream100?: boolean };

/**
 * Contacts a reply could plausibly belong to.
 *
 * `thread_message_id IS NOT NULL` is the real test for "we actually started an email thread with
 * this person" — it is written by lib/outreach-send.ts at the moment the first email lands, so it
 * is true for exactly the population at risk and false for the thousands of sourced-but-unsent
 * rows that would otherwise bloat this query.
 *
 * Terminal statuses are excluded: someone already marked `replied` has been recorded, and
 * re-recording them on the next overlapping scan window is the double-count this guards against.
 * An auto-responder puts a contact back to `active`, so they stay eligible for the real reply
 * that follows the out-of-office.
 */
export async function replyCandidates(): Promise<ContactCandidate[]> {
  const { data, error } = await db.from("contacts")
    .select(CANDIDATE_COLUMNS)
    .not("thread_message_id", "is", null)
    .not("email", "is", null)
    .not("status", "in", `(${CLOSED_CONTACT_STATUSES.join(",")})`)
    .order("last_outbound_at", { ascending: false, nullsFirst: false })
    .limit(CANDIDATE_LIMIT);
  if (error) throw new Error(`replyCandidates: ${error.message}`);
  return (data ?? []) as unknown as ContactCandidate[];
}

/** Candidate set keyed by lowercased email — the map the scanner matches against. */
export async function candidatesByEmail(): Promise<Map<string, ContactCandidate>> {
  const map = new Map<string, ContactCandidate>();
  for (const c of await replyCandidates()) {
    if (c.email) map.set(c.email.toLowerCase(), c);
    // a Dream 100 mail goes to all their addresses, and any of them may answer
    for (const e of c.emails ?? []) map.set(e.toLowerCase(), c);
  }
  return map;
}

/**
 * Has this exact inbound message already been stored against this contact?
 *
 * The IMAP `since` window overlaps between runs by design (it reaches back to last_synced_at, and
 * three days on a cold start), so the same message is re-read on the next tick. Without this
 * check an out-of-office — which deliberately leaves the contact `active` and therefore still
 * matchable — would be recorded again on every single run.
 */
async function alreadyRecorded(messageId: string | null, c: ContactCandidate): Promise<boolean> {
  if (!messageId) return false; // no key to dedupe on; `handled()` + status are the only guard
  const { count } = await db.from("messages")
    .select("id", { count: "exact", head: true })
    .eq("contact_id", c.id).eq("direction", "inbound").eq("message_id", messageId);
  return (count ?? 0) > 0;
}

/** Store the inbound message. The WHOLE body, so /outreach/replies can show the conversation
 *  without anyone having to open Zoho. */
async function logInbound(c: ContactCandidate, mail: InboundMail, m: EmailMailbox): Promise<void> {
  const { error } = await db.from("messages").insert({
    contact_id: c.id,
    touch_id: null,
    channel: "email",
    direction: "inbound",
    mailbox_id: m.id,
    subject: mail.subject || null,
    body: mail.full ? mail.full.slice(0, 100_000) : null,
    message_id: mail.messageId,
    in_reply_to: c.thread_message_id,
    status: "received",
  });
  // A duplicate here means another runner beat us to the same message. That is the desired
  // outcome, not an error — swallow it rather than aborting a sync mid-mailbox.
  if (error && !/duplicate key|unique constraint/i.test(error.message)) {
    throw new Error(`logInbound: ${error.message}`);
  }
}

/**
 * Persist what a reply meant and act on it. The contacts-table twin of applyReply().
 *
 *  - "no"          → only in their own explicit words (isExplicitNo): suppressed on the ADDRESS
 *                    (email_suppression survives the row being deleted and re-imported) and the
 *                    contact unsubscribed. No future campaign reaches them.
 *  - "auto_reply"  → recorded, and then explicitly UNDONE: status back to `active`, replied_at
 *                    cleared, sequence left running. An out-of-office is not an answer, and in a
 *                    Swedish August most inbound mail is exactly this — treating it as a reply
 *                    would silently kill the majority of the list and fake a response rate.
 *  - anything else → a live conversation. The sequence stops; Adam takes over.
 */
export async function applyContactReply(
  c: ContactCandidate,
  mail: InboundMail,
  read: ReplyRead,
): Promise<void> {
  await markReplied(c.id, {
    intent: read.intent,
    body: mail.full ? mail.full.slice(0, 20_000) : null,
    snippet: mail.snippet,
  });

  // markReplied() stamps "now". mail.date is when THEY hit send, which is what "waiting since"
  // on /outreach/replies is measuring — a reply that arrived on Friday must not read as fresh
  // because the sync happened to run on Monday.
  const at = mail.date ? mail.date.toISOString() : null;
  await updateContact(c.id, {
    reply_intent_reason: read.reason,
    ...(at ? { replied_at: at, last_inbound_at: at } : {}),
  });

  if (read.intent === "auto_reply") {
    // Recorded above, now put back exactly as it was. Nothing stops.
    await updateContact(c.id, { status: "active", replied_at: null });
    return;
  }

  // only a no in their own explicit words suppresses (12 Nov 2026); a not-now is a live conversation like any other reply
  const no = isExplicitNo(mail.full) && read.intent !== "interested";
  await stopSequence(c.id, no ? "no" : "replied");

  if (no) {
    if (c.email) {
      await db.from("email_suppression")
        .upsert({ email: c.email.toLowerCase(), reason: "replied no" }, { onConflict: "email" });
    }
    await updateContact(c.id, {
      status: "unsubscribed",
      email_status: "unsub",
      unsub_at: new Date().toISOString(),
    });
  }
}

/** Bounce: terminal, and suppressed on the address so no re-import can resurrect it. */
export async function applyContactBounce(c: ContactCandidate, email: string): Promise<void> {
  await db.from("email_suppression")
    .upsert({ email: email.toLowerCase(), reason: "bounced" }, { onConflict: "email" });
  await updateContact(c.id, {
    status: "bounced",
    email_status: "bounced",
    bounced_at: new Date().toISOString(),
  });
  await stopSequence(c.id, "bounced");
}

/** The contacts pipeline expressed as a handler for the shared IMAP scanner.
 *  Exported so scripts/verify-inbox.mts can drive the whole match → record → apply path against
 *  a synthetic message, without opening an IMAP connection or putting anything on the wire. */
export function contactHandler(candidates: Map<string, ContactCandidate>): InboxHandler<ContactCandidate> {
  return {
    // Assistants answer for their boss, and people reply from the address they actually read mail
    // on rather than the one we sourced. From-only matching drops both on the floor.
    matchBody: true,
    match: (email) => candidates.get(email),
    handled: (c) => CLOSED_CONTACT_STATUSES.includes(c.status),
    forget: (email) => { candidates.delete(email); },
    alreadyRecorded,
    async onReply(c, mail, m) {
      await logInbound(c, mail, m);
      // Reported even when it is a robot. The caller decides what to show a human — see the
      // `intent !== "auto_reply"` filter in lib/outreach-day.ts. Dropping it here instead would
      // make the scanned/replies/people numbers stop adding up.
      const report = (intent: RepliedPerson["intent"]): RepliedPerson => ({
        id: c.id,
        name: c.full_name || c.email || c.id,
        company: c.company ?? null,
        email: c.email ?? "",
        snippet: mail.snippet ?? null,
        tier: c.tier ?? null,
        intent,
      });
      // a bounce the scanner's own test missed (an Exchange "Undeliverable", Gmail's Swedish notice) is never a reply: a bounce for the address it names (12 Nov 2026)
      if (isBounce({ from: mail.fromAddr, subject: mail.subject, body: mail.full })) {
        const dead = bouncedAddresses(mail.full, [c.email, ...(c.emails ?? [])]);
        for (const email of dead.length ? dead : c.email ? [c.email] : []) await applyContactBounce(c, email);
        return report("auto_reply");
      }
      const read = await readReply(c, mail.full);
      await applyContactReply(c, mail, read);
      // a Dream 100 card (2 Nov 2026): only their no in so many words takes them off, only a yes is Loom owed; a not-now or anything unclear stays a reply
      // on the card for Adam to answer, and the rounds pause on it (12 Nov 2026)
      const at = (mail.date ?? new Date()).toISOString(), snippet = (mail.snippet ?? "").slice(0, 300);
      // the rule alone, in their own words (19 Nov 2026, Wade Boyd's "Nej tack!" was not read "no" by the model and stayed a reply)
      if (c.dream100 && isExplicitNo(mail.full)) await takeOffBoard(c.id, "They said no by email");
      else if (c.dream100 && read.intent === "interested") await markValueReplied(c.id, { channel: "email", at, snippet });
      else if (c.dream100 && read.intent !== "auto_reply") await updateValuePlan(c.id, { reply: { channel: "email", at, snippet } });
      return report(read.intent);
    },
    async onBounce(c, email) {
      await applyContactBounce(c, email);
    },
  };
}

/**
 * Sync every sendable mailbox against `contacts`.
 *
 * Same SyncResult shape as the legacy syncAllMailboxes(), so lib/outreach-day.ts consumes it
 * unchanged.
 */
/**
 * Wall-clock ceiling for ONE mailbox scan.
 *
 * The ImapFlow timeouts in lib/email-inbox.ts cover a dead socket; this covers the other shape of
 * hang — a connection that stays technically alive while making no useful progress. Four mailboxes
 * therefore cost at most ~8 minutes even in the worst case, which keeps the reply check well
 * inside the gap between cron ticks. A blown deadline is reported like any other mailbox error
 * rather than thrown: one sick mailbox must not cost the day its sending.
 */
const MAILBOX_SCAN_BUDGET_MS = 2 * 60 * 1000;

export async function syncAllMailboxesForContacts(): Promise<SyncResult[]> {
  const mailboxes = await sendableMailboxes();
  const candidates = await candidatesByEmail();
  const out: SyncResult[] = [];
  // Sequential — four simultaneous logins is how you get rate-limited by Zoho.
  for (const m of mailboxes) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      out.push(await Promise.race([
        scanMailbox(m, contactHandler(candidates)),
        new Promise<SyncResult>((resolve) => {
          timer = setTimeout(() => resolve({
            mailbox: m.email, scanned: 0, replies: 0, bounces: 0, people: [],
            error: `scan exceeded ${MAILBOX_SCAN_BUDGET_MS / 1000}s — skipped so the day could continue`,
          }), MAILBOX_SCAN_BUDGET_MS);
        }),
      ]));
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return out;
}

/**
 * The two numbers the Topbar badge shows, over `contacts`.
 *
 * `head: true` means Postgres returns the count and zero rows — no bodies cross the wire, which is
 * what makes this safe to poll from every page on a 60s interval. The badge polling is the exact
 * shape of query that blew the egress cap once already.
 *
 * `replies` excludes auto_reply and no: an out-of-office and a decline are not things to answer.
 */
export async function contactInboxCounts(): Promise<{ replies: number; looms: number }> {
  const actionable = ["interested", "unclear", "not_now"];
  const [replies, looms] = await Promise.all([
    db.from("contacts").select("id", { count: "exact", head: true })
      .eq("status", "replied").in("reply_intent", actionable),
    db.from("contacts").select("id", { count: "exact", head: true })
      .eq("status", "replied").in("reply_intent", actionable)
      .is("loom_sent_at", null),
  ]);
  return { replies: replies.count ?? 0, looms: looms.count ?? 0 };
}
