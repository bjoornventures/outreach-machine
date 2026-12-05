// One button, one schedule, every channel.
//
// Replaces lib/email-day.ts. Same seven-step shape and the same progress object, so the panel
// in components/email-shared.tsx renders it unchanged — but the send step now walks due
// TOUCHES rather than the email-only follow-up queue, which is what makes one runner able to
// serve email, LinkedIn, Instagram and phone from a single cadence.
//
// The order is not cosmetic. Replies come FIRST because a reply kills the sequence, and anyone
// who answered must be pulled out before the sender picks today's batch — otherwise they get
// chased for a message they already replied to. That ordering bug is why the step list looks
// like this and not like the more obvious "send, then check replies".
//
// What it can and cannot send:
//   email      — sends unattended, inside per-mailbox warm-up caps.
//   everything else — QUEUED for Adam. LinkedIn because automating it restricted the account
//                     four times; Instagram because Meta's API does not permit cold outbound
//                     at all. Neither is a setting.

// Replies are matched against `contacts`, NOT the legacy `email_prospects` table. When the cron
// moved to this runner the send path came with it but reply detection did not, so every person
// emailed through the new pipeline was invisible to the matcher — see lib/outreach-inbox.ts.
import { syncAllMailboxesForContacts } from "./outreach-inbox";
import { syncAllBookings } from "./email-calcom";
import { runOutreachSource, type OutreachSourceResult } from "./outreach-source";
import { dailyConnectAllowance } from "./limits";
import { qualifiesForConnect } from "./connect-qualify";
import { scoreContactBatch } from "./outreach-scoring";
import { generateBatch } from "./outreach-generate";
import { sendDueTouches, type SendBatchResult } from "./outreach-send";
import { listContacts, upsertContact } from "./contacts";
import { dueTouches, syncSequenceCatalog } from "./touches";
import { totalRemainingToday } from "./email-send";
import { linkedInSteps, queueGroup, sequenceKeyFor } from "./sequence-plan";
import {
  companyKey, findDecisionMakers, groupDecisionMakers, isSendableEmail, resolveCompany,
  type DecisionMaker,
} from "./brand-people";
import { dateEmailStepsFrom } from "./accept-import";
import { CLOSED_CONTACT_STATUSES, type Contact } from "./types";
import { db } from "./db";

export type OutreachDayStep =
  | "replies" | "bookings" | "source" | "score" | "generate" | "send" | "handoff" | "queue" | "done";

/**
 * How many contacts one tick writes copy for.
 *
 * Raised from 10 to 20 once the lane was proven end to end. Copy is the binding constraint on
 * volume, not sending: 107 contacts were ready to go while 225 sat waiting on the writer, which
 * at 10 a tick is five days of artificial silence against mailboxes carrying 120 a day.
 *
 * The cost is wall-clock inside the tick, not risk — each one is a `claude -p` spawn, so 20 puts
 * a run around 20 minutes. That is fine now the route returns immediately and the work is
 * detached; it was not fine when the request was held open and curl gave up at fifteen.
 */
const GEN_CAP = Number(process.env.OUTREACH_GEN_CAP ?? 20);
/** Below this many days of send budget in the pool, top up. Sourcing is the only step that costs money. */
// Days of send capacity the pool must hold before sourcing is skipped. Raised from 2 on
// 2026-09-08: at 2 days the trigger sat just below the pool and a single good sending day put the
// lane into a sourcing run it then had to wait on. Sourcing is cheap relative to an idle mailbox.
const RUNWAY_DAYS = 3;

/** Filed-account lookups per run. One Apify search each, so it stays small and repeats hourly. */
const AFFORDABILITY_PER_RUN = 15;

/**
 * How many people could receive a connection request today if Adam worked the whole queue.
 *
 * This is deliberately the SAME question lib/track-board.ts asks, answered the same way: the SQL
 * halves of the gate in the query, the regex half in JS over the rows. It is capped rather than
 * paged — the only thing the caller does with it is compare it to three days of allowance (75), so
 * counting past a few hundred is wasted work on a scheduled job.
 */
async function connectQualifiedCount(): Promise<number> {
  // ⚠ `affordability` has to come along. qualifiesForConnect() refuses a company whose filed
  // accounts sit outside the band, so a count taken without it reads rejected companies as
  // workable, over-reports the runway and quietly skips the top-up the connect lane needed.
  const { data, error } = await db.from("touches")
    .select("contact_id, contacts!inner(id, company, title, language, segment, source, linkedin_url, disqualified, registry, industry, affordability:raw->affordability)")
    .eq("channel", "linkedin_dm").eq("status", "pending")
    .in("template_key", ["li_dm_first", "li_dm_high_value"])
    .in("contacts.linkedin_status", ["none", "resolved", "searching", "failed"])
    .is("contacts.hold", null)
    .eq("contacts.disqualified", false)
    .eq("contacts.language", "sv")
    .not("contacts.segment", "eq", "brand")
    .limit(400);
  if (error) {
    // A failed count must not trigger a paid sourcing run on its own. Report "plenty" and let the
    // email runway decide this tick.
    console.error(`[outreach-day] connect runway check failed: ${error.message}`);
    return Number.MAX_SAFE_INTEGER;
  }
  const seen = new Set<string>();
  for (const row of (data ?? []) as unknown as { contacts: Parameters<typeof qualifiesForConnect>[0] & { id: string } }[]) {
    const c = row.contacts;
    if (!c || seen.has(c.id)) continue;
    if (qualifiesForConnect(c).ok) seen.add(c.id);
  }
  return seen.size;
}
/** Statuses past the point where writing copy would be useful. */
const CLOSED_FOR_GEN = ["replied", "booked", "bounced", "unsubscribed", "disqualified", "completed"];

const AUTOSOURCE_MODES = (process.env.EMAIL_AUTOSOURCE_MODES ?? "registry,brands")
  .split(",").map((m) => m.trim()).filter(Boolean);

/**
 * How many COMPANIES one tick may hand off. This is the only step in the run that spends money —
 * one company-page resolve plus one employees call at $12/1k — so it is capped, and the cap is
 * per tick rather than per day because the cron ticks more than once.
 */
const HANDOFF_PER_RUN = Number(process.env.OUTREACH_HANDOFF_PER_RUN ?? 5);
/**
 * OUTREACH_HANDOFF_APIFY=0 keeps the handoff step running but spends nothing: a company whose
 * colleagues were already fetched at source time still hands off (that data is paid for and
 * sitting in `raw`), while one that would need a fresh company-page resolve + employees call is
 * skipped instead of billed.
 *
 * Set 2026-08-31, while the sourcing model is being rethought: the old ICP is worked through, and
 * Adam does not want Apify spend on acquiring more of it before he knows what replaces it. Flip
 * back to 1 when the new ICP is decided.
 */
const HANDOFF_APIFY = process.env.OUTREACH_HANDOFF_APIFY !== "0";
/** One row per company handed off. The idempotency record: a company is never handed off twice. */
const HANDOFF_EVENT = "company_handoff";

export interface HandoffCandidate {
  contactId: string;
  fullName: string | null;
  company: string;
  companyDomain: string;
  /** Taken from the row when we already have it — resolving by name is the Mondo trap. */
  companyLinkedInUrl: string | null;
  /** Decision-makers already fetched and stored for this company, if any. Free to reuse. */
  cachedPeople: number;
}

export interface HandoffResult {
  /** Contacts whose LinkedIn lane has run to completion with no reply, before the cap. */
  eligible: number;
  /** Companies actually worked this tick. */
  attempted: number;
  companiesResolved: number;
  peopleFound: number;
  /** Contacts created, counted from what the database returned — never from a loop counter. */
  created: number;
  /** Companies reusing decision-makers already on the row: the free path. */
  fromCache: number;
  candidates: HandoffCandidate[];
  skipped: string[];
  errors: string[];
}

function emptyHandoff(): HandoffResult {
  return {
    eligible: 0, attempted: 0, companiesResolved: 0, peopleFound: 0, created: 0, fromCache: 0,
    candidates: [], skipped: [], errors: [],
  };
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});

/**
 * The company LinkedIn page we ALREADY hold for this contact.
 *
 * ⚠ ALWAYS BY URL. `resolveCompany(name, domain)` keyword-searches the whole LinkedIn directory
 * and takes the first hit; on 2026-08-16 that put a Swedish founder on a US company of the same
 * name and every downstream field — website, logo, headcount — inherited the mistake. The sourced
 * profile carries `currentPosition[0].companyLinkedinUrl`, which names one exact page, so the
 * guess is avoidable whenever the row has been enriched. Name resolution is the last resort, and
 * it is still domain-verified inside resolveCompany().
 */
function storedCompanyUrl(raw: unknown): string | null {
  const r = rec(raw);
  const direct = r.company_linkedin_url;
  if (typeof direct === "string" && direct) return direct;

  const dm = rec(r.decision_maker).companyUrl;
  if (typeof dm === "string" && dm) return dm;

  for (const holder of [r.profile, r.person, r]) {
    const positions = rec(holder).currentPosition;
    const first = Array.isArray(positions) ? rec(positions[0]) : {};
    const url = first.companyLinkedinUrl;
    if (typeof url === "string" && url) return url;
  }
  return null;
}

/** Decision-makers this company already paid for, stashed on the row by attachDecisionMakers(). */
function cachedDecisionMakers(raw: unknown): DecisionMaker[] {
  const list = rec(raw).decision_makers;
  if (!Array.isArray(list)) return [];
  return list.filter((d): d is DecisionMaker => !!d && typeof d === "object" && "companyUrl" in d);
}

const samePerson = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.toLowerCase().replace(/\/+$/, "") === b.toLowerCase().replace(/\/+$/, "");

/**
 * LinkedIn is exhausted here → email the REST of the company.
 *
 * The cadence is LinkedIn-first because LinkedIn is the only channel that has ever produced a
 * booked call. When its last follow-up completes with no reply, the person is done — but the
 * COMPANY is not: findDecisionMakers() returned three or four people and only the best-ranked one
 * was ever worked. This step takes the others, who we already paid $12/1k to find, and starts
 * their email cadence.
 *
 * Three conditions, and each of them is a way to get this badly wrong:
 *
 *   1. THE LINKEDIN LANE MUST BE OVER. Not "the last follow-up is done" — no LinkedIn touch may
 *      still be pending or claimed. Handing off mid-lane emails a company while Adam is still
 *      messaging them, which reads as two campaigns run by strangers.
 *   2. THEY MUST NOT HAVE REPLIED. Enforced by the closed-status filter AND re-checked per row.
 *      A reply ends the sequence; chasing their colleagues after they answered is worse than
 *      silence.
 *   3. ONE HANDOFF PER COMPANY, EVER. Recorded in outreach_events before the contacts are
 *      created, so a crashed tick cannot re-run the paid step on the next one.
 *
 * `dryRun` does the entire selection and spends NOTHING — no Apify call, no writes. That is the
 * mode the verification script runs in.
 */
export async function runCompanyHandoff(
  opts: { limit?: number; dryRun?: boolean; contactIds?: string[] } = {}
): Promise<HandoffResult> {
  const out = emptyHandoff();
  const cap = Math.max(0, opts.limit ?? HANDOFF_PER_RUN);
  if (cap === 0) { out.skipped.push("handoff: cap is 0"); return out; }

  const closed = CLOSED_CONTACT_STATUSES as string[];

  // The last LinkedIn step of each cold plan, read from the plan rather than written down: adding
  // a third follow-up must move the trigger with it, not leave the handoff firing a message early.
  const lastKeys = [...new Set((["standard", "high_value"] as const)
    .map((k) => linkedInSteps(k).at(-1)?.template_key)
    .filter((k): k is string => !!k))];

  // PROJECTED and BOUNDED — this runs on the cron, on a nano instance that has already been taken
  // offline once by disk IO. No select("*"), no fetchAllPages. The over-fetch factor covers rows
  // dropped by the per-contact guards below.
  let q = db.from("touches")
    .select(
      "contact_id, sequence_key, template_key, completed_at, " +
      "contacts!inner(id, full_name, first_name, last_name, company, company_domain, tier, " +
      "segment, status, hold, thread_message_id, linkedin_url, language, website, registry, raw)"
    )
    .eq("channel", "linkedin_dm").eq("status", "done")
    .in("template_key", lastKeys)
    .is("contacts.hold", null)
    .is("contacts.thread_message_id", null)
    .not("contacts.status", "in", `(${closed.join(",")})`)
    .not("contacts.company", "is", null)
    .not("contacts.company_domain", "is", null)
    .order("completed_at", { ascending: true })
    .limit(cap * 8);
  // Narrowing to named contacts is what lets the verification script exercise this against the
  // live database without its fixtures being crowded out of the bounded selection by real rows —
  // and it is the same switch to use for a hand-targeted re-run of one company.
  if (opts.contactIds?.length) q = q.in("contact_id", opts.contactIds);

  const { data, error } = await q;
  if (error) { out.errors.push(`handoff select: ${error.message}`); return out; }

  type Row = {
    contact_id: string; sequence_key: string; template_key: string | null;
    contacts: Contact;
  };
  const rows = ((data ?? []) as unknown as Row[]).filter((r) => {
    // The template_key that ends the lane differs per cadence (standard ends on li_fu_2, the
    // high-value plan on li_fu_1), and li_fu_1 is a MIDDLE step of the standard plan. Matching on
    // the key alone would hand off standard contacts one message early.
    const key = sequenceKeyFor((r.contacts.tier ?? "standard") as Contact["tier"]);
    return linkedInSteps(key).at(-1)?.template_key === r.template_key
      && r.sequence_key === key;
  });
  if (!rows.length) return out;

  // GUARD 1 — nobody whose LinkedIn lane is still live. One batched query, not one per contact.
  const ids = [...new Set(rows.map((r) => r.contact_id))];
  const live = new Set<string>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data: openLi, error: liErr } = await db.from("touches")
      .select("contact_id")
      .in("contact_id", ids.slice(i, i + 100))
      .in("channel", ["linkedin_dm", "linkedin_connect"])
      .in("status", ["pending", "claimed"]);
    if (liErr) { out.errors.push(`handoff live-lane check: ${liErr.message}`); return out; }
    for (const r of (openLi ?? []) as { contact_id: string }[]) live.add(r.contact_id);
  }

  // One candidate per COMPANY — the handoff writes to a company, not to a person, and two
  // exhausted contacts at the same firm must not buy the same employees list twice.
  const byDomain = new Map<string, Row>();
  for (const r of rows) {
    const c = r.contacts;
    if (live.has(r.contact_id)) continue;                 // condition 1
    if (closed.includes(c.status as string)) continue;    // condition 2, re-checked per row
    const dom = String(c.company_domain ?? "").toLowerCase();
    if (!dom || byDomain.has(dom)) continue;
    byDomain.set(dom, r);
  }
  out.eligible = byDomain.size;

  let worked = 0;
  for (const [dom, r] of byDomain) {
    if (worked >= cap) break;
    const c = r.contacts;

    // GUARD 3 — already handed off? Checked per company rather than as one big scan of the event
    // log, which would grow unbounded on the cron.
    const { data: prior, error: pErr } = await db.from("outreach_events")
      .select("id").eq("event", HANDOFF_EVENT).eq("meta->>company_domain", dom).limit(1);
    if (pErr) { out.errors.push(`handoff dedupe: ${pErr.message}`); break; }
    if (prior?.length) { out.skipped.push(`${c.company}: already handed off`); continue; }

    const cached = cachedDecisionMakers(c.raw);
    const candidate: HandoffCandidate = {
      contactId: c.id,
      fullName: c.full_name,
      company: c.company!,
      companyDomain: dom,
      companyLinkedInUrl: storedCompanyUrl(c.raw),
      cachedPeople: cached.length,
    };
    out.candidates.push(candidate);
    worked += 1;
    if (opts.dryRun) continue;                            // nothing below this line is free

    out.attempted += 1;
    try {
      let ranked: DecisionMaker[] = [];

      if (cached.length > 1) {
        // The free path. attachDecisionMakers() now keeps everyone it fetched, so most companies
        // sourced after 2026-08-24 never touch Apify here at all.
        ranked = groupDecisionMakers(cached).values().next().value ?? [];
        out.fromCache += 1;
        out.companiesResolved += 1;
      } else if (!HANDOFF_APIFY) {
        out.skipped.push(`${c.company}: no cached colleagues and Apify handoff is off`);
        continue;
      } else {
        const url = candidate.companyLinkedInUrl
          ?? (await resolveCompany(c.company!, c.company_domain))?.linkedinUrl
          ?? null;
        if (!url) { out.skipped.push(`${c.company}: no domain-verified company page`); continue; }
        out.companiesResolved += 1;
        const people = await findDecisionMakers({ companyUrls: [url], perCompany: 4 });
        ranked = groupDecisionMakers(people, new Set([companyKey(url)])).get(companyKey(url)) ?? [];
      }

      // Everyone EXCEPT the person LinkedIn was already spent on.
      const others = ranked.filter((d) =>
        !samePerson(d.profileUrl, c.linkedin_url)
        && !(samePerson(d.firstName, c.first_name) && samePerson(d.lastName, c.last_name)));
      out.peopleFound += others.length;

      const createdIds: string[] = [];
      for (const d of others) {
        // The sending domains are still warming: a bounce costs more than a missed lead, so a
        // risky or catch-all address is not worth a contact row.
        if (!isSendableEmail(d) || !d.email) continue;
        const { contact, created } = await upsertContact({
          full_name: d.name,
          first_name: d.firstName,
          last_name: d.lastName,
          title: d.title,
          email: d.email.toLowerCase(),
          linkedin_url: d.profileUrl,
          company: c.company,
          company_domain: c.company_domain,
          website: c.website,
          language: c.language,
          // Inherited, not re-derived: the company was qualified once and the qualification
          // belongs to the COMPANY, not to whichever employee we happened to message first.
          tier: c.tier,
          segment: c.segment,
          registry: c.registry,
          raw: {
            decision_maker: { ...d },
            qualification: rec(c.raw).qualification ?? null,
            handoff_from: { contact_id: c.id, name: c.full_name },
          },
          source: "company_handoff",
          status: "new",
        });
        // `created` comes from the insert's own returned row — the database's answer, not a
        // counter this loop incremented.
        if (!created) continue;
        createdIds.push(contact.id);
        out.created += 1;
        // upsertContact() materialises the plan UNANCHORED. Dating only the email steps is what
        // makes these people email-only: their LinkedIn touches stay undated, so they surface
        // nowhere and send nothing until somebody actually accepts a connect.
        await dateEmailStepsFrom(contact.id, contact.tier, new Date().toISOString());
      }

      await db.from("outreach_events").insert({
        event: HANDOFF_EVENT,
        meta: {
          company_domain: dom, company: c.company, from_contact_id: c.id,
          found: others.length, created: createdIds.length, contact_ids: createdIds,
          source: cached.length > 1 ? "cached" : "apify",
        },
      });
    } catch (e) {
      out.errors.push(`${c.company}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}

export interface OutreachDayResult {
  at: string;
  replies: { found: number; human: number; bounces: number; mailboxErrors: string[] };
  bookings: { booked: number; alreadyBooked: number };
  source: OutreachSourceResult | null;
  score: { attempted: number; scored: number; errors: string[] };
  generate: { attempted: number; written: number; errors: string[] };
  send: SendBatchResult;
  /** LinkedIn exhausted → the rest of the company gets emailed. The only paid step in the run. */
  handoff: HandoffResult;
  /** What is now waiting for Adam by channel — the whole point of the unified queue. */
  queue: Record<string, number>;
  skipped: string[];
  error?: string;
}

export interface OutreachDayOpts {
  /** false = do everything except actually send. */
  send?: boolean;
  /** Skip the Apify top-up regardless of runway. */
  source?: boolean;
  onProgress?: (step: OutreachDayStep, label: string) => void;
}

export async function runOutreachDay(opts: OutreachDayOpts = {}): Promise<OutreachDayResult> {
  const progress = opts.onProgress ?? (() => {});
  const skipped: string[] = [];

  const result: OutreachDayResult = {
    at: new Date().toISOString(),
    replies: { found: 0, human: 0, bounces: 0, mailboxErrors: [] },
    bookings: { booked: 0, alreadyBooked: 0 },
    source: null,
    score: { attempted: 0, scored: 0, errors: [] },
    generate: { attempted: 0, written: 0, errors: [] },
    send: { attempted: 0, sent: 0, failed: 0, bounced: 0, skipped: 0, outcomes: [], capacityExhausted: false },
    handoff: emptyHandoff(),
    queue: {},
    skipped,
  };

  // Keep the DB's mirror of the plans current. Cheap, idempotent, and it means the sequences
  // table can never quietly describe a cadence the code no longer runs.
  try { await syncSequenceCatalog(); } catch (e) {
    skipped.push(`sequence catalog: ${e instanceof Error ? e.message : String(e)}`);
  }

  // ── 1. replies ─────────────────────────────────────────────────────────────
  // First, always. A reply ends the sequence.
  progress("replies", "Checking for replies…");
  try {
    const syncs = await syncAllMailboxesForContacts();
    for (const s of syncs) {
      result.replies.found += s.replies ?? 0;
      // `people` carries every match INCLUDING auto-responders; `human` must not. That number is
      // what tells Adam the campaign works, and an August full of out-of-office notices would
      // otherwise read as a wildly successful week.
      result.replies.human += (s.people ?? []).filter((p) => p.intent !== "auto_reply").length;
      result.replies.bounces += s.bounces ?? 0;
      if (s.error) result.replies.mailboxErrors.push(s.error);
    }
  } catch (e) {
    skipped.push(`replies: ${e instanceof Error ? e.message : String(e)}`);
  }

  // ── 2. bookings ────────────────────────────────────────────────────────────
  progress("bookings", "Syncing bookings…");
  try {
    const b = await syncAllBookings();
    result.bookings.booked = b.booked ?? 0;
    // Promotion into `accounts` is handled by the booking sync itself; the runner only reports
    // how many bookings it saw. `alreadyBooked` is the no-op count.
    result.bookings.alreadyBooked = b.alreadyBooked ?? 0;
  } catch (e) {
    skipped.push(`bookings: ${e instanceof Error ? e.message : String(e)}`);
  }

  // ── SEND, BEFORE ANYTHING EXPENSIVE ────────────────────────────────────────
  //
  // ⚠ THIS BLOCK'S POSITION IS THE WHOLE POINT. It used to sit after `source` and `score`, and
  // that ordering cost three consecutive days of email (2026-09-04 → 06: 0, 2 and 2 sent against
  // a normal 47-73, with 203 touches due the whole time).
  //
  // Scoring and generation are `claude -p` spawns. On this machine they saturate the event loop —
  // a run observed at load average 18.8 sat on "Scoring new contacts…" for nine minutes without
  // even emitting a heartbeat. Everything downstream of them therefore never ran, and sending was
  // downstream of them.
  //
  // Replies and bookings still come FIRST and that is not negotiable: a reply kills the sequence,
  // and anyone who answered has to be pulled out before the sender picks today's batch. But score
  // and generate prepare TOMORROW's copy. Nothing about today's already-written, already-due mail
  // depends on them, so they no longer stand in front of it. A stall now costs tomorrow's copy
  // instead of today's send.
  //
  // Generation takes ~30-60s per contact, so a tick that writes 20 before it sends anything holds
  // finished emails for fifteen minutes. Observed exactly that: sixteen first-touches sat with copy
  // written and ready while the run reported "Writing 13/20…". Ready mail goes now; the second send
  // pass after `generate` ships whatever the writer produced.
  // so nothing waits on the writer that did not have to.
  progress("send", "Sending what's ready…");
  try {
    const { data: settings0 } = await db.from("settings").select("kill_switch").eq("id", 1).maybeSingle();
    if (settings0?.kill_switch) {
      skipped.push("send: kill_switch is ON");
    } else {
      const early = await sendDueTouches({
        dryRun: opts.send === false,
        // Keeps the run's stall detector fed through the 45s pace gaps — see lib/outreach-jobs.ts.
        onSent: ({ done, total, sent }) => progress("send", `Sending… ${done}/${total} (${sent} out)`),
      });
      result.send = early;
    }
  } catch (e) {
    skipped.push(`send(early): ${e instanceof Error ? e.message : String(e)}`);
  }


  // ── 3. source top-up ───────────────────────────────────────────────────────
  // The autopilot used to score, write and send but never REFILL, so a hands-off week drained
  // the pool and then sent zero without ever looking broken.
  const capacity = await totalRemainingToday();
  if (opts.source === false || !AUTOSOURCE_MODES.length || AUTOSOURCE_MODES[0] === "off") {
    skipped.push("source: disabled");
  } else {
    // A COUNT. This used to page every matching contact just to read .length — on 1,400+ rows
    // with jsonb blobs, on a schedule, which is how the database started answering 522.
    const { count: runwayCount } = await db.from("contacts")
      .select("*", { count: "exact", head: true })
      .is("hold", null).in("status", ["new", "enriching", "scored", "ready"]);
    const runway = runwayCount ?? 0;

    // ⚠ THE CONNECT LANE HAS ITS OWN RUNWAY, AND THIS CHECK USED TO BE BLIND TO IT.
    //
    // `runway` above counts contacts the EMAIL lane can work: anything unheld in an early status.
    // Nothing in it asks whether a single one of them could ever receive a connection request, and
    // the connect gate refuses most of the pool by construction — a dead source, a brand, a
    // non-Swede, a company outside the band. Measured 2026-09-08: 186 contacts of "runway", which
    // read as healthy and skipped the top-up, while the connect queue held ONE workable person
    // against an allowance of 25. The lane that has produced 7 of the 9 bookings was starving
    // behind a counter that was never measuring it.
    //
    // So the two lanes are asked separately, and either one being short is a reason to source.
    // They also want DIFFERENT ENGINES: `linkedin` is the only mode that produces people this gate
    // can pass, and it is the source with the record (222 sent → 22 positive → 2 booked), so a
    // connect shortage always sources `linkedin` regardless of whose turn it was in the rotation.
    const connectRunway = await connectQualifiedCount();
    const connectNeed = dailyConnectAllowance() * RUNWAY_DAYS;
    const emailShort = runway < capacity * RUNWAY_DAYS;
    const connectShort = connectRunway < connectNeed;

    if (!emailShort && !connectShort) {
      skipped.push(`source: ${runway} in the email pool, ${connectRunway} connect-ready — no top-up needed`);
    } else {
      progress("source", connectShort ? "Topping up the connect queue…" : "Topping up the pool…");
      try {
        // Alternate modes so each engine marches through its own cursor rather than one
        // starving the other — unless the CONNECT queue is the thing that is short, in which case
        // only one engine can fix it.
        const mode = connectShort
          ? "linkedin"
          : AUTOSOURCE_MODES[new Date().getDate() % AUTOSOURCE_MODES.length];
        result.source = await runOutreachSource({ mode } as Parameters<typeof runOutreachSource>[0]);
      } catch (e) {
        skipped.push(`source: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  // ── 4. score ───────────────────────────────────────────────────────────────
  progress("score", "Scoring new contacts…");
  try {
    const toScore = await listContacts({ status: ["new", "enriching"], limit: GEN_CAP * 3 });
    result.score.attempted = toScore.length;
    for (const r of await scoreContactBatch(toScore, (d, t) => progress("score", `Scoring ${d}/${t}…`))) {
      if (r.score) result.score.scored += 1;
      else if (r.error) result.score.errors.push(r.error);
    }
  } catch (e) {
    skipped.push(`score: ${e instanceof Error ? e.message : String(e)}`);
  }

  // ── 4a. affordability for the connect queue ────────────────────────────────
  //
  // Freshly sourced people arrive with no filed accounts, so the connect gate can only rank them as
  // "unknown" — below every company it has checked. Left to a hand-run script that ranking decays
  // the moment new leads land, which is exactly when the queue is being worked. A small capped
  // batch each run keeps the top of the list evidence-backed without a bill anyone would notice.
  //
  // ⚠ ONLY people the FREE rules already passed. Affordability is the last and only paid rule in
  // qualifiesForConnect(); looking up someone a string test has already refused is money spent on
  // a person who can never receive a request. Same reasoning as scripts/backfill-affordability.mts.
  progress("score", "Checking filed accounts…");
  try {
    const { ensureAffordability, storedAffordability } = await import("./affordability");
    const { data } = await db.from("touches")
      .select("contact_id, contacts!inner(*)")
      .eq("channel", "linkedin_dm").eq("status", "pending")
      .in("template_key", ["li_dm_first", "li_dm_high_value"])
      .in("contacts.linkedin_status", ["none", "resolved", "searching", "failed"])
      .is("contacts.hold", null).eq("contacts.disqualified", false)
      .eq("contacts.language", "sv")
      .limit(400);
    const seen = new Set<string>();
    const todo = [];
    for (const row of (data ?? []) as unknown as { contacts: Record<string, unknown> & { id: string } }[]) {
      const c = row.contacts;
      if (!c || seen.has(c.id)) continue;
      seen.add(c.id);
      if (storedAffordability(c as never)) continue;
      const free = { ...(c as Record<string, unknown>), affordability: null };
      if (!qualifiesForConnect(free as never).ok) continue;
      todo.push(c);
      if (todo.length >= AFFORDABILITY_PER_RUN) break;
    }
    for (const c of todo) {
      try { await ensureAffordability(c as never); }
      catch (e) { skipped.push(`affordability: ${e instanceof Error ? e.message : String(e)}`); }
    }
  } catch (e) {
    skipped.push(`affordability: ${e instanceof Error ? e.message : String(e)}`);
  }

  // ── 4b. SEND WHAT IS ALREADY READY, BEFORE WRITING ANYTHING ────────────────
  //
  // ── 5. generate ────────────────────────────────────────────────────────────
  // Writes only the value_snippet. The message bodies are rendered deterministically at send
  // time from lib/copy — a body frozen onto the row is a body that eventually sends stale.
  progress("generate", "Writing…");
  try {
    // `.is("generated", null)` in the query rather than a filter after the fact — otherwise the
    // whole scored population is pulled across the wire to keep ten of them.
    // PRIORITY: anyone whose email touch is already due but has no copy. Those are the people
    // the sender is about to reach and cannot write to — leaving them at the back of a
    // created_at queue is how seven A-tier contacts ended up due with nothing to send them.
    const nowIso = new Date().toISOString();
    const { data: dueNoCopy, error: urgentErr } = await db.from("touches")
      .select("contact_id, contacts!inner(*)")
      .eq("channel", "email").eq("status", "pending").eq("auto", true)
      .not("due_at", "is", null).lte("due_at", nowIso)
      // `generated IS NULL` alone is not the whole set. Nine contacts carry a generated OBJECT
      // with no usable `steps` — a generation that half-succeeded. The send lane now refuses to
      // template-fallback those, so matching only on NULL would defer them a day, every day,
      // forever. Catch both shapes.
      // ⚠ SCOPED TO THE EMBEDDED TABLE. `generated` is a column on contacts, not on touches, so
      // an unscoped .or() asks PostgREST for `touches.generated` and the whole query errors with
      // "column touches.generated does not exist". The error was destructured away, `urgent` came
      // back empty every single tick, and generation quietly spent its whole budget on the
      // backlog while the people whose email was actually DUE kept deferring for want of copy.
      // That is why a run reads "generated 20, sent 3, skipped 6".
      .or("generated.is.null,generated->steps.is.null", { referencedTable: "contacts" })
      .is("contacts.hold", null)
      .limit(GEN_CAP);

    if (urgentErr) skipped.push(`generate/urgent: ${urgentErr.message}`);
    const urgent = (dueNoCopy ?? [])
      .map((r) => (r as unknown as { contacts: Record<string, unknown> }).contacts)
      .filter(Boolean);

    const remaining = Math.max(0, GEN_CAP - urgent.length);
    // The backlog is anyone who cannot be mailed yet: never generated, OR generated into a shape
    // the sender cannot use (an object with no `steps`, from a half-finished run).
    //
    // Restricting this to `status='scored' AND generated IS NULL` left eight contacts stranded:
    // they already had a generated object, so the backlog skipped them, and their touches had
    // been deferred out of "due", so the urgent branch above skipped them too. They would have
    // healed only when their deferred date came round again — a day of silence for no reason.
    const { data: pending } = remaining > 0
      ? await db.from("contacts").select("*")
          .not("email", "is", null).is("hold", null)
          .not("status", "in", `(${CLOSED_FOR_GEN.join(",")})`)
          .or("generated.is.null,generated->steps.is.null")
          .order("created_at", { ascending: true }).limit(remaining)
      : { data: [] };

    // Dedupe: an urgent contact can also be sitting in the scored backlog.
    const seen = new Set(urgent.map((c) => String((c as { id: string }).id)));
    const toWrite = [
      ...urgent,
      ...(pending ?? []).filter((c) => !seen.has((c as { id: string }).id)),
    ] as Parameters<typeof generateBatch>[0];
    result.generate.attempted = toWrite.length;
    for (const r of await generateBatch(toWrite, (d, t) => progress("generate", `Writing ${d}/${t}…`))) {
      if (r.generated) result.generate.written += 1;
      else if (r.error) result.generate.errors.push(r.error);
    }
  } catch (e) {
    skipped.push(`generate: ${e instanceof Error ? e.message : String(e)}`);
  }

  // ── 6. send ────────────────────────────────────────────────────────────────
  progress("send", "Sending…");
  try {
    const { data: settings } = await db.from("settings").select("kill_switch").eq("id", 1).maybeSingle();
    if (settings?.kill_switch) {
      skipped.push("send: kill_switch is ON");
    } else {
      // MERGE, never replace: the early pass above already sent some, and overwriting its
      // result would report a day's work as whatever the second pass happened to find.
      const late = await sendDueTouches({
        dryRun: opts.send === false,
        onSent: ({ done, total, sent }) => progress("send", `Sending… ${done}/${total} (${sent} out)`),
      });
      result.send = {
        attempted: result.send.attempted + late.attempted,
        sent: result.send.sent + late.sent,
        failed: result.send.failed + late.failed,
        bounced: result.send.bounced + late.bounced,
        skipped: result.send.skipped + late.skipped,
        outcomes: [...result.send.outcomes, ...late.outcomes],
        capacityExhausted: late.capacityExhausted,
      };
    }
  } catch (e) {
    skipped.push(`send: ${e instanceof Error ? e.message : String(e)}`);
    result.error = e instanceof Error ? e.message : String(e);
  }

  // ── 6b. company → email handoff ────────────────────────────────────────────
  //
  // AFTER the send, deliberately. The send step is what completes the last LinkedIn follow-up's
  // successors and what a reply would have stopped; running the handoff first would judge the
  // LinkedIn lane against a state the tick was about to change.
  progress("handoff", "Handing exhausted companies to email…");
  try {
    // A dry run spends nothing: same selection, no Apify call, no writes.
    result.handoff = await runCompanyHandoff({ dryRun: opts.send === false });
    for (const e of result.handoff.errors) skipped.push(`handoff: ${e}`);
  } catch (e) {
    skipped.push(`handoff: ${e instanceof Error ? e.message : String(e)}`);
  }

  // ── 7. queue ───────────────────────────────────────────────────────────────
  // What is now waiting for a human, by channel. This is the number the old email-only runner
  // could never report, because LinkedIn and Instagram work lived in a different system.
  progress("queue", "Counting the manual queue…");
  try {
    const manual = await dueTouches({ auto: false, limit: 500 });
    for (const t of manual) {
      if (t.blocked_reason) continue;
      const g = queueGroup(t.channel);
      result.queue[g] = (result.queue[g] ?? 0) + 1;
    }
  } catch (e) {
    skipped.push(`queue: ${e instanceof Error ? e.message : String(e)}`);
  }

  progress("done", "Done");
  return result;
}
