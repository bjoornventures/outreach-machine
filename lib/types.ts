// Client-safe shared types (no server-only imports). Re-exported by lib/supabase.ts.

export type LeadStatus =
  | "sourced"
  | "to_contact"       // manual contact you've added but not yet reached out to (shows in Track "To reach out")
  | "connect_queued"
  | "connect_sent"
  | "accepted"
  | "scored"
  | "message_queued"
  | "message_sent"
  | "replied"
  | "loom_queued"
  | "call_booked"
  | "declined"
  | "closed"
  | "disqualified";

export const LEAD_STATUSES: LeadStatus[] = [
  "sourced", "to_contact", "connect_queued", "connect_sent", "accepted", "scored",
  "message_queued", "message_sent", "replied", "loom_queued", "call_booked", "declined", "closed", "disqualified",
];

export type LeadSource = "mcp_search" | "mcp_sidebar" | "apify_search" | "salesnav" | "manual" | "screenshot";

export type Channel = "linkedin" | "email" | "x" | "whatsapp" | "other";
export const CHANNELS: Channel[] = ["linkedin", "email", "x", "whatsapp", "other"];

export type SequenceStatus = "active" | "complete" | "replied" | "paused" | "snoozed" | "saved";
/** State of the post-Loom sequence (lib/loom-followup.ts). */
export type LoomStatus = "active" | "replied" | "complete" | "stopped";

/**
 * Can we actually READ this person's profile?
 *
 * Screenshot/manual imports carry no real URL (they get a `manual:<channel>:<uuid>` placeholder so
 * the column stays unique). Building a kit for one of those is worse than not building it: with no
 * profile to scrape, the company is resolved from the NAME alone, and the banner comes out in some
 * other company's brand colours. Shared by the pipeline and the UI so both agree on who is buildable.
 */
export function hasUsableProfileUrl(lead: { profile_url?: string | null }): boolean {
  const u = lead.profile_url?.trim();
  return !!u && /^https?:\/\//i.test(u) && !u.toLowerCase().startsWith("manual:");
}

export interface Lead {
  id: string;
  full_name: string;
  headline: string | null;
  company: string | null;
  profile_url: string; // DB column is nullable (manual contacts), but every insert path sets it
  linkedin_username: string | null;
  degree: string | null;
  source: LeadSource;
  location: string | null;
  country: string | null;
  // The DM language, decided by profile location. Adam can flip it on the Send card.
  language: "sv" | "en" | null;
  // True once Adam has flipped `language` by hand (migration 0013). Auto-recompute skips locked
  // leads; everything else is re-derived from the profile whenever enrichment refreshes, so a flag
  // written before the location arrived can no longer freeze a Swede on an English DM.
  language_locked: boolean | null;
  // Manual override for the BANNER + profile-rewrite language (migration 0010). Null = auto-detect
  // from what they write (lib/copy.ts:languageFromPosts). Set only when Adam disagrees with it.
  banner_language: "sv" | "en" | null;
  status: LeadStatus;
  sector_group: string | null;
  connect_sent_at: string | null;
  accepted_at: string | null;
  raw_profile: Record<string, unknown> | null;
  // Raw HarvestAPI search payload cached at source time (migration 0008). Null for leads sourced
  // before that migration — those fall back to a live profile scrape at qualify.
  search_profile: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
  // ── follow-up agenda (migration 0002) ──
  channel: Channel;
  contact_handle: string | null;
  is_important: boolean;
  is_warm: boolean;
  warm_at: string | null;
  warm_note: string | null;
  loom_sent: boolean;
  loom_sent_at: string | null;
  last_messaged_at: string | null;
  message_count: number;
  next_followup_at: string | null;
  sequence_status: SequenceStatus | null;
  // ── post-Loom sequence (migration 0011) ──
  // Deliberately separate from message_count/next_followup_at above: a lead runs the DM cadence
  // first and the Loom cadence after, so one shared counter would make "follow-up 2" mean two
  // different messages depending on history.
  loom_step: number;                 // follow-ups sent SINCE the Loom (0 = only the Loom went out)
  loom_next_at: string | null;       // when the next one is due; null = nothing scheduled
  loom_status: LoomStatus | null;
}

export interface ScoreBreakdown {
  social_presence?: number;
  profile_packaging?: number;
  buying_power?: number;
  role?: number;
  company_size?: number;
  business_model?: number;
  content_potential?: number;
  industry_expertise?: number;
  [key: string]: number | undefined;
}

export type LeadTier = "A" | "B" | "C";

export interface LeadScore {
  id: string;
  lead_id: string;
  total: number;
  tier: LeadTier;
  breakdown: ScoreBreakdown;
  disqualified: boolean;
  reason: string | null;
  scored_at: string;
}

export type AssetType = "banner" | "profile_copy" | "message";

export interface Asset {
  id: string;
  lead_id: string;
  type: AssetType;
  content: string;
  variant: number;
  created_at: string;
}

export type OutreachEventType =
  | "sourced" | "connect_sent" | "connect_failed" | "accepted"
  | "scored" | "dm_sent" | "dm_failed" | "follow_up_sent" | "loom_sent" | "loom_followup_sent" | "value_provided"
  | "profile_polled" | "replied" | "call_booked" | "closed";

export interface OutreachEvent {
  id: string;
  lead_id: string;
  event: OutreachEventType;
  at: string;
  meta: Record<string, unknown> | null;
}

export interface RunProgress {
  phase?: string;
  pct?: number;
  partialOutput?: string;
  label?: string;
  [key: string]: unknown;
}

export interface AgentRun {
  id: string;
  kind: string;
  args: Record<string, unknown> | null;
  status: "running" | "done" | "error";
  output: string | null;
  error: string | null;
  progress: RunProgress | null;
  started_at: string;
  completed_at: string | null;
}

export interface OutreachSettings {
  id: string;
  daily_connect_cap: number;
  weekly_connect_cap: number;
  score_weights: ScoreBreakdown;
  search_templates: Record<string, string>;
  kill_switch: boolean;
  followup_gaps: number[];
  // Post-Loom cadence (migration 0011). Separate from followup_gaps: that's the pre-Loom DM
  // sequence, this is the relentless one that runs after the Loom until a call or an explicit no.
  loom_followup_gap_days: number;
  loom_followup_steps: number;
  manual_messages_sent: number;
  manual_replies: number;
  manual_looms_sent: number;
  updated_at: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// The unified outreach model (migration 0019). Client-safe.
// ─────────────────────────────────────────────────────────────────────────────
//
// One row per person, whatever channel found them. Replaces the three-way split where the
// same human could exist as a `leads` row, an `email_prospects` row and an `accounts` row
// with nothing linking them.

export type ContactTier = "standard" | "high_value";
export const CONTACT_TIERS: ContactTier[] = ["standard", "high_value"];

export type ContactSegment = "service" | "brand" | "person";

export type ContactStatus =
  | "new" | "enriching" | "scored" | "ready" | "active"
  | "replied" | "booked" | "bounced" | "unsubscribed" | "disqualified" | "completed";

/** Statuses where the sequence is over — chasing these is how you lose someone. */
export const CLOSED_CONTACT_STATUSES: ContactStatus[] = [
  "replied", "booked", "bounced", "unsubscribed", "disqualified", "completed",
];

/** Parking. Orthogonal to status, so it never has to be encoded into it. */
export type ContactHold = "paused" | "snoozed" | "saved";

export type EmailStatus = "unknown" | "found" | "valid" | "risky" | "invalid" | "bounced" | "unsub";
export type LinkedInStatus = "none" | "searching" | "resolved" | "requested" | "connected" | "failed";
export type InstagramStatus = "none" | "searching" | "found" | "engaged" | "messaged" | "failed";
export type PhoneStatus = "none" | "searching" | "found" | "invalid";

export interface Contact {
  id: string;
  full_name: string | null;
  first_name: string | null;
  last_name: string | null;
  title: string | null;
  headline: string | null;
  company: string | null;
  company_domain: string | null;
  org_number: string | null;
  website: string | null;
  location: string | null;
  country: string | null;
  industry: string | null;
  sector_group: string | null;
  language: "sv" | "en" | null;
  language_locked: boolean;

  email: string | null;
  email_status: EmailStatus;
  linkedin_url: string | null;
  linkedin_username: string | null;
  linkedin_status: LinkedInStatus;
  /** When the connection request was marked sent — the day counter behind /track's pacing. */
  linkedin_requested_at: string | null;
  instagram_handle: string | null;
  instagram_status: InstagramStatus;
  phone: string | null;
  phone_status: PhoneStatus;
  channels_extra: Record<string, unknown> | null;

  /** The LANE. Not the fit grade — that is `score_tier`. */
  tier: ContactTier;
  segment: ContactSegment;
  score: number | null;
  score_tier: "A" | "B" | "C" | null;
  score_reason: string | null;
  score_breakdown: Record<string, unknown> | null;
  disqualified: boolean;

  status: ContactStatus;
  hold: ContactHold | null;
  hold_until: string | null;
  hold_note: string | null;
  is_important: boolean;

  source: string;
  raw: Record<string, unknown> | null;
  signals: Record<string, unknown> | null;
  registry: Record<string, unknown> | null;
  profile_snapshot: Record<string, unknown> | null;
  generated: Record<string, unknown> | null;
  prep: Record<string, unknown> | null;

  assigned_mailbox_id: string | null;
  thread_message_id: string | null;
  thread_subject: string | null;

  replied_at: string | null;
  reply_intent: "interested" | "not_now" | "no" | "auto_reply" | "unclear" | null;
  reply_intent_reason: string | null;
  reply_body: string | null;
  last_reply_snippet: string | null;
  bounced_at: string | null;
  unsub_at: string | null;
  booked_at: string | null;
  loom_url: string | null;
  loom_sent_at: string | null;
  last_outbound_at: string | null;
  last_inbound_at: string | null;

  legacy_lead_id: string | null;
  legacy_prospect_id: string | null;

  notes: string | null;
  created_at: string;
  updated_at: string;
}

export type TouchChannel =
  | "email" | "linkedin_connect" | "linkedin_dm"
  | "instagram_dm" | "instagram_engage" | "phone" | "task";

/** `claimed` is the send interlock: taken before any network I/O, released on failure. */
export type TouchStatus = "pending" | "claimed" | "done" | "skipped" | "failed";

export interface Touch {
  id: string;
  contact_id: string;
  sequence_key: string;
  seq: number;
  channel: TouchChannel;
  day_offset: number;
  label: string;
  hint: string | null;
  auto: boolean;
  template_key: string | null;
  depends_on_seq: number | null;
  depends_on_outcome: string | null;
  status: TouchStatus;
  outcome: string | null;
  note: string | null;
  /** null = the sequence has not been anchored yet. A pre-created connect touch sits here. */
  due_at: string | null;
  claimed_at: string | null;
  completed_at: string | null;
  created_at: string;
}

export interface OutreachMessage {
  id: string;
  contact_id: string;
  touch_id: string | null;
  channel: string;
  direction: "outbound" | "inbound";
  mailbox_id: string | null;
  seq: number | null;
  subject: string | null;
  body: string | null;
  message_id: string | null;
  in_reply_to: string | null;
  status: "sent" | "failed" | "bounced" | "received";
  error: string | null;
  created_at: string;
}

/** A due touch joined to the person it belongs to — what the Do-now queue renders. */
export interface DueTouch extends Touch {
  full_name: string | null;
  company: string | null;
  email: string | null;
  phone: string | null;
  linkedin_url: string | null;
  instagram_handle: string | null;
  website: string | null;
  language: "sv" | "en" | null;
  contact_tier: ContactTier;
  score_tier: "A" | "B" | "C" | null;
  /** Non-null when the touch is visible but not workable, e.g. "Waiting on step 3". */
  blocked_reason: string | null;
}
