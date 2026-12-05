// IMAP reply + bounce detection. Polls each sendable mailbox for new inbound mail, matches the
// sender to someone we contacted → marks them replied (stops the sequence), and detects bounces
// (mailer-daemon / DSN) → suppresses the address. Mirrors the LinkedIn "Sync replies" action.
//
// WHAT LIVES HERE vs lib/outreach-inbox.ts
// ----------------------------------------
// This file owns the IMAP machinery ONLY: connecting, the `since` window, the bounce heuristics,
// pulling the failed recipient out of a DSN body, and the per-mailbox bookkeeping. All of that
// was tuned against real mailboxes and is the part that is expensive to get wrong.
//
// It does NOT own the question "who is this reply from, and what do we do about it". That is
// injected as an `InboxHandler`, because there are now two answers: the legacy `email_prospects`
// pipeline (below, `syncAllMailboxes`) and the unified `contacts` pipeline
// (lib/outreach-inbox.ts, `syncAllMailboxesForContacts`).
//
// The split exists because of a real hole: the cron was cut over to the contacts pipeline while
// reply detection still only looked at `email_prospects`, so the first 26 emails sent through the
// new pipeline had no path by which a reply could be noticed. A missed reply is the most
// expensive failure in this system, so the scanner is shared rather than copied — a fix to the
// bounce heuristics must never land in one pipeline and not the other.

import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { supabaseAdmin, fetchAllPages } from "./supabase";
import { mailboxSecretEnv, type EmailMailbox } from "./email";
import { getMailboxes } from "./email-send";
import { markReplied, markBounced, logMessage } from "./email-prospects";
import { readReply, applyReply } from "./email-reply";
import type { EmailProspect } from "./email-types";

type ReplyIntent = NonNullable<EmailProspect["reply_intent"]>;

const db = supabaseAdmin;
const EMAIL_IN_BODY = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const BOUNCE_FROM = /mailer-daemon|postmaster|mail delivery|delivery subsystem/i;
const BOUNCE_SUBJECT = /undelivered|delivery (?:status notification|failure)|returned mail|failure notice|mail delivery failed/i;

/** Someone who replied in this sync. Captured HERE, at the match, and not by diffing the `replied`
 *  status afterwards: applyReply() moves a "no" to unsubscribed and an out-of-office back to
 *  contacted, so a status diff silently loses exactly the replies worth telling Adam about. */
export interface RepliedPerson {
  id: string; name: string; company: string | null; email: string;
  snippet: string | null; tier: string | null;
  /** What readReply() made of it. `auto_reply` = a robot: counted, but never presented as a lead. */
  intent: ReplyIntent | null;
}

export interface SyncResult { mailbox: string; scanned: number; replies: number; bounces: number; people: RepliedPerson[]; error?: string }

/** One inbound message, already parsed enough for a handler to act on it. */
export interface InboundMail {
  /** Lowercased From address, or "" when the envelope had none. */
  fromAddr: string;
  subject: string;
  /** The sender's Message-ID. The dedupe key — see `alreadyRecorded`. */
  messageId: string | null;
  /** When THEY hit send, not when this sync ran. */
  date: Date | null;
  snippet: string | null;
  full: string;
}

/**
 * The pluggable half of a sync: who a reply belongs to, and what to do about it.
 *
 * The scanner never touches a table directly — every write goes through one of these hooks, so
 * the legacy prospect path and the contacts path can differ completely in their persistence
 * while sharing one battle-tested IMAP loop.
 */
export interface InboxHandler<T> {
  /** Lowercased email → the target this reply belongs to, or undefined for "not ours". */
  match(email: string): T | undefined;
  /** Already dealt with (e.g. status is already `replied`) → the scanner skips it. */
  handled(target: T): boolean;
  /** Drop from the candidate set so a single run can never handle the same person twice. */
  forget(email: string): void;
  /**
   * Also look for a known address anywhere in the message body when the From address is a
   * stranger. Catches assistants, forwards and "reply from my other address". OFF by default:
   * the legacy path has run for months on From-only matching and widening it there would change
   * behaviour nobody asked to change.
   */
  matchBody?: boolean;
  /**
   * Idempotency hook. Returns true if this exact Message-ID has already been recorded, in which
   * case the scanner does nothing. The `since` window is three days wide and overlaps on every
   * tick, so the same message IS re-read on the next run — without this a reply would be
   * double-recorded whenever the target row stayed matchable (an out-of-office does exactly that).
   */
  alreadyRecorded?(messageId: string | null, target: T): Promise<boolean>;
  /** Record the reply. Return the person to report, or null to report nothing. */
  onReply(target: T, mail: InboundMail, mailbox: EmailMailbox): Promise<RepliedPerson | null>;
  /** A DSN named this address as the failed recipient. */
  onBounce(target: T, email: string, mailbox: EmailMailbox): Promise<void>;
}

/**
 * Scan one mailbox and drive `handler` with whatever it finds. This is the whole IMAP surface of
 * the application; nothing else in the codebase opens an IMAP connection.
 *
 * Reads mail newer than the mailbox's last_synced_at, or three days back on a first run.
 */
export async function scanMailbox<T>(m: EmailMailbox, handler: InboxHandler<T>): Promise<SyncResult> {
  const envName = mailboxSecretEnv(m);
  const pass = process.env[envName];
  if (!pass) return { mailbox: m.email, scanned: 0, replies: 0, bounces: 0, people: [], error: `no app password (set ${envName})` };

  const since = m.last_synced_at
    ? new Date(m.last_synced_at)
    : new Date(Date.now() - 3 * 86400000);

  const client = new ImapFlow({
    host: m.imap_host ?? "imappro.zoho.com",
    port: m.imap_port ?? 993,
    secure: true,
    auth: { user: m.email, pass },
    logger: false,
    // ⚠ WITHOUT THESE THE AUTOPILOT HANGS FOR HOURS.
    //
    // ImapFlow's defaults let a half-open Zoho socket sit there effectively forever. On
    // 2026-09-02 the 05:05 tick spent 8776s and the 06:01 tick 6920s, both stuck on step 1
    // ("Checking for replies…", done: 0) while the log filled with "Socket timeout" and
    // "Connection not available". Two ticks then overlapped — and overlapping ticks means two
    // senders against one mailbox cap.
    //
    // The reply check is the cheapest step in the day and must never be the longest. If a mailbox
    // is unreachable, fail it fast and let the run continue: `scanMailbox` already returns its
    // error in SyncResult.error, which surfaces as replies.mailboxErrors.
    connectionTimeout: 20_000,
    greetingTimeout: 10_000,
    socketTimeout: 60_000,
  });
  // a dropped socket is emitted as an "error" event; without a listener it became an uncaughtException in the hub (30 Nov 2026)
  client.on("error", () => { /* surfaced by the awaited call */ });

  let scanned = 0, replies = 0, bounces = 0;
  const people: RepliedPerson[] = [];
  try {
    await client.connect();
    const lock = await client.getMailboxLock("INBOX");
    try {
      for await (const msg of client.fetch({ since }, { envelope: true, source: true })) {
        scanned++;
        const env = msg.envelope;
        const fromAddr = env?.from?.[0]?.address?.toLowerCase() ?? "";
        const subject = env?.subject ?? "";
        const replyMessageId = env?.messageId ?? null;
        const isBounce = BOUNCE_FROM.test(fromAddr) || BOUNCE_SUBJECT.test(subject);

        // 1) Direct reply from someone we contacted.
        let matchedEmail = fromAddr;
        let target = fromAddr ? handler.match(fromAddr) : undefined;

        // Fallback: a known address somewhere in the raw source. Read off the raw bytes rather
        // than a full MIME parse — this runs for every unmatched message, and parsing all of them
        // to find the rare forwarded reply is not worth the CPU.
        if (!target && !isBounce && handler.matchBody) {
          const bodyText = msg.source ? msg.source.toString("latin1") : "";
          for (const raw of new Set((bodyText.match(EMAIL_IN_BODY) ?? []).map((e) => e.toLowerCase()))) {
            const hit = handler.match(raw);
            if (hit) { target = hit; matchedEmail = raw; break; }
          }
        }

        if (target && !handler.handled(target)) {
          if (!(await handler.alreadyRecorded?.(replyMessageId, target))) {
            const { snippet, full } = await parseBody(msg.source);
            const person = await handler.onReply(
              target,
              { fromAddr, subject, messageId: replyMessageId, date: env?.date ?? null, snippet, full },
              m,
            );
            if (person) people.push(person);
            handler.forget(matchedEmail); // don't double-handle in this run
            replies++;
          }
          continue;
        }

        // 2) Bounce / DSN — find the failed recipient among our candidates. The address is in the
        //    body, not the envelope: the DSN is FROM mailer-daemon, about them.
        if (isBounce) {
          const bodyText = msg.source ? msg.source.toString("latin1") : "";
          const hits = new Set((bodyText.match(EMAIL_IN_BODY) ?? []).map((e) => e.toLowerCase()));
          for (const email of hits) {
            const t = handler.match(email);
            if (t) { await handler.onBounce(t, email, m); handler.forget(email); bounces++; }
          }
        }
      }
    } finally {
      lock.release();
    }
    await client.logout();
  } catch (e) {
    try { await client.logout(); } catch {}
    return { mailbox: m.email, scanned, replies, bounces, people, error: e instanceof Error ? e.message : String(e) };
  }

  await db.from("email_mailboxes").update({ last_synced_at: new Date().toISOString() }).eq("id", m.id);
  return { mailbox: m.email, scanned, replies, bounces, people };
}

/** Every mailbox that can send is a mailbox that can receive a reply. */
export async function sendableMailboxes(): Promise<EmailMailbox[]> {
  return (await getMailboxes()).filter((m) => m.status === "active" || m.status === "warming");
}

/**
 * Parse an inbound message into a one-line preview and the full text.
 * The quoted original is stripped from the preview but KEPT in the full body — sometimes the only
 * thing a person writes is inline, above or between the quoted lines.
 */
export async function parseBody(source: Buffer | undefined): Promise<{ snippet: string | null; full: string }> {
  if (!source) return { snippet: null, full: "" };
  try {
    const parsed = await simpleParser(source);
    const text = (parsed.text ?? "").replace(/\r/g, "");
    const line = text.split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith(">"));
    return { snippet: line ? line.slice(0, 240) : null, full: text.trim() };
  } catch {
    return { snippet: null, full: "" };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Legacy path — `email_prospects`
// ─────────────────────────────────────────────────────────────────────────────
// Still wired to /api/email/sync and lib/email-day.ts. The cron no longer runs it (see
// lib/outreach-day.ts) but it must keep working for the population that was contacted before
// the cutover.

/** Active/contacted prospects keyed by lowercased email — the set a reply could belong to. */
async function contactedProspectsByEmail(): Promise<Map<string, EmailProspect>> {
  // Paginated — this map decides whether an incoming reply is recognised at all. A truncated read
  // would silently drop the tail of the contacted list and those replies would go unmatched.
  const data = await fetchAllPages<EmailProspect>((from, to) => db
    .from("email_prospects")
    .select("*")
    .in("status", ["contacted", "queued"])
    .range(from, to));
  const map = new Map<string, EmailProspect>();
  for (const p of data) map.set(p.email.toLowerCase(), p);
  return map;
}

/** The legacy behaviour, expressed as a handler. Semantics are unchanged from before the split. */
function prospectHandler(prospects: Map<string, EmailProspect>): InboxHandler<EmailProspect> {
  return {
    match: (email) => prospects.get(email),
    handled: (p) => p.status === "replied",
    forget: (email) => { prospects.delete(email); },
    async onReply(p, mail, m) {
      // env.date = when THEY hit send, not when this sync ran.
      await markReplied(p.id, mail.snippet, mail.messageId, mail.date);
      // Store the WHOLE message so the Inbox can show it — the 240-char snippet meant every
      // real reply still had to be read in Zoho.
      await logMessage({
        prospect_id: p.id,
        mailbox_id: m.id,
        direction: "inbound",
        subject: mail.subject,
        body: mail.full,
        message_id: mail.messageId,
        status: "received",
      });
      // Read what it means: a "no" gets suppressed, an out-of-office resumes the sequence.
      const read = await readReply(p, mail.full);
      await applyReply(p, mail.full, read);
      return {
        id: p.id,
        name: p.full_name || p.email,
        company: p.company ?? null,
        email: p.email,
        snippet: mail.snippet ?? null,
        tier: p.tier ?? null,
        intent: read.intent ?? null,
      };
    },
    async onBounce(p) {
      await markBounced(p.id, p.email);
    },
  };
}

/** Sync a single mailbox against the legacy prospect table. */
export async function syncMailbox(m: EmailMailbox, prospects: Map<string, EmailProspect>): Promise<SyncResult> {
  return scanMailbox(m, prospectHandler(prospects));
}

/** Sync all sendable mailboxes against the legacy prospect table. */
export async function syncAllMailboxes(): Promise<SyncResult[]> {
  const mailboxes = await sendableMailboxes();
  const prospects = await contactedProspectsByEmail();
  const out: SyncResult[] = [];
  // Sequential — IMAP connections are cheap but we don't want 4 simultaneous logins hammering Zoho.
  for (const m of mailboxes) out.push(await syncMailbox(m, prospects));
  return out;
}
