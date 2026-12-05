// SMTP sending + mailbox assignment/rotation. The app password NEVER lives in the DB or code —
// it's read from the env var named by mailboxSecretEnv(). Sends go out plain-text (best
// deliverability), one thread per prospect owned by a single assigned mailbox.

import nodemailer, { type Transporter } from "nodemailer";
import { supabaseAdmin } from "./supabase";
import { mailboxCurrentCap, mailboxSecretEnv, type EmailMailbox } from "./email";
import { sentTodayByMailbox } from "./email-prospects";
import { signed } from "./outreach-templates";

/** Today's sends recorded by the unified pipeline, for one mailbox. */
async function sentTodayNewByMailbox(mailboxId: string): Promise<number> {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const { count } = await supabaseAdmin.from("messages")
    .select("*", { count: "exact", head: true })
    .eq("mailbox_id", mailboxId).eq("direction", "outbound").eq("status", "sent")
    .gte("created_at", start.toISOString());
  return count ?? 0;
}

const db = supabaseAdmin;

// ── mailbox loading + capacity ───────────────────────────────────────────────
export async function getMailboxes(): Promise<EmailMailbox[]> {
  const { data, error } = await db.from("email_mailboxes").select("*").order("created_at", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as EmailMailbox[];
}

export async function getMailbox(id: string): Promise<EmailMailbox | null> {
  const { data, error } = await db.from("email_mailboxes").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as EmailMailbox) ?? null;
}

export interface MailboxCapacity { mailbox: EmailMailbox; cap: number; sent: number; remaining: number }

/** Per-mailbox remaining capacity today (warm-up cap minus what it already sent). Warming/active only. */
export async function mailboxCapacities(): Promise<MailboxCapacity[]> {
  const mailboxes = (await getMailboxes()).filter((m) => m.status === "active" || m.status === "warming");
  return Promise.all(
    mailboxes.map(async (m) => {
      const cap = mailboxCurrentCap(m);
      // BOTH BOOKS. sentTodayByMailbox() counts `email_messages`; the unified pipeline writes
      // `messages`. Counting only the legacy table meant every send made since the cutover was
      // invisible to the warm-up cap — it reported "120 of 120 left" on a day four had already
      // gone out. On domains that are still warming, a cap that cannot see the sends is not a
      // cap. Drop the first term once email_messages is retired.
      const sent = (await sentTodayByMailbox(m.id)) + (await sentTodayNewByMailbox(m.id));
      return { mailbox: m, cap, sent, remaining: Math.max(0, cap - sent) };
    })
  );
}

/** Total safe sends left across all sendable mailboxes today. */
export async function totalRemainingToday(): Promise<number> {
  return (await mailboxCapacities()).reduce((s, c) => s + c.remaining, 0);
}

/**
 * Pick the mailbox that should own a NEW prospect thread: the sendable mailbox with the most
 * remaining capacity today (least-loaded → even spread). Returns null if all are full/cold.
 * Follow-ups do NOT call this — they reuse the prospect's already-assigned mailbox so a person
 * is never emailed from two different inboxes.
 */
export async function pickMailboxForNewThread(caps?: MailboxCapacity[]): Promise<MailboxCapacity | null> {
  const list = (caps ?? (await mailboxCapacities())).filter((c) => c.remaining > 0);
  if (!list.length) return null;
  list.sort((a, b) => b.remaining - a.remaining);
  return list[0];
}

// ── transporter (cached per mailbox) ─────────────────────────────────────────
const transporters = new Map<string, Transporter>();

export class MissingSecretError extends Error {
  constructor(public envName: string, public email: string) {
    super(`No app password for ${email} — set env var ${envName} (see docs/EMAIL_OUTREACH.md)`);
    this.name = "MissingSecretError";
  }
}

function transporterFor(m: EmailMailbox): Transporter {
  const cached = transporters.get(m.id);
  if (cached) return cached;
  const envName = mailboxSecretEnv(m);
  const pass = process.env[envName];
  if (!pass) throw new MissingSecretError(envName, m.email);
  const port = m.smtp_port ?? 465;
  const t = nodemailer.createTransport({
    host: m.smtp_host ?? "smtppro.zoho.com",
    port,
    secure: port === 465, // 465 = implicit SSL; 587 = STARTTLS
    auth: { user: m.email, pass },
  });
  transporters.set(m.id, t);
  return t;
}

/** Drop a cached transporter (e.g. after rotating a password or a config change). */
export function invalidateTransporter(mailboxId: string): void {
  transporters.delete(mailboxId);
}

export interface SendResult { ok: boolean; messageId: string | null; error?: string; bounced?: boolean }

/**
 * Send one plain-text email from a mailbox. `inReplyTo`/`references` thread follow-ups onto the
 * initial email. Nodemailer surfaces a hard 5xx recipient rejection as an error we flag as a bounce.
 */
export async function sendEmail(m: EmailMailbox, msg: {
  to: string; subject: string; body: string;
  inReplyTo?: string | null; references?: string | null;
  /** false for mail to Adam himself */
  signature?: boolean;
}): Promise<SendResult> {
  let transporter: Transporter;
  try {
    transporter = transporterFor(m);
  } catch (e) {
    if (e instanceof MissingSecretError) return { ok: false, messageId: null, error: e.message };
    throw e;
  }
  const from = m.sender_name ? `${m.sender_name} <${m.email}>` : m.email;
  try {
    const info = await transporter.sendMail({
      from,
      to: msg.to,
      replyTo: m.reply_to || undefined,
      subject: msg.subject,
      text: msg.signature === false ? msg.body : signed(msg.body),
      inReplyTo: msg.inReplyTo || undefined,
      references: msg.references || msg.inReplyTo || undefined,
    });
    const rejected = (info.rejected ?? []) as string[];
    if (rejected.length) return { ok: false, messageId: info.messageId ?? null, error: `rejected: ${rejected.join(",")}`, bounced: true };
    return { ok: true, messageId: info.messageId ?? null };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    // 550/551/553 = mailbox unavailable → treat as a bounce (suppress the address).
    const bounced = /\b55[013]\b|user unknown|mailbox (?:unavailable|not found)|no such user|recipient (?:rejected|address rejected)/i.test(message);
    return { ok: false, messageId: null, error: message, bounced };
  }
}

/** Verify a mailbox's SMTP login without sending (used by the Domains "Test" button). */
export async function verifyMailbox(m: EmailMailbox): Promise<{ ok: boolean; error?: string }> {
  try {
    await transporterFor(m).verify();
    return { ok: true };
  } catch (e) {
    if (e instanceof MissingSecretError) return { ok: false, error: e.message };
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
