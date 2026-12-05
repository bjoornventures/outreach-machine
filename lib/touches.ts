// The touch store — one queue, one mark-as-sent, one set of guarantees.
//
// This generalises lib/brand-touches.ts off `email_prospects.prospect_id` onto `contacts.id`,
// which is what lets a LinkedIn-sourced person and an email-sourced person share a cadence.
// brand_touches was already the only true multi-channel touch log in the app; it just couldn't
// reach anyone who wasn't an email prospect.
//
// Two guarantees this module exists to provide:
//
//   NO DOUBLE SENDS. There were four separate mark-as-sent endpoints with contradictory
//   semantics — /api/message/sent was idempotent by design (after a double-send reached a real
//   person), while /api/track/log called the same function and deliberately was not. Here there
//   is one path, and it is protected twice over: claimTouch() takes the row with a conditional
//   UPDATE ... WHERE status='pending' before any network I/O, and the partial unique index
//   messages_touch_once_idx makes a second successful outbound per touch impossible at the
//   database level. Belt and braces, because the failure mode is emailing a human twice.
//
//   NOTHING SENDS TO A PARKED CONTACT. `hold IS NOT NULL` is the single condition, checked in
//   dueTouches() rather than sprinkled through the callers. The whole data migration relies on
//   this: every backfilled contact lands with hold='paused', so the import is inert until Adam
//   reads the reconciliation report and presses one button.

import { db } from "@/lib/db";
import {
  planByKey, planFor, sequenceKeyFor, dueDateFor, isEligible, blockedReason,
  type PlannedStep, type SequenceKey,
} from "@/lib/sequence-plan";
import {
  CLOSED_CONTACT_STATUSES,
  type Contact, type ContactHold, type ContactTier,
  type DueTouch, type Touch, type TouchStatus,
} from "@/lib/types";

const CLOSED = CLOSED_CONTACT_STATUSES as string[];

// ─────────────────────────────────────────────────────────────────────────────
// Catalogue
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Push the code-defined plans into `sequences` / `sequence_steps`.
 *
 * The DB copy is a mirror for inspection, not the source of truth — materializePlan() reads
 * the TypeScript plan. Seeding from code rather than hand-writing INSERTs in a migration is
 * what stops the two drifting apart, which is the failure this whole project is cleaning up.
 */
export async function syncSequenceCatalog(): Promise<void> {
  const keys: SequenceKey[] = ["standard", "high_value", "post_loom"];
  for (const key of keys) {
    const { error: sErr } = await db.from("sequences").upsert(
      {
        key,
        name: key === "standard" ? "Standard cadence"
            : key === "high_value" ? "High-value cadence" : "Post-Loom follow-ups",
        auto_tier: key === "standard" ? "standard" : key === "high_value" ? "high_value" : null,
        active: true,
      },
      { onConflict: "key" }
    );
    if (sErr) throw new Error(`sequences upsert: ${sErr.message}`);

    const rows = planByKey(key).map((s) => ({
      sequence_key: key,
      seq: s.seq,
      channel: s.channel,
      day_offset: s.day_offset,
      label: s.label,
      hint: s.hint ?? null,
      auto: s.auto,
      template_key: s.template_key,
      depends_on_seq: s.depends_on_seq ?? null,
      depends_on_outcome: s.depends_on_outcome ?? null,
    }));
    const { error: stErr } = await db.from("sequence_steps")
      .upsert(rows, { onConflict: "sequence_key,seq" });
    if (stErr) throw new Error(`sequence_steps upsert: ${stErr.message}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Materialising a plan onto a contact
// ─────────────────────────────────────────────────────────────────────────────

function rowFor(contactId: string, key: SequenceKey, s: PlannedStep, dueAt: string | null) {
  return {
    contact_id: contactId,
    sequence_key: key,
    seq: s.seq,
    channel: s.channel,
    day_offset: s.day_offset,
    label: s.label,
    hint: s.hint ?? null,
    auto: s.auto,
    template_key: s.template_key,
    depends_on_seq: s.depends_on_seq ?? null,
    depends_on_outcome: s.depends_on_outcome ?? null,
    status: "pending" as TouchStatus,
    due_at: dueAt,
  };
}

/**
 * Create the plan for a contact, UNANCHORED — every touch lands with due_at = null.
 *
 * This is what "the LinkedIn connection is prepared the moment I save the lead" means: the
 * connect touch physically exists from save time, carrying its label and its dependency, and
 * simply has no date yet. Nothing can send it (isEligible() requires a due_at), but it is
 * visible on the contact's timeline and it is one anchorPlan() away from being live.
 *
 * Idempotent — the unique (contact_id, sequence_key, seq) index means a second call cannot
 * duplicate the plan, and rows Adam has already acted on keep their state.
 */
export async function materializePlan(
  contactId: string,
  tier: ContactTier,
  opts: { anchorIso?: string | null } = {}
): Promise<void> {
  const key = sequenceKeyFor(tier);
  const rows = planFor(tier).map((s) =>
    rowFor(contactId, key, s, opts.anchorIso ? dueDateFor(opts.anchorIso, s.day_offset) : null)
  );
  const { error } = await db.from("touches")
    .upsert(rows, { onConflict: "contact_id,sequence_key,seq", ignoreDuplicates: true });
  if (error) throw new Error(`materializePlan: ${error.message}`);
}

/** The channel handles a contact row carries. Read by reachableOn() below. */
type Reachability = {
  email: string | null; linkedin_url: string | null;
  instagram_handle: string | null; phone: string | null;
};

const REACH_COLS = "email, linkedin_url, instagram_handle, phone";

/**
 * Can this person actually be reached on this channel RIGHT NOW?
 *
 * ⚠ THE CHANNELS ARE INDEPENDENT, AND THE PLAN USED TO ASSUME THEY WERE NOT.
 *
 * The standard plan is LinkedIn (seq 1-3) → email (4-6) → Instagram (7-8), which reads as a
 * sequence and was implemented as one. It is not: it is three channels in a preferred order, and
 * a person may be reachable on any subset of them. Two things followed from conflating those.
 *
 *   NOBODY WITHOUT A LINKEDIN URL COULD EVER BE EMAILED. The email steps are only dated when
 *   something dates them, and the only things that do are the first send and the completion of an
 *   earlier step. With no profile URL there is no LinkedIn step to complete, so the email steps
 *   stayed undated forever and dueTouches() requires a date — 289 pending email touches were
 *   sitting on contacts with no LinkedIn URL, unsendable, with nothing anywhere saying why.
 *
 *   AND ANCHORING DATED STEPS ON CHANNELS WE HAVE NO HANDLE FOR. anchorPlan() dated every
 *   undated touch, so the first email to an email-only contact would immediately schedule "send
 *   the banner" on LinkedIn for someone with no LinkedIn profile — a card on the board that can
 *   never be worked, which is exactly the noise the connect queue was rebuilt to stop.
 *
 * So a step is dated only when the handle for its channel exists. Everything else stays undated,
 * which is the state the board already reads as "reservoir / find this first", not as work.
 * `task` is always reachable — it is a checklist item, not a message.
 */
function reachableOn(c: Reachability, channel: string): boolean {
  if (channel === "email") return !!c.email;
  if (channel.startsWith("linkedin")) return !!c.linkedin_url;
  if (channel.startsWith("instagram")) return !!c.instagram_handle;
  if (channel === "phone") return !!c.phone;
  return true;
}

async function reachabilityOf(contactId: string): Promise<Reachability | null> {
  const { data, error } = await db.from("contacts").select(REACH_COLS).eq("id", contactId).maybeSingle();
  if (error) throw new Error(`reachabilityOf: ${error.message}`);
  return (data as unknown as Reachability) ?? null;
}

/**
 * Give an already-materialised plan its dates, once day 0 has actually happened.
 *
 * Only touches that are still pending AND still undated are moved: a touch Adam has already
 * worked, or one that carries a hand-set date, is never rewritten. Re-anchoring is therefore
 * safe to call more than once. Steps on a channel we hold no handle for are left undated —
 * see reachableOn().
 */
export async function anchorPlan(contactId: string, anchorIso: string): Promise<void> {
  const existing = await listTouches(contactId);
  const reach = await reachabilityOf(contactId);
  for (const t of existing) {
    if (t.status !== "pending" || t.due_at) continue;
    if (reach && !reachableOn(reach, t.channel)) continue;
    const { error } = await db.from("touches")
      .update({ due_at: dueDateFor(anchorIso, t.day_offset) })
      .eq("id", t.id).eq("status", "pending").is("due_at", null);
    if (error) throw new Error(`anchorPlan: ${error.message}`);
  }
}

/**
 * Start the EMAIL lane for someone who has no LinkedIn profile.
 *
 * The plan puts email behind LinkedIn because LinkedIn is the only channel that has ever booked a
 * call here — but "behind" only means something when there is a LinkedIn lane to be behind. For a
 * contact with an address and no profile URL, email IS the first channel, so its first step is
 * dated from the anchor and the rest keep the plan's own spacing (day 7 → 10 → 14 becomes now →
 * +3d → +7d). The LinkedIn steps stay undated: they are not skipped, they are the standing
 * "find their profile" job, and the moment a URL turns up the connect board picks them up.
 *
 * Deliberately a no-op when a profile URL exists — that person belongs to the LinkedIn lane, and
 * dating their email steps early would send the cold email while the banner was still in flight.
 * Idempotent: only pending, undated email steps are ever written.
 *
 * Returns how many steps it dated.
 */
export async function startEmailLane(
  contactId: string,
  opts: { anchorIso?: string } = {}
): Promise<number> {
  const reach = await reachabilityOf(contactId);
  if (!reach || !reach.email || reach.linkedin_url) return 0;

  const pending = (await listTouches(contactId))
    .filter((t) => t.channel === "email" && t.status === "pending" && !t.due_at)
    .sort((a, b) => a.seq - b.seq);
  if (!pending.length) return 0;

  // Spacing, not calendar position: offsets are measured from the FIRST email step, so the
  // sequence starts now rather than seven days into a LinkedIn lane that does not exist.
  const base = pending[0].day_offset;
  const anchor = opts.anchorIso ?? new Date().toISOString();

  let dated = 0;
  for (const t of pending) {
    const { data, error } = await db.from("touches")
      .update({ due_at: dueDateFor(anchor, Math.max(0, t.day_offset - base)) })
      .eq("id", t.id).eq("status", "pending").is("due_at", null)
      .select("id").maybeSingle();
    if (error) throw new Error(`startEmailLane: ${error.message}`);
    if (data) dated++;
  }
  return dated;
}

/**
 * Enrol a contact into the post-Loom follow-ups, anchored on the Loom going out.
 *
 * ⚠ ONLY THE FIRST STEP IS DATED. The other seven land undated on purpose.
 *
 * This used to stamp every step up front — day 2, 4, 6 … from the Loom — and scheduleNextStep
 * refuses to move a touch that already has a date ("already scheduled — never move it", and it is
 * right to, for the cold lane whose whole batch is planned in advance). So the cadence could not
 * space itself. A week away from the queue and every remaining step was in the past at once:
 * 15 of 17 people sharing one due date, the brief reading "17 due" no matter how many went out,
 * and sending one follow-up leaving the next already overdue — two messages minutes apart to
 * somebody the sequence is supposed to nudge every other day. Measured 2026-09-08.
 *
 * Undated, each step is dated two days after the previous one ACTUALLY went out, which is what
 * the plan's day_offsets meant in the first place. Same shape as the WhatsApp nurture, where
 * waAdvance() has always scheduled from the send rather than from enrolment.
 */
export async function enrolPostLoom(contactId: string, atIso: string): Promise<void> {
  const plan = planByKey("post_loom");
  const first = plan[0]?.seq;
  const rows = plan.map((s) =>
    rowFor(contactId, "post_loom", s, s.seq === first ? dueDateFor(atIso, s.day_offset) : null)
  );
  const { error } = await db.from("touches")
    .upsert(rows, { onConflict: "contact_id,sequence_key,seq", ignoreDuplicates: true });
  if (error) throw new Error(`enrolPostLoom: ${error.message}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Reading
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Re-read a touch's label and hint from the CODE plan.
 *
 * label/hint are copied onto the row at materialise time, which froze thousands of touches with
 * whatever wording the plan had that day. Step 4 of the standard plan was labelled "Voice DM" —
 * it is the banner message, and the copy behind it opens "jag har gjort en banner åt dig". Fixing
 * the plan alone would have left 743 already-materialised DM touches still telling him to record
 * a voice note, so the code plan wins at READ time and the stored copy is only a fallback for a
 * step that no longer exists in the plan (an old sequence a contact is still mid-way through).
 *
 * Only ever applied to touches that have not been worked yet — a completed touch should keep the
 * wording of the instruction that was actually followed.
 */
function withPlanText<T extends Touch>(t: T): T {
  if (t.status === "done" || t.status === "skipped") return t;
  const key = t.sequence_key as SequenceKey;
  if (key !== "standard" && key !== "high_value" && key !== "post_loom") return t;
  // MATCH ON template_key FIRST, seq only as a fallback.
  //
  // `seq` is a position in a plan, and plans get renumbered. When the connect step was removed
  // the LinkedIn steps shifted down one, so every already-materialised banner touch — sitting at
  // the old seq 4 — picked up the label of whatever now occupies seq 4, and nine people who were
  // waiting for their banner message were presented as "LinkedIn follow-up 1". A follow-up to a
  // message that was never sent.
  //
  // `template_key` is the step's actual identity: it says which copy this touch sends, and it
  // survives renumbering. Steps with no copy (the prep tasks, the Instagram warm-up) still fall
  // back to seq + channel, which is unambiguous for them.
  const plan = planByKey(key);
  const step = (t.template_key
    ? plan.find((s) => s.template_key === t.template_key && s.channel === t.channel)
    : undefined)
    ?? plan.find((s) => s.seq === t.seq && s.channel === t.channel);
  if (!step) return t;
  return { ...t, label: step.label, hint: step.hint ?? null };
}

export async function listTouches(contactId: string): Promise<Touch[]> {
  const { data, error } = await db.from("touches")
    .select("*").eq("contact_id", contactId)
    .order("sequence_key", { ascending: true }).order("seq", { ascending: true });
  if (error) throw new Error(error.message);
  return ((data ?? []) as Touch[]).map(withPlanText);
}

/** Touches for many contacts at once — the table renders every row's timeline in one pass. */
export async function touchesFor(contactIds: string[]): Promise<Map<string, Touch[]>> {
  const out = new Map<string, Touch[]>();
  if (!contactIds.length) return out;
  // Batched: a `.in()` with thousands of ids builds a URL long enough to be rejected.
  for (let i = 0; i < contactIds.length; i += 100) {
    const { data, error } = await db.from("touches")
      .select("*").in("contact_id", contactIds.slice(i, i + 100))
      .order("seq", { ascending: true });
    if (error) throw new Error(error.message);
    for (const t of (data ?? []) as Touch[]) {
      const arr = out.get(t.contact_id) ?? [];
      arr.push(t);
      out.set(t.contact_id, arr);
    }
  }
  return out;
}

type JoinedContact = Pick<Contact,
  "full_name" | "company" | "email" | "phone" | "linkedin_url" | "instagram_handle" |
  "website" | "language" | "tier" | "score_tier" | "status" | "hold" | "disqualified">;

/**
 * The touches that are due right now.
 *
 * `auto: true`  → what the runner sends unattended (email only).
 * `auto: false` → what Adam works by hand: the Do-now queue.
 *
 * Three filters that matter, all applied here rather than in the callers so they cannot be
 * forgotten in one of them:
 *   - a parked contact (hold set) is never due,
 *   - a contact who replied/booked/bounced is never due — a reply ends the sequence,
 *   - a touch whose dependency hasn't completed is not workable, so it is excluded from the
 *     auto lane entirely and carries a `blocked_reason` in the manual lane.
 */
export async function dueTouches(
  opts: { auto?: boolean; limit?: number; includeBlocked?: boolean } = {}
): Promise<DueTouch[]> {
  const { auto = false, limit = 200, includeBlocked = false } = opts;

  const { data, error } = await db.from("touches")
    .select(
      "*, contacts!inner(full_name, company, email, phone, linkedin_url, instagram_handle, " +
      "website, language, tier, score_tier, status, hold, disqualified)"
    )
    .in("status", ["pending", "claimed"])
    .eq("auto", auto)
    .not("due_at", "is", null)
    .lte("due_at", new Date().toISOString())
    // ⚠ THE HOLD AND CLOSED FILTERS BELONG IN THE QUERY, NOT ONLY IN THE LOOP.
    //
    // They are re-checked below as well, but applying them only there meant `.limit()` was spent
    // on rows that were then thrown away: order by due_at puts the OLDEST first, and the whole
    // backfill lands parked with old dates, so a few hundred held contacts would fill the limit
    // and the sender would find nothing to do while live work sat behind them.
    .is("contacts.hold", null)
    .not("contacts.status", "in", `(${CLOSED.join(",")})`)
    .order("due_at", { ascending: true })
    .limit(limit);
  if (error) throw new Error(error.message);

  type Joined = Touch & { contacts: JoinedContact };
  const rows = (data as unknown as Joined[]) ?? [];

  // Dependencies are evaluated against a contact's whole plan, so fetch the siblings for
  // every candidate in one batch rather than per row.
  const ids = [...new Set(rows.map((r) => r.contact_id))];
  const siblings = await touchesFor(ids);

  const out: DueTouch[] = [];
  for (const r of rows) {
    const c = r.contacts;
    if (c.hold) continue;                       // parked — nothing sends, nothing surfaces

    // A reply ends the COLD sequence — but not the one that starts BECAUSE they replied.
    //
    // `replied` is a closed status, which is right for the cold cadence and was silently fatal
    // for the post-Loom follow-ups: a contact replies, gets a personal Loom, is enrolled in the
    // post-Loom sequence — and every one of those touches is then filtered out as "closed", so
    // the most invested people in the pipeline go quiet by default. That is the exact hole the
    // post-Loom sequence was written to close, reopened one layer down.
    //
    // `replied` is therefore not closed FOR the post_loom cadence. Booked, bounced, unsubscribed
    // and disqualified still are: those mean stop, whatever the sequence.
    const closedForThis = r.sequence_key === "post_loom"
      ? CLOSED.filter((s) => s !== "replied")
      : CLOSED;
    if (closedForThis.includes(c.status)) continue;

    // ⚠ THE HARD DISQUALIFIER WAS WRITTEN AND NEVER READ.
    //
    // scorePatch() (lib/outreach-scoring.ts) persists `disqualified: true` for the rubrics' hard
    // stops — a competing marketing/content agency, not a real business, wrong market — and then
    // sets status to 'scored'. 'scored' is not a closed status, so the plan stayed live and the
    // whole cadence kept firing. Measured 2026-09-08: 75 live contacts carried the flag with 489
    // pending touches between them, 23 of them companies the qualifier had explicitly identified
    // as COMPETITORS, and 38 competitors had already been emailed. The old email_prospects
    // pipeline moved tier-C and disqualified rows to status 'disqualified'; the unified lane
    // dropped that step and nothing replaced it.
    //
    // ⚠ THIS DELIBERATELY DOES NOT GATE ON score_tier. Tier is a fit GRADE and has no track
    // record: as of 2026-09-03 every positive reply and every booking in the LinkedIn lane came
    // from contacts with no score at all, and the weekly research loop found tier A converting
    // like tier C. Blocking tier C would silence the only cohort that has ever produced a
    // booking. Only the binary hard stop counts.
    //
    // ⚠ ADAM'S PICK BEATS THE RUBRIC. `tier === 'high_value'` is hand-set by promoteToHighValue()
    // and by nothing else, so a person he put in that lane himself is never dropped here on a
    // model's say-so — the same doctrine as lib/connect-qualify.ts, where provenance outranks a
    // score.
    if (c.disqualified && c.tier !== "high_value") continue;

    const sibs = (siblings.get(r.contact_id) ?? []).filter((s) => s.sequence_key === r.sequence_key);
    const eligible = isEligible(r, sibs);
    const blocked = blockedReason(r, sibs);

    // The auto lane must never send a blocked step. The manual lane can optionally show it,
    // greyed out with its reason, so "waiting on the connect" reads as waiting and not missing.
    if (!eligible) {
      if (auto || !includeBlocked) continue;
    }

    const { contacts: _drop, ...rest } = r;
    void _drop;
    const touch = withPlanText(rest as Touch); // the plan owns the wording, not the frozen row
    out.push({
      ...touch,
      full_name: c.full_name,
      company: c.company,
      email: c.email,
      phone: c.phone,
      linkedin_url: c.linkedin_url,
      instagram_handle: c.instagram_handle,
      website: c.website,
      language: c.language,
      contact_tier: c.tier,
      score_tier: c.score_tier,
      blocked_reason: eligible ? null : blocked,
    } as DueTouch);
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Writing
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Take exclusive ownership of a touch before sending it.
 *
 * The conditional `.eq("status", "pending")` is the whole point: two concurrent runners (the
 * launchd cron firing while Adam presses "Run today", which is exactly how the schedule and
 * the button coexist) both attempt the update, and Postgres lets precisely one of them see a
 * returned row. The loser gets `false` and skips.
 *
 * Returns true if the caller now owns the touch and may send.
 */
export async function claimTouch(id: string): Promise<boolean> {
  const { data, error } = await db.from("touches")
    .update({ status: "claimed", claimed_at: new Date().toISOString() })
    .eq("id", id).eq("status", "pending")
    .select("id");
  if (error) throw new Error(`claimTouch: ${error.message}`);
  return Boolean(data?.length);
}

/**
 * Hand a claimed touch back after a failure.
 *
 * Refuses to release a touch that already has a successful outbound message against it —
 * if the send actually landed and only the bookkeeping failed, putting the row back to
 * `pending` would queue a second send to a real person. In that case it completes instead.
 */
export async function releaseTouch(id: string, reason?: string): Promise<void> {
  const { data: sent, error: mErr } = await db.from("messages")
    .select("id").eq("touch_id", id).eq("direction", "outbound").eq("status", "sent").limit(1);
  if (mErr) throw new Error(`releaseTouch: ${mErr.message}`);

  if (sent?.length) {
    await db.from("touches").update({
      status: "done",
      completed_at: new Date().toISOString(),
      note: reason ? `auto-completed after a failed release: ${reason}` : "auto-completed",
    }).eq("id", id);
    return;
  }
  const { error } = await db.from("touches")
    .update({ status: "pending", claimed_at: null, note: reason ?? null })
    .eq("id", id).eq("status", "claimed");
  if (error) throw new Error(`releaseTouch: ${error.message}`);
}

/** THE one mark-as-sent. Every UI path and every send path lands here. */
export async function completeTouch(
  id: string,
  patch: { status: TouchStatus; outcome?: string | null; note?: string | null }
): Promise<Touch> {
  const done = patch.status !== "pending";

  // ⚠ THE FOURTH INTERLOCK. `pending` is accepted here so a mis-click can be undone, but a touch
  // that ALREADY PUT MAIL ON THE WIRE must never go back into the queue: it would be re-claimed
  // and re-sent, and the partial unique index on `messages` cannot stop that — it only refuses
  // the second ROW, while the SMTP send has already reached a human. Verified against the live
  // database on 2026-08-23: before this guard, a done touch with a sent message could be reset
  // to pending, re-entered dueTouches() and was successfully re-claimed.
  if (patch.status === "pending") {
    const { data: sent, error: mErr } = await db.from("messages")
      .select("id").eq("touch_id", id).eq("direction", "outbound").eq("status", "sent").limit(1);
    if (mErr) throw new Error(`completeTouch: ${mErr.message}`);
    if (sent?.length) {
      throw new Error("this touch has already been sent — it cannot be put back in the queue");
    }
  }

  const { data, error } = await db.from("touches").update({
    status: patch.status,
    outcome: patch.outcome ?? null,
    note: patch.note ?? null,
    completed_at: done ? new Date().toISOString() : null,
    claimed_at: patch.status === "pending" ? null : undefined,
  }).eq("id", id).select("*").single();
  if (error) throw new Error(`completeTouch: ${error.message}`);
  return data as Touch;
}

// ─────────────────────────────────────────────────────────────────────────────
// Sequence lifecycle
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Stop everything outstanding for a contact.
 *
 * Pending touches become `skipped` rather than being deleted, so the timeline still shows
 * what the plan WAS and where it stopped — useful when someone replies at step 2 and you
 * want to see what they never received.
 */
export async function stopSequence(
  contactId: string,
  reason: "replied" | "booked" | "no" | "bounced" | "unsubscribed"
): Promise<void> {
  const { error } = await db.from("touches").update({
    status: "skipped",
    outcome: reason,
    completed_at: new Date().toISOString(),
  }).eq("contact_id", contactId).in("status", ["pending", "claimed"]);
  if (error) throw new Error(`stopSequence: ${error.message}`);
}

export async function pauseContact(
  contactId: string, hold: ContactHold, until?: string | null, note?: string | null
): Promise<void> {
  const { error } = await db.from("contacts")
    .update({ hold, hold_until: until ?? null, hold_note: note ?? null })
    .eq("id", contactId);
  if (error) throw new Error(`pauseContact: ${error.message}`);
}

/**
 * Un-park a contact, flattening anything that went overdue while they were parked.
 *
 * THE CLAMP. Without it, unpausing a contact whose touches all came due during a long hold
 * fires the entire backlog on the next runner tick — three emails to the same person inside
 * a minute. Every already-due touch is pushed to now + `spreadHours`, so the sequence resumes
 * at its normal pace instead of detonating. This is what makes the paused-by-default data
 * migration safe to switch on.
 */
export async function resumeContact(
  contactId: string,
  opts: { spreadHours?: number; slot?: number; slotMinutes?: number } = {}
): Promise<{ flattened: number; nextSlot: number }> {
  const spread = opts.spreadHours ?? 24;
  const slotMinutes = opts.slotMinutes ?? 20;
  const nowMs = Date.now();

  const touches = await listTouches(contactId);
  const overdue = touches.filter(
    (t) => t.status === "pending" && t.due_at && new Date(t.due_at).getTime() <= nowMs
  );

  // Push each overdue touch into its own slot rather than stacking them all on one instant.
  //
  // The first version set every clamped touch to exactly now + spreadHours, which does stop
  // them firing immediately but only moves the pile-up: 49 emails all becoming due in the same
  // second. Per-mailbox warm-up caps would have absorbed it, but "the caps saved us" is not a
  // design. Slots spread the backlog across the window so the sequence genuinely resumes at
  // cadence pace, and `slot` carries across contacts so two people never share one.
  let slot = opts.slot ?? 0;
  const maxSlot = Math.max(1, Math.floor((spread * 60) / slotMinutes));

  // ⚠ ONE SLOT PER CONTACT, AND THE CADENCE GAPS ARE KEPT INSIDE IT.
  //
  // Consuming a slot per TOUCH looked like it spread the backlog, but the slots are handed out in
  // order, so a contact's own overdue touches landed in CONSECUTIVE slots: a standard plan parked
  // for 40 days resumed with its three cold emails 20 and 40 minutes apart. That is the pile-up
  // the clamp exists to prevent, moved from one second to one hour. Verified on the live database
  // 2026-08-23: three resumed contacts × seven touches produced 21 instants 20 minutes apart, the
  // first three of which were all the same person's emails.
  //
  // So: the contact gets ONE slot (which is what keeps two PEOPLE off the same instant), and
  // within that slot the remaining steps keep the spacing the PLAN gives them — the difference
  // between their day_offsets, exactly as scheduleNextStep() does after a completed step.
  const ordered = [...overdue].sort((a, b) => a.day_offset - b.day_offset || a.seq - b.seq);
  const baseOffset = ordered[0]?.day_offset ?? 0;
  if (ordered.length) {
    const offsetMin = spread * 60 + (slot % maxSlot) * slotMinutes;
    const slotMs = nowMs + offsetMin * 60 * 1000;
    for (const t of ordered) {
      const target = new Date(slotMs + Math.max(0, t.day_offset - baseOffset) * 86_400_000).toISOString();
      const { error } = await db.from("touches")
        .update({ due_at: target }).eq("id", t.id).eq("status", "pending");
      if (error) throw new Error(`resumeContact: ${error.message}`);
    }
    slot += 1;
  }

  const { error } = await db.from("contacts")
    .update({ hold: null, hold_until: null, hold_note: null }).eq("id", contactId);
  if (error) throw new Error(`resumeContact: ${error.message}`);

  return { flattened: overdue.length, nextSlot: slot };
}

/**
 * Date the next step after one is completed.
 *
 * Without this the cadence stalls silently. anchorPlan() only fills dates for a plan that has
 * never started, and the API's completion path only called it for a contact with no outbound
 * history — so for anyone mid-sequence, finishing step 3 left step 4 undated, and an undated
 * touch can never become due. The person would simply stop being worked, with nothing anywhere
 * saying why.
 *
 * The gap is taken from the PLAN (the difference between the two steps' day_offsets), not from
 * the original anchor, so a sequence that was worked late resumes at the right spacing rather
 * than firing its remaining steps immediately to "catch up".
 */
export async function scheduleNextStep(contactId: string, completedSeq: number, sequenceKey = "standard"): Promise<Touch | null> {
  const all = await listTouches(contactId);
  const inSeq = all.filter((t) => t.sequence_key === sequenceKey).sort((a, b) => a.seq - b.seq);
  const completed = inSeq.find((t) => t.seq === completedSeq);
  const next = inSeq.find((t) => t.seq > completedSeq && t.status === "pending");
  if (!completed || !next) return null;
  if (next.due_at) return next;                      // already scheduled — never move it

  const gapDays = Math.max(0, next.day_offset - completed.day_offset);

  // Land it in the daily BATCH, not at the wall-clock moment the previous step happened to be
  // worked. Adam runs one batch a day at a fixed hour; a follow-up dated 09:14 because that is
  // when he cleared its predecessor either misses that day's batch or trickles out on its own.
  // Everything for a day goes together.
  const BATCH_HOUR = Number(process.env.OUTREACH_BATCH_HOUR ?? 13);
  const target = new Date(Date.now() + gapDays * 24 * 60 * 60 * 1000);
  target.setHours(BATCH_HOUR, 0, 0, 0);
  // If that batch has already passed today, the next one is tomorrow's — never backdate.
  if (target.getTime() <= Date.now()) target.setDate(target.getDate() + 1);
  const due = target.toISOString();
  const { data, error } = await db.from("touches")
    .update({ due_at: due }).eq("id", next.id).eq("status", "pending").is("due_at", null)
    .select("*").maybeSingle();
  if (error) throw new Error(`scheduleNextStep: ${error.message}`);
  return (data as Touch) ?? null;
}

/** Progress for the timeline rail: how many of a contact's steps are behind them. */
export function progressOf(touches: Touch[], sequenceKey = "standard"): { done: number; total: number } {
  const inSeq = touches.filter((t) => t.sequence_key === sequenceKey);
  return {
    done: inSeq.filter((t) => t.status === "done").length,
    total: inSeq.length,
  };
}
