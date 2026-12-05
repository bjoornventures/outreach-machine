import type { AngleKey } from "./email-angles";
// Client-safe shared types for the email outreach pipeline (no server-only imports).

export type EmailLanguage = "sv" | "en";

/**
 * Which funnel a prospect belongs to (migration 0014).
 *   service — the original ICP: owner of a trust-sold service business, sold on recognition.
 *   brand   — Nordic DTC / B2B-with-a-product. Different buyer (marketing decision-maker),
 *             different offer (AI production + organic distribution), different copy rules.
 * Defaults to "service" everywhere so the running funnel is unaffected.
 */
export type ProspectSegment = "service" | "brand";

export type EmailProspectStatus =
  | "sourced"        // imported/found, no value copy yet
  | "generated"      // value piece + copy written, ready to queue
  | "queued"         // assigned to a mailbox, waiting to send the initial email
  | "contacted"      // at least the initial email sent; may be mid-sequence
  | "replied"        // they replied → triage (Responded)
  | "booked"         // call booked — the win
  | "bounced"        // hard bounce → suppressed
  | "unsubscribed"   // opted out → suppressed
  | "disqualified"   // not a fit
  | "completed";     // sequence exhausted, no reply

export const EMAIL_PROSPECT_STATUSES: EmailProspectStatus[] = [
  "sourced", "generated", "queued", "contacted", "replied",
  "booked", "bounced", "unsubscribed", "disqualified", "completed",
];

export type EmailSequenceStatus = "active" | "complete" | "replied" | "paused" | "snoozed";

export type EmailProspectSource =
  | "apollo_import"   // CSV upload
  | "apollo_apify"    // Apollo scraper (legacy)
  | "gmaps"           // Google Maps + contact details
  | "linkedin_email"  // LinkedIn ICP search → email finder
  | "meta_ads"        // Meta/FB Ad Library (active advertisers = budget) → email
  | "apify_email"     // generic domain/email finder
  | "allabolag"      // Swedish company registry — sourced ON the affordability band
  | "manual";

/** The generated value piece + composed per-step copy. */
export interface EmailGenerated {
  value_snippet: string;                    // the personalized observation / hook
  language: EmailLanguage;
  steps: { subject: string; body: string }[]; // 3-touch value-first sequence
  angle?: AngleKey;                         // which frame was used (for per-angle reply-rate reads)
  warnings?: string[];                      // rule violations that survived one regeneration
  model?: string;
  generated_at?: string;
}

/** Generated call-prep: tailored interview + discovery questions for the recorded call. */
export interface CallPrep {
  research_notes: string;            // what the AI found worth knowing before the call
  ice_breakers: string[];            // 2–3 genuine ego-openers about their journey
  interview_questions: string[];     // story/background/journey questions (the podcast side)
  discovery_questions: string[];     // business/goals/pain questions (the sell side)
  anchor_question: string;           // the transition question (~75% through the call)
  accent_color?: string | null;      // brand accent scraped from their site → tints interview captions
  generated_at?: string;
}

export interface EmailClip { path?: string; title?: string; note?: string }

export interface EmailProspect {
  id: string;
  email: string;
  full_name: string | null;
  first_name: string | null;
  last_name: string | null;
  title: string | null;
  company: string | null;
  company_domain: string | null;
  website: string | null;
  linkedin_url: string | null;
  location: string | null;
  country: string | null;
  language: EmailLanguage | null;
  industry: string | null;
  source: EmailProspectSource;
  raw: Record<string, unknown> | null;
  status: EmailProspectStatus;
  // ── Brand segment (migration 0014) ──
  segment: ProspectSegment;
  instagram_handle: string | null;
  phone: string | null;
  /** BrandSignals from lib/brand-signals.ts — followers / engagement / video share. */
  signals: Record<string, unknown> | null;
  /** RegistryRecord from lib/brand-registry.ts — the affordability facts (revenue, employees). */
  registry: Record<string, unknown> | null;
  org_number: string | null;
  score: number | null;
  tier: "A" | "B" | "C" | null;
  score_reason: string | null;
  generated: EmailGenerated | null;
  assigned_mailbox_id: string | null;
  sequence_status: EmailSequenceStatus;
  step: number;
  last_sent_at: string | null;
  next_due_at: string | null;
  thread_message_id: string | null;
  thread_subject: string | null;
  replied_at: string | null;
  bounced_at: string | null;
  unsub_at: string | null;
  booked_at: string | null;
  last_reply_snippet: string | null;
  reply_body: string | null;
  reply_intent: "interested" | "not_now" | "no" | "auto_reply" | "unclear" | null;
  reply_intent_reason: string | null;
  loom_url: string | null;
  loom_sent_at: string | null;
  // ── post-Loom sequence (migration 0017) — same copy/cadence as LinkedIn, see lib/email-loom.ts ──
  loom_step: number;                 // follow-ups sent SINCE the Loom (0 = only the Loom went out)
  loom_next_at: string | null;       // when the next one is due; null once the sequence ends
  loom_status: "active" | "replied" | "complete" | "stopped";
  is_important: boolean;
  notes: string | null;
  created_at: string;
  updated_at: string;
  // ── Interview Method (migration 0007) ──
  call_prep: CallPrep | null;
  nurture_step: number;
  nurture_draft: string | null;
  booked_event_uri: string | null;
  booked_at_time: string | null;
  recording_url: string | null;
  recording_status: string | null;
  clips: EmailClip[] | null;
}

export type EmailMessageDirection = "outbound" | "inbound";
export type EmailMessageStatus = "sent" | "failed" | "bounced" | "received";

export interface EmailMessage {
  id: string;
  prospect_id: string;
  mailbox_id: string | null;
  direction: EmailMessageDirection;
  step: number | null;
  subject: string | null;
  body: string | null;
  message_id: string | null;
  in_reply_to: string | null;
  status: EmailMessageStatus;
  error: string | null;
  created_at: string;
}
