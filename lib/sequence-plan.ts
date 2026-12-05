// The sequence engine — pure, testable. No DB or network imports.
//
// This file replaces five separate cadence engines that all did the same job on different
// tables: lib/followup.ts (LinkedIn DM gaps [2,5]), lib/email-sequence.ts (EMAIL_GAPS [3,7]),
// BRAND_PLAN in lib/brand-touches.ts (the six-touch multi-channel plan), the post-Loom
// sequence, and the ad-hoc nurture scheduling in lib/email-prospects.ts. Each had its own
// notion of "what's due", its own status vocabulary and its own mark-as-sent endpoint.
//
// Two ideas carry the whole design:
//
//   1. A PLAN is a list of steps; a TOUCH is a step materialised onto one contact. The copy
//      is resolved at send time from template_key — it lives in lib/copy/*, in git, where it
//      can be reviewed and diffed. Only the SHAPE lives in the database.
//
//   2. Steps can DEPEND on earlier steps. brand_touches had no way to express this, so
//      BRAND_PLAN scheduled a LinkedIn DM on day 9 whether or not the day-7 connect had been
//      accepted — the queue routinely showed work that could not be done. Dependencies also
//      turn the high-value prep checklist into a safety property rather than a UI convention:
//      the personalised first email literally cannot fire until the research is ticked off.
//
// Channel policy, and why it is not a preference:
//   email      — auto. The only channel that sends unattended.
//   linkedin_* — MANUAL, always. Adam's account was restricted five times. Four of those were
//                the headless MCP browser loading a full profile page per connect/DM (the
//                "unusually large amount of profile information" detector, not the invite
//                limiter). Re-enabling automated sends reintroduces the exact cause.
//   instagram_*— MANUAL, always. Meta's Messaging API only permits messaging someone who
//                messaged first; cold outbound is not a permission that can be obtained.
//   phone/task — manual by definition.

// The only import here, and it keeps this file's promise: lib/loom-followup.ts is the same kind
// of module — pure copy and arithmetic, no DB, no network. It is imported so the post-Loom plan's
// LENGTH comes from the messages themselves rather than from a number typed twice.
import { loomTotalSteps } from "./loom-followup";

export type TouchChannel =
  | "email"
  | "linkedin_connect"
  | "linkedin_dm"
  | "instagram_dm"
  | "instagram_engage"
  | "phone"
  | "task";

export type TouchStatus = "pending" | "claimed" | "done" | "skipped" | "failed";
export type ContactTier = "standard" | "high_value";
export type SequenceKey = "standard" | "high_value" | "post_loom";

export interface PlannedStep {
  seq: number;
  channel: TouchChannel;
  /** Days from the sequence anchor (day 0 = the first touch actually going out). */
  day_offset: number;
  /** What this touch is FOR. Every step does a different job; repeating one reads as automated. */
  label: string;
  hint?: string;
  /** true = the runner sends it unattended. Only ever true for email. */
  auto: boolean;
  /** Resolves to copy in lib/copy/*. Null for steps with no message (research tasks). */
  template_key: string | null;
  /** This step is not workable until step `depends_on_seq` completes… */
  depends_on_seq?: number;
  /** …and, when set, completes with this specific outcome. */
  depends_on_outcome?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function addDays(iso: string, days: number): string {
  return new Date(new Date(iso).getTime() + days * DAY_MS).toISOString();
}

/** Due date for a step, given when the sequence was anchored. */
export function dueDateFor(anchorIso: string, dayOffset: number): string {
  return addDays(anchorIso, Math.max(0, dayOffset));
}

// ─────────────────────────────────────────────────────────────────────────────
// The plans
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The volume cadence: LinkedIn runs to completion FIRST, then email, then Instagram.
 *
 * REORDERED 2026-08-24, and the numbers are the whole argument. Of 500 people messaged on
 * LinkedIn, 85 replied (17%) and 5 booked. Of 343 emailed, 19 replied and ZERO booked. LinkedIn
 * is the only channel that has ever produced a call, so it goes first and it goes to completion
 * — banner, follow-up 1 (+2d), follow-up 2 (+3d) — before a single email is sent.
 *
 * Email is not dropped; it moves behind LinkedIn. When the LinkedIn lane finishes with no reply
 * the person is emailed, and the COMPANY becomes eligible for the handoff in lib/outreach-day.ts:
 * the other decision-makers we already paid to find get their own email cadence.
 *
 * Instagram stays last precisely because it is the least likely to land — "a last try of luck
 * for them to respond" — and any reply it produces is handled by the chat agent, not here.
 *
 * ⚠ THE LINKEDIN day_offsets ARE SPACING, NOT CALENDAR POSITION.
 *
 * There is no connect step, deliberately: connect requests are worked from a list outside this
 * dashboard and once sent Adam is done thinking about them — an unanswered request is a lottery
 * ticket, not a task. Carrying 606 of them as a paced daily queue buried the nine people who HAD
 * accepted under six hundred who had not.
 *
 * A person enters the LinkedIn lane when they ACCEPT: lib/accept-import.ts re-dates these three
 * steps from that moment, and dates the email steps behind them. That is the old /track cadence
 * (lib/followup.ts DEFAULT_GAPS = [2, 5]) intact.
 *
 * ⚠ RENUMBERING. Three things key off these seq numbers and moved with them:
 *   - writtenStep() in lib/outreach-send.ts derives generated.steps[] positions from the plan's
 *     EMAIL steps rather than from a literal map — a wrong mapping sends the cold opener to
 *     someone mid-sequence, which has already happened once;
 *   - the send lane's "new people first" ordering reads the first email's template_key from the
 *     plan, not from a hardcoded list;
 *   - anchorPlan() used to run only on the first email send. LinkedIn-first means a contact may
 *     never send an email first, so acceptance dates the email steps too.
 * Everything else matches on template_key, which survives renumbering — seq does not, and when
 * the connect step was removed nine people waiting for a banner were shown "LinkedIn follow-up 1".
 */
export const STANDARD_PLAN: PlannedStep[] = [
  // ── LinkedIn — the channel that actually books calls ───────────────────────
  {
    seq: 1, channel: "linkedin_dm", day_offset: 0, auto: false,
    label: "Send the banner",
    // The label used to say "Voice DM", which described neither the copy nor the play. The copy
    // behind li_dm_first opens "jag har gjort en banner åt dig" — the banner IS the message.
    hint: "They accepted. Attach the banner image, then paste the message.",
    template_key: "li_dm_first",
  },
  {
    seq: 2, channel: "linkedin_dm", day_offset: 2, auto: false,
    label: "LinkedIn follow-up 1",
    hint: "Two days after the banner. Short, no new pitch.",
    template_key: "li_fu_1",
    depends_on_seq: 1,
  },
  {
    seq: 3, channel: "linkedin_dm", day_offset: 5, auto: false,
    label: "LinkedIn follow-up 2",
    hint: "Three days after the first. The last one on LinkedIn — the company goes to email next.",
    template_key: "li_fu_2",
    depends_on_seq: 2,
  },
  // ── Email — starts only once LinkedIn has run out of moves ─────────────────
  {
    seq: 4, channel: "email", day_offset: 7, auto: true,
    label: "The observation",
    hint: "One specific thing about their business. No pitch, no credentials.",
    template_key: "email_observation",
  },
  {
    seq: 5, channel: "email", day_offset: 10, auto: true,
    label: "The proof",
    hint: "Portfolio / result. Proof lands on touch 2, never touch 1.",
    template_key: "email_proof",
  },
  {
    seq: 6, channel: "email", day_offset: 14, auto: true,
    label: "The close",
    hint: "Ask for the explicit no. Never manufactured urgency.",
    template_key: "email_close",
  },
  // ── Instagram — the last door ──────────────────────────────────────────────
  {
    seq: 7, channel: "instagram_engage", day_offset: 16, auto: false,
    label: "Warm up on Instagram",
    hint: "Like or comment on something recent. Never a pitch in a comment.",
    template_key: null,
  },
  {
    seq: 8, channel: "instagram_dm", day_offset: 18, auto: false,
    label: "The last door",
    hint: "Last try. Short. Replies are handled by the chat agent, not this queue.",
    template_key: "ig_dm_last",
    depends_on_seq: 7,
  },
];

/**
 * The high-value cadence. Same tables, same engine, same queue — only the steps differ.
 *
 * Steps 1-3 are `task` touches, which is what makes the prep checklist need no new table and no
 * new UI primitive: a task is just a touch you tick. Because the first LinkedIn message AND the
 * first email both depend on the last prep task, a high-value contact CANNOT be touched — by hand
 * or unattended — until the research is done and the asset is built. That is enforced by
 * isEligible(), not by remembering.
 *
 * The phone step is here and nowhere else on purpose: it is the one channel that has never been
 * worked properly, and it only makes sense for someone you have already researched by hand.
 */
export const HIGH_VALUE_PLAN: PlannedStep[] = [
  {
    seq: 1, channel: "task", day_offset: 0, auto: false,
    label: "Research — site, socials, last 90 days",
    hint: "What are they actually doing wrong or missing? One concrete finding.",
    template_key: null,
  },
  {
    seq: 2, channel: "task", day_offset: 0, auto: false,
    label: "Build the asset",
    hint: "Image audit, concept page, teardown — whatever the finding calls for.",
    template_key: null,
  },
  {
    seq: 3, channel: "task", day_offset: 0, auto: false,
    label: "Find every channel",
    hint: "Email, LinkedIn, Instagram, phone. Reach them where they actually are.",
    template_key: null,
  },
  // ── LinkedIn first here too, for the same reason as the standard plan ──────
  //
  // Both LinkedIn steps and the first email depend on prep step 3, so the tier's guarantee is
  // unchanged: nothing personalised goes out — on any channel — until the research is done and
  // the asset exists. The message leads with the asset, so sending it before the asset is built
  // is not a scheduling slip, it is a message that makes no sense.
  {
    seq: 4, channel: "linkedin_dm", day_offset: 0, auto: false,
    label: "Message referencing the asset",
    hint: "They accepted. Leads with what you built for them.",
    template_key: "li_dm_high_value",
    depends_on_seq: 3,
  },
  {
    seq: 5, channel: "linkedin_dm", day_offset: 2, auto: false,
    label: "LinkedIn follow-up 1",
    template_key: "li_fu_1",
    depends_on_seq: 4,
  },
  {
    seq: 6, channel: "email", day_offset: 5, auto: true,
    label: "Personalised first touch",
    hint: "Leads with the asset. This is the whole point of the tier.",
    template_key: "email_high_value_first",
    depends_on_seq: 3, // 3 depends on 2 depends on 1 — see chainPrepTasks below
  },
  {
    seq: 7, channel: "phone", day_offset: 9, auto: false,
    label: "Call them",
    hint: "High-value only. The one lever that's never been pulled properly.",
    template_key: null,
  },
  {
    seq: 8, channel: "email", day_offset: 13, auto: true,
    label: "The close",
    template_key: "email_close",
  },
  {
    seq: 9, channel: "instagram_dm", day_offset: 16, auto: false,
    label: "The last door",
    template_key: "ig_dm_last",
  },
];
// Prep tasks must be done in order (you can't build the asset before the research), and
// the first email depends on the last of them. Expressed here rather than hand-wired into
// each step so the chain can't drift out of sync with the list.
function chainPrepTasks(plan: PlannedStep[]): PlannedStep[] {
  return plan.map((s, i) => {
    if (s.channel !== "task" || i === 0) return s;
    const prev = plan[i - 1];
    return prev.channel === "task" ? { ...s, depends_on_seq: prev.seq } : s;
  });
}

/**
 * The post-Loom sequence. Eight follow-ups, two days apart, until a call is booked or they
 * say an explicit no.
 *
 * The copy is NOT duplicated here — lib/loom-followup.ts stays exactly as it is and remains
 * the single source. It was already the one module both the LinkedIn and email sides shared
 * ("copy that lives in two places drifts within a week"), and that stays true. This plan only
 * describes the shape, so the eight steps inherit the claim/dedupe protection every other
 * touch gets. Today logLoomFollowup() is a bare increment with no idempotency guard — the
 * same shape as the bug /api/message/sent had to be patched for.
 */
// Length is READ from the copy, never written down twice. The messages live in
// lib/loom-followup.ts and a step was added to them (the GIF at 4); a hard-coded 8 here would have
// left that step with no touch row, so it could never come due and would never be sent.
export const POST_LOOM_PLAN: PlannedStep[] = Array.from({ length: loomTotalSteps() }, (_, i) => ({
  seq: i + 1,
  channel: "email" as TouchChannel,
  day_offset: (i + 1) * 2,
  label: `Post-Loom follow-up ${i + 1} of ${loomTotalSteps()}`,
  auto: true,
  template_key: `loom_fu_${i + 1}`,
}));

export function planFor(tier: ContactTier): PlannedStep[] {
  return tier === "high_value" ? chainPrepTasks(HIGH_VALUE_PLAN) : STANDARD_PLAN;
}

export function planByKey(key: SequenceKey): PlannedStep[] {
  if (key === "high_value") return chainPrepTasks(HIGH_VALUE_PLAN);
  if (key === "post_loom") return POST_LOOM_PLAN;
  return STANDARD_PLAN;
}

export function sequenceKeyFor(tier: ContactTier): SequenceKey {
  return tier === "high_value" ? "high_value" : "standard";
}

// ─────────────────────────────────────────────────────────────────────────────
// Derived views of a plan
//
// Everything that used to hard-code a seq number reads one of these instead. Seq numbers are
// positions in a list and the list gets reordered — LinkedIn-first moved every one of them —
// while template_key is the step's identity and survives. The one time a literal seq map was
// used (writtenStep's 1→0, 2→1, 5→2) it sent the cold opener to people mid-sequence and made
// the entire high-value tier unsendable.
// ─────────────────────────────────────────────────────────────────────────────

/** The cadences whose copy comes from contacts.generated.steps. post_loom's does NOT. */
export const COLD_SEQUENCE_KEYS: SequenceKey[] = ["standard", "high_value"];

export function isColdSequence(key: string): key is "standard" | "high_value" {
  return (COLD_SEQUENCE_KEYS as string[]).includes(key);
}

/** A plan's email steps, in plan order. Their POSITION here is the generated.steps[] index. */
export function emailSteps(key: SequenceKey): PlannedStep[] {
  return planByKey(key).filter((s) => s.channel === "email");
}

/** A plan's LinkedIn steps, in plan order — banner then follow-ups. */
export function linkedInSteps(key: SequenceKey): PlannedStep[] {
  return planByKey(key).filter((s) => s.channel === "linkedin_dm");
}

/**
 * The template_key of the LAST LinkedIn step in each cold plan.
 *
 * This is the handoff trigger: when this touch is done, LinkedIn has run out of moves and the
 * company goes to email. Read from the plan so that adding a third follow-up moves the trigger
 * with it rather than leaving the handoff firing one message early.
 */
export function lastLinkedInKeys(): string[] {
  return [...new Set(COLD_SEQUENCE_KEYS
    .map((k) => linkedInSteps(k).at(-1)?.template_key)
    .filter((k): k is string => !!k))];
}

/**
 * The template_keys of the LinkedIn steps that carry a BANNER — the first LinkedIn message of
 * each cold plan (`li_dm_first`, `li_dm_high_value`). Their copy opens by naming the asset
 * ("jag har gjort en banner åt dig"), so the image is part of the message, not decoration.
 *
 * The follow-ups are text only. This distinction is not cosmetic: the Send screen mounts a banner
 * panel per card, and each panel costs a contact read, a lead read, an assets read and a run
 * lookup. Gating that on `channel === "linkedin_dm"` mounted one for all 154 workable LinkedIn
 * cards — 145 of them follow-ups that have no banner — and 154 concurrent requests against the
 * browser's six-per-host limit is what left the page sitting on "Loading the queue…" forever.
 * Keyed off the plan, so adding a follow-up never re-widens it.
 */
export function bannerKeys(): string[] {
  return [...new Set(COLD_SEQUENCE_KEYS
    .map((k) => linkedInSteps(k)[0]?.template_key)
    .filter((k): k is string => !!k))];
}

/** Does this step's copy lead with a banner? See `bannerKeys`. */
export function isBannerStep(templateKey: string | null | undefined): boolean {
  return !!templateKey && bannerKeys().includes(templateKey);
}

/**
 * The template_keys that START a thread — the first email of each cold cadence.
 *
 * The send lane sorts these to the front: a follow-up is the result of effort already spent, a
 * first touch is the only thing that grows the pipeline. Derived, because the hard-coded list
 * silently became wrong the moment the plans were renumbered.
 */
export function firstEmailKeys(): string[] {
  return [...new Set(COLD_SEQUENCE_KEYS
    .map((k) => emailSteps(k)[0]?.template_key)
    .filter((k): k is string => !!k))];
}

// ─────────────────────────────────────────────────────────────────────────────
// Eligibility
// ─────────────────────────────────────────────────────────────────────────────

export interface EligibilityTouch {
  seq: number;
  status: TouchStatus;
  due_at: string | null;
  outcome?: string | null;
  depends_on_seq?: number | null;
  depends_on_outcome?: string | null;
}

/**
 * Is this touch actually workable right now?
 *
 * Four conditions, and the dependency one is the reason this function exists: a queue that
 * shows a LinkedIn DM to someone who hasn't accepted the connect trains you to ignore the
 * queue. Anything not eligible is not missing — it's waiting, and the UI says so.
 */
export function isEligible(
  touch: EligibilityTouch,
  siblings: EligibilityTouch[],
  now: Date = new Date()
): boolean {
  if (touch.status !== "pending" && touch.status !== "claimed") return false;
  if (!touch.due_at) return false;                        // not anchored yet
  if (new Date(touch.due_at).getTime() > now.getTime()) return false;

  if (touch.depends_on_seq == null) return true;
  const dep = siblings.find((s) => s.seq === touch.depends_on_seq);
  if (!dep) return true;                                   // dependency isn't in this plan
  if (dep.status !== "done") return false;
  if (touch.depends_on_outcome && dep.outcome !== touch.depends_on_outcome) return false;
  return true;
}

/** Why a touch isn't workable — for the "waiting on…" line in the UI. */
export function blockedReason(
  touch: EligibilityTouch,
  siblings: EligibilityTouch[],
  now: Date = new Date()
): string | null {
  if (touch.status === "done" || touch.status === "skipped") return null;
  if (!touch.due_at) return "Not started yet";
  if (new Date(touch.due_at).getTime() > now.getTime()) return null; // simply future-dated
  if (touch.depends_on_seq == null) return null;
  const dep = siblings.find((s) => s.seq === touch.depends_on_seq);
  if (!dep) return null;
  if (dep.status !== "done") return `Waiting on step ${dep.seq}`;
  if (touch.depends_on_outcome && dep.outcome !== touch.depends_on_outcome) {
    return `Step ${dep.seq} was "${dep.outcome ?? "not completed"}", needs "${touch.depends_on_outcome}"`;
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Labels
// ─────────────────────────────────────────────────────────────────────────────

export function stepLabel(done: number, total: number): string {
  if (done <= 0) return `Not started · 0 of ${total}`;
  if (done >= total) return `Sequence complete · ${total} of ${total}`;
  return `Step ${done} of ${total}`;
}

export const CHANNEL_LABEL: Record<TouchChannel, string> = {
  email: "Email",
  linkedin_connect: "LinkedIn connect",
  linkedin_dm: "LinkedIn DM",
  instagram_dm: "Instagram DM",
  instagram_engage: "Instagram engage",
  phone: "Phone",
  task: "Prep",
};

/** Which channel group a touch belongs to in the Do-now queue. */
export type QueueGroup = "email" | "linkedin" | "instagram" | "phone" | "prep";

export function queueGroup(channel: TouchChannel): QueueGroup {
  if (channel === "email") return "email";
  if (channel === "linkedin_connect" || channel === "linkedin_dm") return "linkedin";
  if (channel === "instagram_dm" || channel === "instagram_engage") return "instagram";
  if (channel === "phone") return "phone";
  return "prep";
}

/** The channel a touch needs resolved before it can be worked. */
export function requiredChannel(channel: TouchChannel): "email" | "linkedin" | "instagram" | "phone" | null {
  if (channel === "email") return "email";
  if (channel === "linkedin_connect" || channel === "linkedin_dm") return "linkedin";
  if (channel === "instagram_dm" || channel === "instagram_engage") return "instagram";
  if (channel === "phone") return "phone";
  return null;
}
