// The multi-channel sequence for the brand segment — the plan, and the state of every touch.
//
// The rule inherited from Adam's outreach KB: EVERY TOUCH DOES A DIFFERENT JOB. A touch that just
// bumps the previous one ("checking you saw this") is the one that gets you deleted, so each entry
// below carries the job it exists to do, and that label is what the dashboard shows.
//
// Channel order is Alessandro's ranking (phone > email > social DM) crossed with what Adam can
// actually do safely today: email is the spine because it scales and it's warm, the phone call sits
// where a reply is most likely to have stalled, and LinkedIn comes LAST because the account has
// five restrictions behind it and is the one asset that can't be replaced.

import { supabaseAdmin } from "./supabase";
import { BRAND_EMAIL_GAPS } from "./email-sequence";

const db = supabaseAdmin;

export type TouchChannel = "email" | "phone" | "linkedin_connect" | "linkedin_dm" | "instagram";
export type TouchStatus = "pending" | "done" | "skipped" | "failed";

export interface BrandTouch {
  id: string;
  prospect_id: string;
  channel: TouchChannel;
  seq: number;
  day_offset: number;
  label: string;
  auto: boolean;
  status: TouchStatus;
  outcome: string | null;
  note: string | null;
  due_at: string | null;
  completed_at: string | null;
  created_at: string;
}

export interface PlannedTouch {
  seq: number;
  channel: TouchChannel;
  day_offset: number;
  label: string;
  auto: boolean;
  /** Shown in the UI under the label — what Adam actually does at this touch. */
  hint: string;
}

/**
 * THE PLAN. Email offsets are derived from BRAND_EMAIL_GAPS so the two can never drift — if the
 * cadence changes in one place the timeline follows.
 */
export const BRAND_PLAN: PlannedTouch[] = [
  {
    seq: 1, channel: "email", day_offset: 0, auto: true,
    label: "The observation",
    hint: "One specific thing about their category, plus the offer. No link.",
  },
  {
    seq: 2, channel: "email", day_offset: BRAND_EMAIL_GAPS[0], auto: true,
    label: "The proof",
    hint: "Twist the constraint from a new side, then the portfolio link.",
  },
  {
    seq: 3, channel: "phone", day_offset: 5, auto: false,
    label: "The direct approach",
    hint: "Ask for the marketing lead by name. Alessandro's #1 channel — and the one never tried.",
  },
  {
    seq: 4, channel: "linkedin_connect", day_offset: 7, auto: false,
    label: "Connect, no note",
    hint: "Only if email and phone are both cold. One profile tab at a time.",
  },
  {
    seq: 5, channel: "linkedin_dm", day_offset: 9, auto: false,
    label: "Voice DM",
    hint: "The thumbs-up ask — the mechanic that already works on LinkedIn.",
  },
  {
    seq: 6, channel: "email", day_offset: BRAND_EMAIL_GAPS[1], auto: true,
    label: "The close",
    hint: "Name the deliverable, make yes one word. Closes the whole sequence, not just the inbox.",
  },
];

export const CHANNEL_LABEL: Record<TouchChannel, string> = {
  email: "Email",
  phone: "Phone",
  linkedin_connect: "LinkedIn connect",
  linkedin_dm: "LinkedIn DM",
  instagram: "Instagram",
};

/** Phone outcomes, in the order they actually happen on a cold call. */
export const PHONE_OUTCOMES: { key: string; label: string }[] = [
  { key: "spoke", label: "Spoke to them" },
  { key: "gatekeeper", label: "Gatekeeper" },
  { key: "callback", label: "Callback booked" },
  { key: "no_answer", label: "No answer" },
  { key: "wrong_number", label: "Wrong number" },
];

function addDays(iso: string, days: number): string {
  const d = new Date(iso);
  d.setDate(d.getDate() + days);
  return d.toISOString();
}

/**
 * Create the full six-touch plan for a prospect, anchored on the day-0 send. Idempotent: the
 * unique (prospect_id, seq) index means a second call can't double the plan up, and existing rows
 * keep whatever state Adam has already put on them.
 */
export async function materializePlan(prospectId: string, anchorIso: string): Promise<void> {
  const rows = BRAND_PLAN.map((t) => ({
    prospect_id: prospectId,
    channel: t.channel,
    seq: t.seq,
    day_offset: t.day_offset,
    label: t.label,
    auto: t.auto,
    due_at: addDays(anchorIso, t.day_offset),
    // Touch 1 IS the day-0 send that triggered this, so it lands already done.
    status: t.seq === 1 ? "done" : "pending",
    completed_at: t.seq === 1 ? anchorIso : null,
  }));
  const { error } = await db.from("brand_touches").upsert(rows, { onConflict: "prospect_id,seq", ignoreDuplicates: true });
  if (error) throw new Error(error.message);
}

/** Mark the email touch for a given sequence step done — called from the send path. */
export async function completeEmailTouch(prospectId: string, step: number): Promise<void> {
  // Email steps 1/2/3 map to plan seq 1/2/6.
  const seq = step === 1 ? 1 : step === 2 ? 2 : step === 3 ? 6 : null;
  if (!seq) return;
  await db.from("brand_touches")
    .update({ status: "done", completed_at: new Date().toISOString() })
    .eq("prospect_id", prospectId).eq("seq", seq).neq("status", "done");
}

export async function listTouches(prospectId: string): Promise<BrandTouch[]> {
  const { data, error } = await db.from("brand_touches")
    .select("*").eq("prospect_id", prospectId).order("seq", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as BrandTouch[];
}

/** Touches for many prospects at once — the table renders every row's timeline in one pass. */
export async function touchesFor(prospectIds: string[]): Promise<Map<string, BrandTouch[]>> {
  const out = new Map<string, BrandTouch[]>();
  if (!prospectIds.length) return out;
  for (let i = 0; i < prospectIds.length; i += 100) {
    const { data } = await db.from("brand_touches")
      .select("*").in("prospect_id", prospectIds.slice(i, i + 100)).order("seq", { ascending: true });
    for (const t of (data ?? []) as BrandTouch[]) {
      const arr = out.get(t.prospect_id) ?? [];
      arr.push(t);
      out.set(t.prospect_id, arr);
    }
  }
  return out;
}

export interface DueTouch extends BrandTouch {
  company: string | null;
  contact: string | null;
  email: string;
  phone: string | null;
  linkedin_url: string | null;
  website: string | null;
  instagram_handle: string | null;
  tier: string | null;
}

/**
 * The manual touches that are due — the actual to-do list. `auto` touches are excluded because the
 * pipeline sends those; showing them here would pad the list with work Adam doesn't do.
 * Prospects who already replied are excluded: the sequence stops on a reply.
 */
export async function dueTouches(limit = 50): Promise<DueTouch[]> {
  const { data, error } = await db.from("brand_touches")
    .select("*, email_prospects!inner(company, full_name, email, phone, linkedin_url, website, instagram_handle, tier, status, segment)")
    .eq("status", "pending").eq("auto", false)
    .lte("due_at", new Date().toISOString())
    .order("due_at", { ascending: true })
    .limit(limit);
  if (error) throw new Error(error.message);

  type Joined = BrandTouch & {
    email_prospects: {
      company: string | null; full_name: string | null; email: string; phone: string | null;
      linkedin_url: string | null; website: string | null; instagram_handle: string | null;
      tier: string | null; status: string; segment: string;
    };
  };

  return (data as unknown as Joined[] ?? [])
    // A reply ends the sequence — chasing someone who already answered is the fastest way to lose them.
    .filter((t) => !["replied", "booked", "bounced", "unsubscribed", "disqualified"].includes(t.email_prospects.status))
    .map((t) => {
      const p = t.email_prospects;
      const { email_prospects: _drop, ...touch } = t;
      void _drop;
      return {
        ...touch,
        company: p.company, contact: p.full_name, email: p.email, phone: p.phone,
        linkedin_url: p.linkedin_url, website: p.website, instagram_handle: p.instagram_handle,
        tier: p.tier,
      } as DueTouch;
    });
}

export async function completeTouch(
  id: string, patch: { status: TouchStatus; outcome?: string | null; note?: string | null }
): Promise<void> {
  const { error } = await db.from("brand_touches").update({
    status: patch.status,
    outcome: patch.outcome ?? null,
    note: patch.note ?? null,
    completed_at: patch.status === "pending" ? null : new Date().toISOString(),
  }).eq("id", id);
  if (error) throw new Error(error.message);
}
