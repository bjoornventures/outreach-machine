export type EmailStatus = "pending" | "warming" | "active" | "paused";

export interface EmailDomain {
  id: string;
  domain: string;
  provider: string | null;
  status: EmailStatus;
  warmup_started_on: string | null;
  target_daily_per_mailbox: number;
  notes: string | null;
  created_at: string;
}

export interface EmailMailbox {
  id: string;
  domain_id: string;
  email: string;
  sender_name: string | null;
  status: EmailStatus;
  warmup_started_on: string | null;
  target_daily: number;
  notes: string | null;
  created_at: string;
  // ── sending config (migration 0006; may be absent on rows created before it) ──
  smtp_host?: string | null;
  smtp_port?: number | null;
  imap_host?: string | null;
  imap_port?: number | null;
  secret_env?: string | null;      // env var holding the app password (name only — never the value)
  reply_to?: string | null;
  last_synced_at?: string | null;
}

/**
 * The env var NAME that holds a mailbox's SMTP/IMAP app password. Explicit `secret_env`
 * wins; otherwise it's derived from the address so no secret ever lives in the DB or code.
 * e.g. you@yourbrand.example → SMTP_PASS_ADAM_BJOORN_VENTURES_COM
 */
export function mailboxSecretEnv(m: Pick<EmailMailbox, "email" | "secret_env">): string {
  if (m.secret_env && m.secret_env.trim()) return m.secret_env.trim();
  return "SMTP_PASS_" + m.email.toUpperCase().replace(/[^A-Z0-9]/g, "_");
}

// Warm-up ramp: cold mailboxes must not blast at full volume or they burn.
// Standard-ish curve — start ~5/day, ramp linearly to the target over ~30 days.
const WARMUP_START = 5;
const WARMUP_DAYS = 30;

function daysSince(dateStr: string | null): number {
  if (!dateStr) return 0;
  const start = new Date(dateStr + "T00:00:00").getTime();
  return Math.max(0, Math.floor((Date.now() - start) / 86400000));
}

/** How many emails this mailbox can SAFELY send today, given its warm-up stage. */
export function mailboxCurrentCap(m: Pick<EmailMailbox, "status" | "warmup_started_on" | "target_daily">): number {
  if (m.status === "active") return m.target_daily;
  if (m.status === "paused" || m.status === "pending") return 0;
  // warming
  if (!m.warmup_started_on) return WARMUP_START;
  const days = daysSince(m.warmup_started_on);
  const cap = Math.round(WARMUP_START + (m.target_daily - WARMUP_START) * Math.min(days / WARMUP_DAYS, 1));
  return Math.max(0, Math.min(m.target_daily, cap));
}

/** Warm-up progress 0..1 for a mailbox (or domain by proxy). */
export function warmupProgress(status: EmailStatus, warmupStartedOn: string | null): number {
  if (status === "active") return 1;
  if (status !== "warming" || !warmupStartedOn) return 0;
  return Math.min(daysSince(warmupStartedOn) / WARMUP_DAYS, 1);
}

export interface DomainWithCapacity extends EmailDomain {
  mailboxes: EmailMailbox[];
  current_daily_cap: number;   // sum of safe sends today across mailboxes
  target_daily_cap: number;    // sum of target sends across non-paused mailboxes
  warmup_day: number | null;   // days into warm-up (domain-level)
}

export function withCapacity(domain: EmailDomain, mailboxes: EmailMailbox[]): DomainWithCapacity {
  const current = mailboxes.reduce((s, m) => s + mailboxCurrentCap(m), 0);
  const target = mailboxes.filter((m) => m.status !== "paused").reduce((s, m) => s + m.target_daily, 0);
  return {
    ...domain,
    mailboxes,
    current_daily_cap: current,
    target_daily_cap: target,
    warmup_day: domain.warmup_started_on ? daysSince(domain.warmup_started_on) : null,
  };
}
