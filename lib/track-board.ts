// The LinkedIn follow-up board, built from `contacts` + `touches`.
//
// WHY THIS FILE EXISTS
//
// /track is the board Adam works every day, and until now it read the LEGACY `leads` table
// through /api/track. The rest of the system moved to contacts + touches, so the same person
// existed twice with nothing joining them, and an action on one side was invisible to the other.
// The cost was not theoretical: 145 follow-ups were due on this board and Today could not see a
// single one of them, because Today reads dueTouches() and those people had no dated touch.
//
// The MERGE DIRECTION IS: leads lose, contacts win — but /track's INTERFACE wins, because it is
// better for the work. A stage board with the next message pre-written on the card beats a flat
// queue for the job of "clear LinkedIn in twenty minutes". So the columns below are the old
// columns, expressed in the new model:
//
//   connectToday today's allowance of connection requests       (needs YOU, outside the app)
//   toConnect   the rest of the connect reservoir — NOT today    (deliberately not workable)
//   toContact   the banner is due — they accepted and are owed the first message
//   waiting     banner sent, follow-up 1 not due yet          (waiting on THEM)
//   fu1         follow-up 1 due                                (needs YOU)
//   waitingFu2  follow-up 1 sent, follow-up 2 not due yet      (waiting on THEM)
//   fu2         follow-up 2 due                                (needs YOU)
//   responded   they answered — read it and decide
//   sendLoom    they said yes — record and send the Loom
//   loomSent    Loom out, the eight post-Loom follow-ups running
//   comeBack    parked (contacts.hold)
//
// THE ONE RULE THAT MAKES THIS CHEAP: a person is on the board because they have a DATED,
// PENDING LinkedIn touch, or because their contact row says something happened (replied, Loom
// out, parked, booked). An UNDATED touch is not on the board and must not be — 1,176 people are
// carrying an undated banner step because they have not accepted a connect yet, and rendering
// them would bury the nine who have. That is the same mistake as the 606-connect queue.
//
// COST. This database is a nano instance that has been taken offline once already by disk-IO
// exhaustion. Every query below is either a head-only COUNT or a projection over a bounded set
// (dated pending LinkedIn touches ≈ 300 rows; repliers ≈ 50; Looms out ≈ 36). Nothing here reads
// a whole table, and `select("*")` on contacts is never used — the jsonb columns on a contact row
// are most of its bytes and none of them are rendered here.

import { db } from "@/lib/db";
import { renderTemplate } from "@/lib/copy/index";
import { buildNumberAsk } from "@/lib/message-template";
import { planByKey } from "@/lib/sequence-plan";
import { CLOSED_CONTACT_STATUSES } from "@/lib/types";
import { dailyConnectAllowance, allowanceReason, startOfLocalDay } from "@/lib/limits";
import { qualifiesForConnect, connectRank, connectFit } from "@/lib/connect-qualify";
import { affordabilityLabel, type Affordability } from "@/lib/affordability";

const CLOSED = CLOSED_CONTACT_STATUSES as string[];

/** The columns a person can be sitting in. */
export type StageKey =
  | "connectToday" | "toConnect"
  | "toContact" | "waiting" | "fu1" | "waitingFu2" | "fu2"
  | "responded" | "sendLoom" | "loomSent" | "comeBack";

export interface BoardCard {
  /** The CONTACT id. Every action on this board addresses a contact or one of its touches. */
  id: string;
  full_name: string | null;
  company: string | null;
  profile_url: string | null;
  email: string | null;
  language: "sv" | "en" | null;
  is_important: boolean;
  tier: "standard" | "high_value";
  score_tier: "A" | "B" | "C" | null;
  status: string;
  hold: string | null;
  /** The pending touch this card is about, when the card represents a step to work. */
  touch_id: string | null;
  template_key: string | null;
  label: string | null;
  due_at: string | null;
  /** Days past due. 0 when it is not overdue — the card never invents urgency. */
  overdue: number;
  last_outbound_at: string | null;
  /** Why this step is not workable yet, e.g. "Waiting on step 2". Null when it is workable. */
  blocked_reason: string | null;
  /**
   * The message, already written, ready to paste. The single most useful thing the old board
   * had — resolved server-side from lib/copy so the clipboard is one click and no network.
   */
  copy: string | null;
  /** Their reply, for triage without leaving the dashboard. */
  lastReply: string | null;
  /** Post-Loom sequence state, for the Loom sent column. */
  loom: { step: number; total: number; next_at: string | null; touch_id: string | null; copy: string | null } | null;
  /**
   * Filed Allabolag accounts, when we have them: "24 MSEK · 31 anställda", or the reason we do not.
   * Shown on connect cards so a scarce profile load is spent with the evidence visible, not on
   * trust in an invisible sort. Null outside the connect columns, where it is noise.
   */
  affordability: { state: "confirmed" | "rejected" | "unknown"; label: string } | null;
  /** Whether content can reach this business's buyer — the first key the connect list sorts on. */
  fit: { tier: "A" | "B" | "none"; reason: string } | null;
}

export interface TrackBoard {
  at: string;
  numbers: {
    peopleMessaged: number; messagesSent: number; replies: number;
    looms: number; callsBooked: number; important: number;
    baseline: { manual_messages_sent: number; manual_replies: number; manual_looms_sent: number };
    /** The day's connect pacing — see lib/limits.ts for why these numbers are what they are. */
    connects: {
      /** Marked Requested since local midnight. */
      sentToday: number;
      /** How many the day allows in total (ramped). */
      allowance: number;
      /** allowance - sentToday, floored at 0. This is the size of the Today column. */
      remaining: number;
      /** Everyone eligible for a request, whether or not they are rendered. */
      pool: number;
      /** How many of the pool were actually read — the queue column shows a WINDOW, not all. */
      windowed: number;
      /** Why the allowance is what it is, e.g. "ramp day 2 — back off the restriction". */
      reason: string;
    };
  };
  stages: Record<StageKey, BoardCard[]>;
  archive: { booked: BoardCard[]; saidNo: BoardCard[]; noReply: BoardCard[]; saved: BoardCard[] };
  /** Archive is a COUNT on the main read and a list only when asked for — see buildTrackBoard. */
  archiveCounts: { booked: number; saidNo: number; noReply: number; saved: number };
  funnel: { live: number; messaged: number; replied: number; booked: number; replyRate: number };
  tiers: { A: number; B: number; C: number };
}

// The exact columns the board renders. Never `*`: a contact row's jsonb (raw, signals, generated,
// profile_snapshot) is the bulk of its bytes and none of it appears on a card.
const CARD_COLS =
  "id, full_name, first_name, company, title, headline, segment, source, website, email, linkedin_url, language, is_important, " +
  "tier, score_tier, status, hold, hold_until, loom_url, loom_sent_at, replied_at, reply_intent, " +
  "reply_body, last_reply_snippet, last_outbound_at, booked_at, linkedin_status, disqualified, registry, industry, " +
  // Only the ONE key out of `raw`, never the whole blob: `raw` carries the full scraped profile and
  // pulling it for every card on the board would cost more than the rest of the query put together.
  "affordability:raw->affordability";

type ContactRow = {
  id: string; full_name: string | null; first_name: string | null; company: string | null;
  // Read by lib/connect-qualify.ts — the connect gate gets these from the pool rows.
  title: string | null; segment: string | null; source: string | null;
  disqualified: boolean | null; affordability: Affordability | null;
  registry: { industry?: string | null } | null; industry: string | null; headline: string | null;
  website: string | null; email: string | null; linkedin_url: string | null;
  language: "sv" | "en" | null; is_important: boolean | null;
  tier: "standard" | "high_value"; score_tier: "A" | "B" | "C" | null;
  status: string; hold: string | null; hold_until: string | null;
  linkedin_status: string | null;
  loom_url: string | null; loom_sent_at: string | null; replied_at: string | null;
  reply_intent: string | null; reply_body: string | null; last_reply_snippet: string | null;
  last_outbound_at: string | null; booked_at: string | null;
};

type TouchRow = {
  id: string; contact_id: string; sequence_key: string; seq: number; channel: string;
  template_key: string | null; label: string | null; status: string; due_at: string | null;
  depends_on_seq: number | null; outcome: string | null;
};

const LI_FIRST = ["li_dm_first", "li_dm_high_value"];
const daysSince = (iso: string | null) =>
  iso ? Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000)) : 0;

/** Resolve a touch's message from the CODE plan, not from the label frozen on the row. */
function copyFor(c: ContactRow, templateKey: string | null): string | null {
  if (!templateKey) return null;
  const r = renderTemplate(templateKey, {
    full_name: c.full_name,
    first_name: c.first_name,
    company: c.company,
    language: (c.language ?? "en") as "sv" | "en",
    website: c.website,
    loom_url: c.loom_url,
    value_snippet: null,
    asset_url: null,
  });
  return r.body.trim() || null;
}

function cardOf(c: ContactRow, extra: Partial<BoardCard> = {}): BoardCard {
  return {
    id: c.id,
    full_name: c.full_name,
    company: c.company,
    profile_url: c.linkedin_url,
    email: c.email,
    language: c.language,
    is_important: !!c.is_important,
    tier: c.tier,
    score_tier: c.score_tier,
    status: c.status,
    hold: c.hold,
    touch_id: null,
    template_key: null,
    label: null,
    due_at: null,
    overdue: 0,
    last_outbound_at: c.last_outbound_at,
    blocked_reason: null,
    copy: null,
    // The reply itself on the card. `reply_body` is what the inbox classified; the snippet is the
    // fallback for anything carried over from the old board.
    lastReply: c.reply_body ?? c.last_reply_snippet ?? null,
    loom: null,
    affordability: null,
    fit: null,
    ...extra,
  };
}

async function contactsByIds(ids: string[]): Promise<Map<string, ContactRow>> {
  const out = new Map<string, ContactRow>();
  for (let i = 0; i < ids.length; i += 100) {
    // Batched: an `.in()` with thousands of ids builds a URL long enough to be rejected.
    const { data, error } = await db.from("contacts").select(CARD_COLS).in("id", ids.slice(i, i + 100));
    if (error) throw new Error(error.message);
    for (const c of (data ?? []) as unknown as ContactRow[]) out.set(c.id, c);
  }
  return out;
}

const headCount = async (q: PromiseLike<{ count: number | null }>) => (await q).count ?? 0;

/**
 * Build the board.
 *
 * `archive: true` additionally materialises the four archive lists. The board itself never does:
 * "no reply, ran out" alone is 266 people, and paying for them on every render of a page whose
 * archive is collapsed by default is exactly the kind of read that cost 20MB a page load once.
 */
/**
 * High-value contacts whose prep is not finished, and who therefore must not appear in the
 * connect queue however pending their first LinkedIn message looks.
 *
 * HIGH_VALUE_PLAN gates that message behind `depends_on_seq: 3` — research, asset, channels — and
 * the pool query is a flat template_key read that cannot see dependencies. Without this, importing
 * someone into the lane put them straight into the day's connect work with nothing built for them.
 */
async function unfinishedPrep(): Promise<Set<string>> {
  const { data: lane, error } = await db.from("contacts").select("id").eq("tier", "high_value");
  if (error) throw new Error(`unfinishedPrep: ${error.message}`);
  const ids = (lane ?? []).map((r) => (r as { id: string }).id);
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await db.from("touches").select("contact_id, status")
      .in("contact_id", ids.slice(i, i + 100)).eq("channel", "task");
    for (const t of (data ?? []) as { contact_id: string; status: string }[]) {
      if (t.status !== "done" && t.status !== "skipped") out.add(t.contact_id);
    }
  }
  return out;
}

export async function buildTrackBoard(opts: { archive?: boolean } = {}): Promise<TrackBoard> {
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const LIVE_NOT = `(${CLOSED.join(",")})`;

  // ── 1. the LinkedIn lane: dated, pending LinkedIn steps on live, unparked contacts ─────────
  const { data: liData, error: liErr } = await db.from("touches")
    .select("id, contact_id, sequence_key, seq, channel, template_key, label, status, due_at, depends_on_seq, outcome, contacts!inner(hold, status)")
    .eq("channel", "linkedin_dm").eq("status", "pending")
    .not("due_at", "is", null)
    // The hold and closed filters belong in the QUERY. Applied only in the loop they would be
    // spent limit — order by due_at puts the oldest first and the whole email backfill landed
    // parked with old dates, so held rows would fill the page and live work would sit behind it.
    .is("contacts.hold", null)
    .not("contacts.status", "in", LIVE_NOT)
    .order("due_at", { ascending: true })
    .limit(600);
  if (liErr) throw new Error(liErr.message);
  const liTouches = ((liData ?? []) as unknown as (TouchRow & { contacts: unknown })[])
    .map(({ contacts: _c, ...t }) => { void _c; return t as TouchRow; });

  // One card per PERSON, not per touch. A contact can carry both an undated follow-up 2 and a due
  // follow-up 1; the board is a list of people to act on and showing them twice reads as a bug.
  const nextPerContact = new Map<string, TouchRow>();
  for (const t of liTouches) {
    const cur = nextPerContact.get(t.contact_id);
    if (!cur || (t.due_at ?? "") < (cur.due_at ?? "")) nextPerContact.set(t.contact_id, t);
  }

  // Siblings, for the dependency check — a follow-up whose predecessor was never marked done is
  // shown greyed with its reason rather than silently vanishing.
  const laneIds = [...nextPerContact.keys()];
  const siblings = new Map<string, TouchRow[]>();
  for (let i = 0; i < laneIds.length; i += 100) {
    const { data } = await db.from("touches")
      .select("id, contact_id, sequence_key, seq, channel, template_key, label, status, due_at, depends_on_seq, outcome")
      .in("contact_id", laneIds.slice(i, i + 100)).eq("channel", "linkedin_dm");
    for (const t of (data ?? []) as TouchRow[]) {
      const arr = siblings.get(t.contact_id) ?? [];
      arr.push(t);
      siblings.set(t.contact_id, arr);
    }
  }

  // ── 2. the conversation columns: replied, Loom out, parked ─────────────────────────────────
  const [repliedRes, loomRes, heldRes] = await Promise.all([
    db.from("contacts").select(CARD_COLS).eq("status", "replied").is("hold", null).limit(300),
    // Everyone with a Loom out who has not booked or been closed off. `loom_sent_at` is the flag,
    // and it must be checked against status explicitly: a booked contact keeps the timestamp
    // forever and would otherwise sit in the Loom column after the call was in the diary.
    db.from("contacts").select(CARD_COLS).not("loom_sent_at", "is", null)
      .in("status", ["active", "replied", "ready", "scored"]).is("hold", null).limit(300),
    db.from("contacts").select(CARD_COLS).not("hold", "is", null).limit(300),
  ]);
  for (const r of [repliedRes, loomRes, heldRes]) if (r.error) throw new Error(r.error.message);
  const replied = (repliedRes.data ?? []) as unknown as ContactRow[];
  const loomOut = (loomRes.data ?? []) as unknown as ContactRow[];
  const held = (heldRes.data ?? []) as unknown as ContactRow[];

  // The post-Loom sequence state for the Loom column: which of the eight is next, and its copy.
  const loomIds = loomOut.map((c) => c.id);
  const loomTouches = new Map<string, TouchRow[]>();
  for (let i = 0; i < loomIds.length; i += 100) {
    const { data } = await db.from("touches")
      .select("id, contact_id, sequence_key, seq, channel, template_key, label, status, due_at, depends_on_seq, outcome")
      .in("contact_id", loomIds.slice(i, i + 100)).eq("sequence_key", "post_loom")
      .order("seq", { ascending: true });
    for (const t of (data ?? []) as TouchRow[]) {
      const arr = loomTouches.get(t.contact_id) ?? [];
      arr.push(t);
      loomTouches.set(t.contact_id, arr);
    }
  }
  const loomTotal = planByKey("post_loom").length;

  // Contact rows for the LinkedIn lane. Fetched last so the ids are already known.
  const laneContacts = await contactsByIds(laneIds);

  // ── 3. assign every person to exactly one column ───────────────────────────────────────────
  const stages: Record<StageKey, BoardCard[]> = {
    connectToday: [], toConnect: [], toContact: [], waiting: [], fu1: [], waitingFu2: [], fu2: [],
    responded: [], sendLoom: [], loomSent: [], comeBack: [],
  };
  const placed = new Set<string>();

  // Conversation columns take precedence over the cadence columns: someone who replied is not
  // also owed a follow-up, and a card in two columns offering two different next messages is
  // exactly the "two cards for one person" bug the old board had with Loom sent.
  for (const c of held) {
    placed.add(c.id);
    // `paused` is the email backfill's parking, not a decision Adam made on this board. It is
    // carried as a card so nothing is invisible, but snoozed/saved is what "come back later" means.
    stages.comeBack.push(cardOf(c));
  }
  for (const c of loomOut) {
    if (placed.has(c.id)) continue;
    placed.add(c.id);
    const ts = loomTouches.get(c.id) ?? [];
    const done = ts.filter((t) => t.status === "done").length;
    const next = ts.find((t) => t.status === "pending");
    stages.loomSent.push(cardOf(c, {
      touch_id: next?.id ?? null,
      template_key: next?.template_key ?? null,
      label: next?.label ?? null,
      due_at: next?.due_at ?? null,
      overdue: next?.due_at && next.due_at <= nowIso ? daysSince(next.due_at) : 0,
      loom: {
        step: done,
        total: loomTotal,
        next_at: next?.due_at ?? null,
        touch_id: next?.id ?? null,
        copy: copyFor(c, next?.template_key ?? null),
      },
    }));
  }
  for (const c of replied) {
    if (placed.has(c.id)) continue;
    placed.add(c.id);
    // "They said yes" vs "read it and decide". reply_intent is set by the board's own Yes button
    // and by the reply classifier; it is what the old `loom_queued` status meant.
    // A yes now needs a NUMBER, not a Loom. Everyone who answers the old first DM answers it with
    // a thumbs up — they were never asked for anything else — so the card that used to say
    // "record it" carries the bridge message instead. Recording still happens; it just happens
    // after there is a channel to send it to, and a page to put it in.
    // ONLY a yes gets the ask pre-written. `responded` is "they answered — read it and decide",
    // and those replies include questions, no-thanks and out-of-office; handing every one of them
    // a number request one click from the clipboard is how the wrong message gets sent fast.
    if (c.reply_intent === "interested") {
      stages.sendLoom.push(cardOf(c, {
        copy: buildNumberAsk(c.full_name ?? "", (c.language ?? "en") as "sv" | "en"),
      }));
    } else {
      stages.responded.push(cardOf(c));
    }
  }

  for (const [cid, t] of nextPerContact) {
    if (placed.has(cid)) continue;
    const c = laneContacts.get(cid);
    if (!c) continue;
    placed.add(cid);

    const sibs = siblings.get(cid) ?? [];
    const dep = t.depends_on_seq == null ? null
      : sibs.find((s) => s.sequence_key === t.sequence_key && s.seq === t.depends_on_seq) ?? null;
    const due = !!t.due_at && new Date(t.due_at).getTime() <= nowMs;
    const blocked = due && dep && dep.status !== "done" ? `Waiting on ${dep.label ?? `step ${dep.seq}`}` : null;

    const card = cardOf(c, {
      touch_id: t.id,
      template_key: t.template_key,
      label: t.label,
      due_at: t.due_at,
      overdue: due ? daysSince(t.due_at) : 0,
      blocked_reason: blocked,
      copy: copyFor(c, t.template_key),
    });

    const key = t.template_key ?? "";

    // ⚠ THE BANNER IS NOT A DATE, IT IS AN ACCEPTANCE.
    //
    // A first LinkedIn DM only makes sense to somebody who is already a connection — the copy
    // opens "jag har gjort en banner åt dig" and you cannot DM a stranger. Under the old
    // email-first plan the banner sat at day_offset 8 and was dated by anchorPlan() the moment
    // the first cold EMAIL went out, so 144 people who had never been sent a connection request
    // were carrying a dated banner touch and landing in "Waiting" — a column that says "sent ·
    // follow-up not due yet" about people nothing had been sent to. Worse, the date passes:
    // every one of them was days away from arriving in "Send banner" telling Adam to message a
    // non-connection.
    //
    // linkedin_status is the fact, not the date. It is written 'connected' by the acceptance
    // import (lib/accept-import.ts) and nowhere else, so it is the only trustworthy answer to
    // "can I message this person". Anyone whose next LinkedIn step is the first DM and who has
    // not accepted belongs in front of the board as a CONNECT, not behind it as a wait.
    const connected = c.linkedin_status === "connected";
    if (LI_FIRST.includes(key) && !connected) {
      // Not a banner step. They are a connect, and connects are built by the POOL QUERY below
      // rather than here — this loop only sees people carrying a DATED touch, and the connect
      // reservoir is overwhelmingly undated (nobody dates a step for someone who has not
      // accepted yet). Building the queue from this loop is what made it look like there were
      // 57 people left to connect with when there are over a thousand.
      //
      // Requested and unanswered is a lottery ticket, not a task, and is excluded there too.
      continue;
    }

    if (LI_FIRST.includes(key)) stages[due ? "toContact" : "waiting"].push(card);
    else if (key === "li_fu_1") stages[due ? "fu1" : "waiting"].push(card);
    else if (key === "li_fu_2") stages[due ? "fu2" : "waitingFu2"].push(card);
    else stages[due ? "fu2" : "waitingFu2"].push(card);
  }

  // ── 3b. the connect reservoir, and the slice of it that is today's work ────────────────────
  //
  // THE POINT OF SPLITTING THIS IN TWO. Every connection request is a LinkedIn profile load, and
  // profile loads over time are what the scraping detector counts — the thing that has restricted
  // this account six times. A single column holding the whole reservoir is an instruction to work
  // until it is empty, which is exactly the burst that gets flagged. So the board renders the
  // day's allowance as the work, and the rest as inventory that is explicitly NOT today's.
  //
  // The pool is everyone ENROLLED in the LinkedIn plan who has not been asked yet: a pending
  // first-DM touch (dated or not — the undated ones are the reservoir), live, unparked, and not
  // already 'requested' or 'connected'. People with no profile URL stay in the queue carrying
  // their reason, but can never enter today's list, because "find their profile" is a different
  // job from "send the request".
  const POOL_WINDOW = 600;   // rows READ, not the true total — the count below is the truth.
  const [poolCountRes, poolRowsRes, sentTodayRes] = await Promise.all([
    // The two column-level halves of the connect gate (lib/connect-qualify.ts) are applied HERE, in
    // SQL, so the count and the cards are filtered by the same thing. The third rule — the
    // credibility-business test — is a regex over company+title and cannot run in SQL, so it is
    // applied to the rows below and the count is reconciled with them.
    db.from("touches").select("id, contacts!inner(id)", { count: "exact", head: true })
      .eq("channel", "linkedin_dm").eq("status", "pending").in("template_key", LI_FIRST)
      .in("contacts.linkedin_status", ["none", "resolved", "searching", "failed"])
      .is("contacts.hold", null).not("contacts.status", "in", LIVE_NOT)
      .eq("contacts.language", "sv").not("contacts.segment", "eq", "brand")
      .eq("contacts.disqualified", false),
    db.from("touches").select(`contact_id, contacts!inner(${CARD_COLS})`)
      .eq("channel", "linkedin_dm").eq("status", "pending").in("template_key", LI_FIRST)
      .in("contacts.linkedin_status", ["none", "resolved", "searching", "failed"])
      .is("contacts.hold", null).not("contacts.status", "in", LIVE_NOT)
      .eq("contacts.language", "sv").not("contacts.segment", "eq", "brand")
      // The rubric's hard stop — a competitor, or not a real business. Written by scorePatch()
      // and, until 2026-09-08, read by nothing: see the note in lib/touches.ts. Applied to the
      // count above and the rows here together, so the two never disagree.
      .eq("contacts.disqualified", false)
      .limit(POOL_WINDOW),
    // How many went out today. linkedin_requested_at is written by /api/track/contact when a card
    // is marked Requested (migration 0025); the 616 contacts requested before that column existed
    // carry null and correctly count for no day.
    db.from("contacts").select("id", { count: "exact", head: true })
      .gte("linkedin_requested_at", startOfLocalDay()),
  ]);
  for (const r of [poolCountRes, poolRowsRes, sentTodayRes]) if (r.error) throw new Error(r.error.message);

  // ⚠ THE HIGH-VALUE GATE.
  //
  // `li_dm_high_value` is in LI_FIRST because it IS the lane's first LinkedIn message — but in
  // HIGH_VALUE_PLAN that step carries `depends_on_seq: 3`, i.e. it cannot be worked until the
  // research is done, the asset is built and the channels are found. The pool query above is a
  // flat "pending touch with this template_key" read and knows nothing about dependencies, so
  // fourteen people imported into the high-value lane on 2026-08-28 landed straight in the
  // connect queue with nothing built for them yet. Their message leads with the asset; sending
  // it before the asset exists is not an early send, it is a message that makes no sense.
  //
  // So the prep state is read for exactly those contacts and the ungated ones are dropped. It is
  // one extra query over at most POOL_WINDOW rows, and only for the high-value lane.
  // Computed over the WHOLE lane, not just the rendered window, so the pool COUNT is gated by
  // the same rule as the cards. The lane is hand-picked and small, so this stays cheap.
  const prepUnfinished = await unfinishedPrep();

  const poolSeen = new Set<string>();
  const poolCards: BoardCard[] = [];
  // Refused by the credibility-business rule. Counted, never rendered — a queue that shows the
  // people it will not let you work is the 606-connect queue all over again.
  let unqualified = 0;
  for (const row of (poolRowsRes.data ?? []) as unknown as { contact_id: string; contacts: ContactRow }[]) {
    const c = row.contacts;
    if (!c || poolSeen.has(c.id)) continue;   // one card per person, not per touch
    // Still in prep — they belong to /outreach/high-value until the asset exists.
    if (prepUnfinished.has(c.id)) continue;

    // ⚠ THE QUALIFICATION GATE. See lib/connect-qualify.ts for the evidence behind each rule.
    //
    // A missing profile URL is NOT a disqualification — it is different work, and the board keeps
    // those as research cards below. Everything else is dropped outright: the day's allowance is
    // 8-25 requests and each one costs a profile load, so an unqualified name at the top of that
    // list is not a wasted slot, it is the whole day's outreach spent on someone the evidence says
    // will not answer.
    const q = qualifiesForConnect(c);
    if (!q.ok && q.reason !== "no LinkedIn profile — find it first") { unqualified += 1; continue; }

    poolSeen.add(c.id);
    const aff = c.affordability;
    const fit = connectFit(c);
    poolCards.push(cardOf(c, {
      // No date and no message: neither exists yet. Carrying the banner's due_at here is what
      // made this look like a scheduled step in the first place.
      label: null, due_at: null, overdue: 0, copy: null,
      blocked_reason: c.linkedin_url ? null : "no LinkedIn profile — find it first",
      fit: { tier: fit.tier, reason: fit.reason },
      affordability: aff
        ? { state: aff.state, label: affordabilityLabel(aff) }
        : { state: "unknown", label: "not looked up yet" },
    }));
  }

  const allowance = dailyConnectAllowance();
  const sentToday = sentTodayRes.count ?? 0;
  const remaining = Math.max(0, allowance - sentToday);

  // ⭐ important → most overdue → soonest due. The action columns are a work queue; the waiting
  // rooms are ordered by when they will come back.
  const byUrgency = (a: BoardCard, b: BoardCard) =>
    Number(b.is_important) - Number(a.is_important) ||
    (a.due_at ?? "9999").localeCompare(b.due_at ?? "9999");
  const byRecent = (a: BoardCard, b: BoardCard) =>
    Number(b.is_important) - Number(a.is_important) ||
    (b.last_outbound_at ?? "").localeCompare(a.last_outbound_at ?? "");
  // The connect queue has no dates at all, so due_at ordering says nothing.
  //
  // ⚠ THIS NO LONGER SORTS ON score_tier, AND THAT IS THE POINT. `score_tier ?? "Z"` put every
  // unscored contact last — and as of 2026-09-03 the unscored population is where all 41 positive
  // replies and all 7 bookings came from, while the 56 scored contacts in the lane produced none.
  // The old order was therefore burying the only cohort with a track record, behind a score the
  // weekly research loop found has no signal at all (tier A converts like tier C).
  //
  // Everyone reaching this point has already passed the qualification gate, so there is nothing
  // left to rank by evidence. Starred first, then stable alphabetical — a stable order matters
  // more than a clever one here, because Adam works this list by hand across days and a queue that
  // reshuffles itself is one he loses his place in.
  //
  // ⭐ FILED ACCOUNTS DO SORT, THOUGH, AND THEY ARE THE ONLY THING THAT DOES.
  //
  // connectRank() puts a company whose Allabolag filing sits inside Adam's band (10-200 MSEK,
  // 5-100 staff) above one we could not check. That is not a rubric grade — it is a fact about
  // the company rather than a judgement about the person, which is exactly the distinction the
  // note above is drawing. Companies outside the band never reach here: they are refused by the
  // gate, because a profile load spent on a company that demonstrably cannot pay is the day's
  // outreach thrown away.
  // ⚠ DELIVERABILITY BEFORE MONEY. A business Adam can grow, whose accounts he has not checked,
  // outranks a verified-in-band company he cannot grow — see connectOrder() in connect-qualify.ts.
  const fitRank = (c: BoardCard) => (c.fit?.tier === "A" ? 0 : c.fit?.tier === "B" ? 1 : 2);
  const byPromise = (a: BoardCard, b: BoardCard) =>
    Number(b.is_important) - Number(a.is_important) ||
    fitRank(a) - fitRank(b) ||
    connectRank(a.affordability) - connectRank(b.affordability) ||
    (a.company ?? "").localeCompare(b.company ?? "") ||
    (a.full_name ?? "").localeCompare(b.full_name ?? "");
  for (const k of Object.keys(stages) as StageKey[]) {
    stages[k].sort(
      k === "toConnect" || k === "connectToday" ? byPromise
        : k === "responded" || k === "sendLoom" ? byRecent : byUrgency
    );
  }

  // Best-first, then cut at the day's remaining allowance. Anyone without a profile URL sinks to
  // the reservoir regardless of how good they are — they are a research job, not a send.
  poolCards.sort(byPromise);
  const sendable = poolCards.filter((c) => c.profile_url);
  const research = poolCards.filter((c) => !c.profile_url);
  stages.connectToday = sendable.slice(0, remaining);
  // The queue column is a WINDOW on the reservoir, not the whole of it — rendering 1,100 cards
  // would cost more than the rest of the board put together. numbers.connects.pool is the truth.
  stages.toConnect = [...sendable.slice(remaining), ...research].slice(0, 100);

  // ── 4. the numbers ─────────────────────────────────────────────────────────────────────────
  const C = () => db.from("contacts").select("*", { count: "exact", head: true });
  const T = () => db.from("touches").select("*", { count: "exact", head: true });
  const [
    peopleMessaged, messagesSent, replies, looms, callsBooked, important,
    live, archBooked, archSaidNo, archNoReply, archSaved, tierA, tierB, tierC,
  ] = await Promise.all([
    // People whose banner actually went out — a person count, not a message count.
    headCount(T().in("template_key", LI_FIRST).eq("status", "done")),
    headCount(T().eq("channel", "linkedin_dm").eq("status", "done")),
    headCount(C().not("replied_at", "is", null)),
    headCount(C().not("loom_sent_at", "is", null)),
    headCount(C().eq("status", "booked")),
    headCount(C().eq("is_important", true)),
    headCount(C().is("hold", null).not("status", "in", LIVE_NOT)),
    headCount(C().eq("status", "booked")),
    // "Said no" is a disqualification that happened AFTER a conversation. 1,630 contacts are
    // disqualified by the rubric and were never messaged; `last_outbound_at` is what separates
    // the 69 people who actually turned Adam down from the pile that never heard from him.
    headCount(C().eq("status", "disqualified").not("last_outbound_at", "is", null)),
    // Ran out of LinkedIn: the last follow-up is behind them and they never answered.
    headCount(T().eq("template_key", "li_fu_2").eq("status", "done")),
    headCount(C().eq("hold", "saved")),
    headCount(C().eq("score_tier", "A")),
    headCount(C().eq("score_tier", "B")),
    headCount(C().eq("score_tier", "C")),
  ]);

  // The off-dashboard baseline Adam typed in — messages sent before this existed. Additive, and
  // stored in `settings`, which is the one table both the old and new models share.
  const { data: settings } = await db.from("settings").select("*").limit(1).maybeSingle();
  const s = (settings ?? {}) as Record<string, number | null>;
  const baseline = {
    manual_messages_sent: Number(s.manual_messages_sent ?? 0),
    manual_replies: Number(s.manual_replies ?? 0),
    manual_looms_sent: Number(s.manual_looms_sent ?? 0),
  };

  // ── 5. the archive, only when asked ────────────────────────────────────────────────────────
  const archive: TrackBoard["archive"] = { booked: [], saidNo: [], noReply: [], saved: [] };
  if (opts.archive) {
    const [bk, no, sv] = await Promise.all([
      db.from("contacts").select(CARD_COLS).eq("status", "booked").order("booked_at", { ascending: false }).limit(100),
      db.from("contacts").select(CARD_COLS).eq("status", "disqualified").not("last_outbound_at", "is", null)
        .order("last_outbound_at", { ascending: false }).limit(150),
      db.from("contacts").select(CARD_COLS).eq("hold", "saved").limit(100),
    ]);
    archive.booked = ((bk.data ?? []) as unknown as ContactRow[]).map((c) => cardOf(c));
    archive.saidNo = ((no.data ?? []) as unknown as ContactRow[]).map((c) => cardOf(c));
    archive.saved = ((sv.data ?? []) as unknown as ContactRow[]).map((c) => cardOf(c));

    // Ran out: capped, newest first. There are 266 of these and they need nothing from anyone —
    // the list exists so a conversation can be revived, not so it can be read.
    const { data: ranOut } = await db.from("touches")
      .select("contact_id, completed_at, contacts!inner(status, hold)")
      .eq("template_key", "li_fu_2").eq("status", "done")
      .is("contacts.hold", null).not("contacts.status", "in", LIVE_NOT)
      .order("completed_at", { ascending: false }).limit(100);
    const ids = [...new Set(((ranOut ?? []) as unknown as { contact_id: string }[]).map((r) => r.contact_id))];
    const rows = await contactsByIds(ids);
    archive.noReply = ids.map((id) => rows.get(id)).filter(Boolean).map((c) => cardOf(c!));
  }

  return {
    at: nowIso,
    numbers: {
      peopleMessaged: peopleMessaged,
      messagesSent: messagesSent + baseline.manual_messages_sent,
      replies: replies + baseline.manual_replies,
      looms: looms + baseline.manual_looms_sent,
      callsBooked,
      important,
      baseline,
      connects: {
        sentToday, allowance, remaining,
        // Gated high-value people are not in the queue, so they are not in its number either.
      // The DB count knows the column filters but not the credibility regex, so it overstates.
      // When the window was not saturated it has read the whole reservoir and the rendered cards
      // ARE the truth; when it was, fall back to the DB count as a floor and say so via `windowed`.
      pool: (poolRowsRes.data ?? []).length < POOL_WINDOW
        ? poolCards.length
        : Math.max(0, (poolCountRes.count ?? poolCards.length) - prepUnfinished.size - unqualified),
        windowed: poolCards.length,
        reason: allowanceReason(),
      },
    },
    stages,
    archive,
    archiveCounts: { booked: archBooked, saidNo: archSaidNo, noReply: archNoReply, saved: archSaved },
    funnel: {
      live,
      messaged: peopleMessaged,
      replied: replies,
      booked: callsBooked,
      replyRate: peopleMessaged ? Math.round((replies / peopleMessaged) * 100) : 0,
    },
    tiers: { A: tierA, B: tierB, C: tierC },
  };
}
