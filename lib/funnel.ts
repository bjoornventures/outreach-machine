// The state of the whole operation, in numbers.
//
// The queue answered "what do I do in the next hour" and nothing answered "what is going on".
// With 3,137 people in the database and 25 paced into a day, a queue of 22 cards reads as a
// broken system rather than as a throttled one — you cannot tell a working pipeline from a
// stalled one without seeing the stages behind it.
//
// Every number here is a STAGE someone is sitting in, and every stage names the action that
// moves them out of it. A count with no action attached is trivia.

import { db } from "@/lib/db";
import { CLOSED_CONTACT_STATUSES } from "@/lib/types";

const CLOSED = CLOSED_CONTACT_STATUSES as string[];

export interface Stage {
  key: string;
  label: string;
  count: number;
  /** What moves them forward. Null when the stage is a waiting room, not a to-do. */
  action: string | null;
  /** Where the work is done. */
  href: string | null;
  /** true = you are waiting on THEM, not the other way round. */
  waiting?: boolean;
}

export interface Funnel {
  at: string;
  totals: { all: number; live: number; closed: number; held: number };
  leads: Stage[];
  send: Stage[];
  replies: Stage[];
  /**
   * The email lane, explained.
   *
   * "333 email sequences not started" is true but not useful: it does not say whether those
   * people are waiting on the machine or on nothing at all. Adam read it next to "270 scored
   * and written" and the two numbers looked like they contradicted each other — they describe
   * different populations, which is a failure of the label, not of the data.
   */
  email: {
    /** Live contacts with an address at all. Everything below is a subset. */
    withAddress: number;
    /** No thread started yet. The 333. */
    notStarted: number;
    /** Of those: copy written, genuinely ready to go out. */
    readyToSend: number;
    /** Of those: still waiting on the generate step. */
    awaitingCopy: number;
    /** Touches due right now, i.e. what the next tick will attempt. */
    dueNow: number;
    /** Deferred because the copy was not written in time. Should trend to zero. */
    deferredNoCopy: number;
    /** Thread open, follow-ups running. */
    running: number;
    sentToday: number;
    capacityLeft: number;
  };

  /**
   * THE NUMBER ADAM STEERS BY.
   *
   * Not "emails sent" — that mixes first touches with follow-ups, and on a day when four emails
   * went out and exactly one of them reached a new person, the combined figure actively misled.
   * Follow-ups are consequence; new people are effort. They are counted separately and the
   * target applies only to the first.
   */
  newToday: { count: number; target: number; followUps: number; remaining: number };

  /**
   * THE SECOND NUMBER, and the one that says whether the day was worth anything.
   *
   * `newToday` counts people REACHED. It says nothing about whether any conversation went
   * anywhere, and the two came apart in the most visible way possible: 34 new people reached
   * against a target of 25, and one call in the diary. Effort at 136%, outcome at one. A
   * dashboard that only reports the first number rewards sending more.
   *
   * So: people MOVED today — a reply triaged, a Loom sent, a call booked. A count of PEOPLE, not
   * of events (the parts are disjoint by construction below), because moving the same person
   * three times in one afternoon is one conversation, not three.
   */
  conversationsMoved: {
    count: number;
    /** Replies triaged or answered — yes, no, later, or a post-Loom follow-up sent by hand. */
    repliesAnswered: number;
    loomsSent: number;
    callsBooked: number;
  };

  /** Today's throughput, so "is it running" has an answer. */
  today: {
    emailsSent: number;
    manualDone: number;
    emailCapacity: number;
    emailRemaining: number;
    manualDue: number;
    manualWorkable: number;
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Cache
// ─────────────────────────────────────────────────────────────────────────────
//
// The funnel is ~15 filtered counts over 21,950 touches. Those numbers describe a pipeline that
// moves on the scale of hours, not seconds — but the Send tab rebuilt them on every mount, and
// on a nano compute add-on that reads real disk IO out of a budget that, once spent, takes the
// whole project down for twenty minutes. A 60s cache costs nothing in accuracy and removes the
// entire cost of navigating back and forth.
//
// `force` exists for the paths that just CHANGED something and must not show a stale number.
let cached: { at: number; funnel: Funnel } | null = null;
const TTL_MS = 60_000;

export function invalidateFunnel(): void { cached = null; }

export async function getFunnel(opts: { force?: boolean } = {}): Promise<Funnel> {
  if (!opts.force && cached && Date.now() - cached.at < TTL_MS) return cached.funnel;
  const funnel = await buildFunnel();
  cached = { at: Date.now(), funnel };
  return funnel;
}

export async function buildFunnel(): Promise<Funnel> {
  // COUNTS, not rows.
  //
  // The first version paged every contact and every touch — 3,137 full rows with their jsonb
  // blobs plus 21,950 touches — to produce about twenty numbers. It took 30 seconds and moved
  // tens of megabytes, on a project that has already blown its egress allowance once. Every
  // aggregate below is a head-only COUNT; only genuinely small sets (the accepted handful, the
  // repliers) are ever materialised.
  const LIVE = "(" + CLOSED.join(",") + ")";
  const nowIso = new Date().toISOString();
  const liveContacts = () =>
    db.from("contacts").select("*", { count: "exact", head: true })
      .is("hold", null).not("status", "in", LIVE);
  // Touches joined to a live contact. Each contact has exactly one touch per channel, so a
  // touch count IS a contact count here.
  const liveTouches = () =>
    db.from("touches").select("*, contacts!inner(id)", { count: "exact", head: true })
      .is("contacts.hold", null).not("contacts.status", "in", LIVE);

  const n = async (q: PromiseLike<{ count: number | null }>) => (await q).count ?? 0;

  const [
    all, closed, held, live,
    unscored, scoredNoCopy, lowFit,
    connectPending, connectDone, connectAccepted,
    dmPending, dmDone,
    emailStarted, emailNotStarted,
    replied, loomSent, booked,
  ] = await Promise.all([
    n(db.from("contacts").select("*", { count: "exact", head: true })),
    n(db.from("contacts").select("*", { count: "exact", head: true }).in("status", CLOSED)),
    n(db.from("contacts").select("*", { count: "exact", head: true }).not("hold", "is", null)),
    n(liveContacts()),

    n(liveContacts().is("score", null)),
    n(liveContacts().not("score", "is", null).is("generated", null)),
    n(liveContacts().eq("score_tier", "C")),

    // A pending connect on someone with no profile URL is not sendable work.
    n(liveTouches().eq("channel", "linkedin_connect").eq("status", "pending")
      .not("contacts.linkedin_url", "is", null)),
    n(liveTouches().eq("channel", "linkedin_connect").eq("status", "done")),
    n(liveTouches().eq("channel", "linkedin_connect").eq("status", "done").eq("outcome", "accepted")),

    n(liveTouches().eq("channel", "linkedin_dm").eq("status", "pending")),
    n(liveTouches().eq("channel", "linkedin_dm").eq("status", "done")),

    // ⚠ EVERY STAGE IS A PEOPLE COUNT. Email is the one channel with several steps per person,
    // so counting email TOUCHES here would put "1,560" next to "637 people" in the same column
    // and quietly mean something different. thread_message_id is set on the first successful
    // send and is per-contact, so it answers "has this person been emailed" exactly.
    n(liveContacts().not("email", "is", null).not("thread_message_id", "is", null)),
    n(liveContacts().not("email", "is", null).is("thread_message_id", null)),

    // ⚠ `hold` AND A DECIDED-NO INTENT ARE EXCLUDED, AND THAT IS THE POINT.
    //
    // "Answer 69 replies" sat on the radar as a standing accusation. Adam, 2026-09-07: "if I don't
    // answer a reply, there's a reason for it — they were not qualified." Not replying is a
    // DECISION, and a funnel that cannot record a decision keeps billing him for it every morning
    // forever. Parking someone (`hold`) or classifying the reply as a no / an auto-responder is
    // that decision, so neither should keep counting as work owed.
    //
    // `not_now` still counts: that one IS owed an answer, just a later one.
    //
    // ⚠ `hold` IS NOT A BOOLEAN. 0019 line 79: "hold IS NOT NULL is the single condition that
    // stops every send." So parked is `hold is not null`, and not-parked is `is("hold", null)`.
    // Both `eq("hold", false)` and `not("hold","is",true)` were tried first: the first silently
    // dropped every null row, the second was rejected outright and returned a null count. Either
    // way the whole replies lane read as zero and 69 people vanished from the radar — a far worse
    // bug than the staleness being fixed, and invisible unless you check the number afterwards.
    n(db.from("contacts").select("*", { count: "exact", head: true })
      .eq("status", "replied").is("hold", null)
      .or("reply_intent.is.null,reply_intent.not.in.(no,auto_reply)")),
    n(db.from("contacts").select("*", { count: "exact", head: true })
      .eq("status", "replied").is("hold", null)
      .or("reply_intent.is.null,reply_intent.not.in.(no,auto_reply)")
      .not("loom_sent_at", "is", null)),
    n(db.from("contacts").select("*", { count: "exact", head: true }).eq("status", "booked")),
  ]);

  // A contact with no channel at all can't be counted by a join, so ask directly.
  const noChannel = await n(liveContacts().is("email", null).is("linkedin_url", null));

  // The LinkedIn lane, which now begins at acceptance.
  const liToMessage = await n(liveTouches()
    .eq("channel", "linkedin_dm").eq("status", "pending").eq("template_key", "li_dm_first")
    .not("due_at", "is", null).lte("due_at", nowIso));
  const liFollowup = await n(liveTouches()
    .eq("channel", "linkedin_dm").eq("status", "pending")
    .in("template_key", ["li_fu_1", "li_fu_2", "li_dm_high_value"])
    .not("due_at", "is", null).lte("due_at", nowIso));

  // Accepted-and-not-yet-messaged.
  //
  // Subtracting dmDone from connectAccepted gave 0 when the true answer was 9: the schedule
  // repair marked DMs done from the legacy message_count for people whose connect was never
  // recorded as accepted, so the two totals describe overlapping-but-different populations and
  // the arithmetic is meaningless. Ask the actual question instead. The accepted set is small
  // enough that this is two cheap reads.
  const { data: acceptedIds } = await db.from("touches")
    .select("contact_id, contacts!inner(hold, status)")
    .eq("channel", "linkedin_connect").eq("status", "done").eq("outcome", "accepted")
    .is("contacts.hold", null).not("contacts.status", "in", LIVE);
  const ids = [...new Set((acceptedIds ?? []).map((r) => (r as { contact_id: string }).contact_id))];
  let acceptedNoDm = 0;
  for (let i = 0; i < ids.length; i += 100) {
    acceptedNoDm += await n(db.from("touches").select("*", { count: "exact", head: true })
      .eq("channel", "linkedin_dm").eq("status", "pending").in("contact_id", ids.slice(i, i + 100)));
  }

  const leads: Stage[] = [
    { key: "unscored", label: "Not scored yet", count: unscored,
      action: "Score them", href: "/outreach/leads" },
    { key: "needs_copy", label: "Scored, no copy written", count: scoredNoCopy,
      action: "Write copy", href: "/outreach/leads" },
    { key: "low_fit", label: "Scored C — weak fit", count: lowFit,
      action: "Review or disqualify", href: "/outreach/leads" },
    { key: "no_channel", label: "No email and no LinkedIn", count: noChannel,
      action: "Find a channel or drop", href: "/outreach/leads" },
  ];

  const send: Stage[] = [
    // LinkedIn starts at ACCEPTANCE. Connect requests are worked outside this dashboard and are
    // not tracked, so there is no "connects to send" stage any more — carrying 606 of them
    // buried the nine people who had actually accepted.
    { key: "li_to_message", label: "Accepted — banner message to send", count: liToMessage,
      action: "Send the banner", href: "/outreach" },
    { key: "li_followup", label: "Messaged — follow-up due", count: liFollowup,
      action: "Work the follow-ups", href: "/outreach" },
    { key: "li_messaged", label: "Messaged, waiting on them", count: dmDone,
      action: null, href: null, waiting: true },
    { key: "email_not_started", label: "Email sequence not started yet", count: emailNotStarted,
      action: "Starts automatically", href: null },
    { key: "email_running", label: "Email sequence running", count: emailStarted,
      action: null, href: null, waiting: true },
  ];

  const replies: Stage[] = [
    { key: "to_answer", label: "Replied — needs an answer", count: Math.max(0, replied - loomSent),
      action: "Reply or record a Loom", href: "/outreach/replies" },
    { key: "loom_sent", label: "Loom sent, chasing the call", count: loomSent,
      action: "Work the follow-ups", href: "/outreach/followups" },
    { key: "booked", label: "Call booked", count: booked,
      action: "Prepare the call", href: "/prospects" },
  ];

  const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
  const [emailsSentNew, emailsSentLegacy, manualDone, manualDue] = await Promise.all([
    n(db.from("messages").select("*", { count: "exact", head: true })
      .eq("direction", "outbound").eq("status", "sent").gte("created_at", startOfDay.toISOString())),
    // ⚠ BOTH TABLES, until the cron cuts over.
    //
    // The launchd cron still calls /api/email/cron, which runs the OLD pipeline and logs to
    // email_messages. Counting only the new table showed "0 sent today" while the mailboxes'
    // remaining capacity had visibly dropped by 8 — the same send, invisible, because the two
    // systems keep separate books while sharing one set of mailboxes. Drop the second term once
    // scripts/install-email-cron.sh points at /api/outreach/cron.
    n(db.from("email_messages").select("*", { count: "exact", head: true })
      .eq("direction", "outbound").eq("status", "sent").gte("created_at", startOfDay.toISOString())),
    // Worked by hand today — NOT imported today.
    //
    // The backfill and the schedule repair stamp completed_at on historical steps (correctly:
    // that is when we learned they had happened), so a naive "done since midnight" reported
    // 1,088 sent by hand on a day nothing was sent. Import paths carry a note beginning
    // "carried from" or "imported:"; the API completion path leaves it null. That is the
    // difference between a number you can act on and one that quietly lies to you.
    n(db.from("touches").select("*", { count: "exact", head: true })
      .eq("auto", false).eq("status", "done").gte("completed_at", startOfDay.toISOString())
      .is("note", null)),
    n(liveTouches().eq("auto", false).eq("status", "pending").lte("due_at", nowIso)),
  ]);

  // ── new people reached today ───────────────────────────────────────────────
  // Joined through the touch, because the message row alone cannot say whether it opened a
  // relationship or continued one. `seq` will not do it: the plans renumber, and a first touch
  // is not always seq 1 (the high-value cadence opens at seq 4, after its prep tasks).
  const FIRST_KEYS = ["email_observation", "email_high_value_first"];
  const { data: sentToday } = await db.from("messages")
    .select("id, touches!inner(template_key)")
    .eq("direction", "outbound").eq("status", "sent")
    .gte("created_at", startOfDay.toISOString());
  const sentRows = (sentToday ?? []) as unknown as { touches: { template_key: string | null } }[];
  const newCount = sentRows.filter((r) => FIRST_KEYS.includes(r.touches?.template_key ?? "")).length;
  const followUpCount = sentRows.length - newCount;
  const NEW_TARGET = Number(process.env.OUTREACH_NEW_PER_DAY ?? 25);

  // ── conversations moved today ──────────────────────────────────────────────
  //
  // A UNION OF PEOPLE, not a sum of events. Each source below is asked for contact ids and the
  // sets are then made disjoint in priority order (booked > loom > answered), so a person who
  // replied, got a Loom and booked in the same afternoon counts once — as a booking. Summing the
  // three counts would have reported three conversations moved and one person actually moved.
  //
  // Everything here is a bounded read: one day of activity, ids only.
  const dayStart = startOfDay.toISOString();
  const [loomToday, bookedToday, triagedToday, postLoomToday] = await Promise.all([
    db.from("contacts").select("id").gte("loom_sent_at", dayStart),
    db.from("contacts").select("id").gte("booked_at", dayStart),
    // stopSequence() stamps the outcome on the touches it cancels, which makes triage — pressing
    // yes / no / later on a reply — a traceable event rather than a silent column write.
    db.from("touches").select("contact_id")
      .gte("completed_at", dayStart).in("outcome", ["replied", "booked", "no"]),
    // A post-Loom follow-up sent by hand. `note is null` for the same reason as manualDone above:
    // the import paths stamp a note, and counting them would report work nobody did.
    db.from("touches").select("contact_id").eq("sequence_key", "post_loom")
      .eq("status", "done").gte("completed_at", dayStart).is("note", null),
  ]);
  const idsOf = (r: { data: unknown }) =>
    new Set(((r.data ?? []) as { id?: string; contact_id?: string }[]).map((x) => x.id ?? x.contact_id!).filter(Boolean));
  const bookedIds = idsOf(bookedToday);
  const loomIds = new Set([...idsOf(loomToday)].filter((id) => !bookedIds.has(id)));
  const answeredIds = new Set(
    [...idsOf(triagedToday), ...idsOf(postLoomToday)].filter((id) => !bookedIds.has(id) && !loomIds.has(id))
  );
  const conversationsMoved = {
    count: bookedIds.size + loomIds.size + answeredIds.size,
    repliesAnswered: answeredIds.size,
    loomsSent: loomIds.size,
    callsBooked: bookedIds.size,
  };

  const { mailboxCapacities } = await import("@/lib/email-send");
  const caps = await mailboxCapacities();

  const { dueTouches } = await import("@/lib/touches");
  const manualWorkable = (await dueTouches({ auto: false, limit: 500 })).length;

  // ── the email lane, in terms that answer "what is happening" ───────────────
  const withAddress = await n(liveContacts().not("email", "is", null));
  // "Ready" means the SENDER can actually use it: a generated object with real steps. Testing
  // `generated is not null` counted the nine half-finished rows as ready AND as awaiting copy,
  // so the two buckets summed to 342 against a total of 333. A dashboard whose parts do not add
  // up to its whole is a dashboard you stop believing.
  const readyToSend = await n(liveContacts()
    .not("email", "is", null).is("thread_message_id", null)
    .not("generated->steps", "is", null));
  const awaitingCopy = await n(liveContacts()
    .not("email", "is", null).is("thread_message_id", null)
    // Both shapes: never generated, and generated-but-no-steps (a half-finished run).
    .or("generated.is.null,generated->steps.is.null"));
  const emailDueNow = await n(liveTouches()
    .eq("channel", "email").eq("status", "pending").eq("auto", true).lte("due_at", nowIso));
  // Due, but the sender could not write to them. They are HELD, not date-shifted (see the
  // no-copy branch in lib/outreach-send.ts), so this number really does return to zero on the
  // next tick once generation catches up. The old `deferred: no written copy%` note is matched
  // too, so rows stamped before that fix still show up here instead of vanishing.
  const deferredNoCopy = await n(db.from("touches").select("*", { count: "exact", head: true })
    .eq("channel", "email").eq("status", "pending")
    .or("note.like.waiting on copy%,note.like.deferred: no written copy%"));

  return {
    at: new Date().toISOString(),
    totals: { all, live, closed, held },
    leads, send, replies,
    newToday: {
      count: newCount,
      target: NEW_TARGET,
      followUps: followUpCount,
      remaining: Math.max(0, NEW_TARGET - newCount),
    },
    conversationsMoved,
    email: {
      withAddress,
      notStarted: emailNotStarted,
      readyToSend,
      awaitingCopy,
      dueNow: emailDueNow,
      deferredNoCopy,
      running: emailStarted,
      sentToday: emailsSentNew + emailsSentLegacy,
      capacityLeft: caps.reduce((s, c) => s + c.remaining, 0),
    },
    today: {
      emailsSent: emailsSentNew + emailsSentLegacy,
      manualDone,
      emailCapacity: caps.reduce((s, c) => s + c.cap, 0),
      emailRemaining: caps.reduce((s, c) => s + c.remaining, 0),
      manualDue,
      // Genuinely workable, i.e. dependency satisfied. This was literally `manualDue`, so a
      // number labelled "workable" counted blocked touches as well and the Send page's
      // "some are blocked" indicator could never fire from it. dueTouches() already applies
      // isEligible(); ask it rather than restating the wrong number.
      manualWorkable,
    },
  };
}
