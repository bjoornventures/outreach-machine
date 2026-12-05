// The weekly auto-research loop.
//
// WHY THIS EXISTS
//
// On 2026-09-03 the outreach numbers were read by joining send volume to replies and bookings, and
// the read was WRONG: all six booked calls carried a `legacy_lead_id` and had never been emailed by
// this pipeline at all. The cold-email lane's real figures were 428 contacts emailed → 13 replies →
// 1 "interested" → 0 calls, while the manual LinkedIn lane was producing everything. Two days of
// work went into making the email autopilot observable on the strength of the wrong reading.
//
// So this file's first job is not "reporting". It is ATTRIBUTION — every number below is computed
// against the set of contacts the pipeline actually emailed, and anything outside that set is
// reported separately rather than silently folded in. A metric that cannot say which channel earned
// it is what caused the mistake this exists to prevent.
//
// Second job: kill the analyses that are only ever run when someone is already suspicious. The
// breakdowns are cheap SQL. Running them weekly, unprompted, is the difference between finding out
// that score tier A performs identically to tier C and never asking.
//
// No new services. This is one Supabase read and some arithmetic — the "auto research loop" idea
// from the cold-outbound video without the $130/month of vendors attached to it.

import { supabaseAdmin as db } from "./supabase";

const DAY = 86400000;

/** Positive = they want to keep talking. "not_now" is a yes with a date on it; "unclear" is not. */
const POSITIVE_INTENTS = ["interested", "not_now"];

/** Below this a bucket is noise, and a 1-in-3 "rate" reads as a finding when it is a coin flip. */
const MIN_BUCKET = 15;

interface ContactRow {
  id: string;
  full_name: string | null;
  company: string | null;
  title: string | null;
  segment: string | null;
  language: string | null;
  score_tier: string | null;
  reply_intent: string | null;
  replied_at: string | null;
  booked_at: string | null;
  source: string | null;
  legacy_lead_id: string | null;
  generated: Record<string, unknown> | null;
}

export interface Bucket {
  key: string;
  sent: number;
  replied: number;
  positive: number;
  booked: number;
}

export interface ResearchReport {
  generatedAt: string;
  windowDays: number;
  /** Contacts this pipeline has actually emailed at least once, ever. */
  emailedEver: number;
  /** The funnel for those contacts — the only figures that belong to cold email. */
  pipeline: { sent: number; replied: number; positive: number; booked: number };
  /** Replies and bookings from people the pipeline never emailed. The attribution guard. */
  offPipeline: { replied: number; positive: number; booked: number; bookedNames: string[] };
  breakdowns: { title: string; rows: Bucket[] }[];
  /** Sends inside the window, by day, so a stalled sender is visible without reading the cron log. */
  sendsByDay: { day: string; sent: number }[];
  notes: string[];
}

/** Read a whole table in pages. The 1000-row default cap has silently truncated this analysis before. */
async function pageAll<T>(
  table: string, columns: string, tune?: (q: never) => unknown,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    let q = db.from(table).select(columns).range(from, from + 999) as never;
    if (tune) q = tune(q) as never;
    const { data, error } = (await q) as unknown as { data: T[] | null; error: { message: string } | null };
    if (error) throw new Error(`${table}: ${error.message}`);
    if (!data?.length) break;
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}

function bucketBy(rows: ContactRow[], key: (c: ContactRow) => string | null | undefined): Bucket[] {
  const m = new Map<string, Bucket>();
  for (const c of rows) {
    const k = String(key(c) ?? "(none)");
    const b = m.get(k) ?? { key: k, sent: 0, replied: 0, positive: 0, booked: 0 };
    b.sent += 1;
    if (c.replied_at) b.replied += 1;
    if (POSITIVE_INTENTS.includes(c.reply_intent ?? "")) b.positive += 1;
    if (c.booked_at) b.booked += 1;
    m.set(k, b);
  }
  return [...m.values()]
    .filter((b) => b.sent >= MIN_BUCKET)
    .sort((a, b) => b.positive / b.sent - a.positive / a.sent || b.sent - a.sent);
}

/** Coarse role from a free-text title. Swedish first — most of the list is Swedish. */
function role(title: string | null): string {
  const t = (title ?? "").toLowerCase();
  if (!t) return "(no title)";
  if (/\bvd\b|ceo|founder|grundare|owner|ägare/.test(t)) return "founder/CEO";
  if (/marknad|marketing|cmo|brand/.test(t)) return "marketing";
  if (/sälj|sales|cro\b|account/.test(t)) return "sales";
  if (/partner|invest|\bvc\b/.test(t)) return "investor/partner";
  return "other";
}

export async function buildResearchReport(windowDays = 7): Promise<ResearchReport> {
  const since = new Date(Date.now() - windowDays * DAY).toISOString();

  const contacts = await pageAll<ContactRow>(
    "contacts",
    "id,full_name,company,title,segment,language,score_tier,reply_intent,replied_at,booked_at,source,legacy_lead_id,generated",
  );

  // ⚠ `outcome = 'sent'` IS LOad-BEARING, not a tidy-up.
  //
  // Filtering on channel alone counted every SKIPPED and FAILED touch as an attempt: the first run
  // of this file reported 3,080 contacts emailed against a true 428, because a person suppressed,
  // bounced or capped still carries a completed touch row. Every rate below would have been wrong
  // by a factor of seven — the same class of mistake this whole file was written to stop.
  const sends = (await pageAll<{
    contact_id: string; completed_at: string; template_key: string | null; outcome: string | null;
  }>(
    "touches",
    "contact_id,completed_at,template_key,outcome",
    (q) => (q as never as { eq: (a: string, b: string) => unknown }).eq("channel", "email"),
  )).filter((r) => r.completed_at && r.outcome === "sent");

  // Only real sends count as contact. A queued or skipped touch is not an attempt anyone saw.
  const sentSet = new Set<string>();
  const firstSend = new Map<string, string>();
  for (const s of sends) {
    sentSet.add(s.contact_id);
    const prev = firstSend.get(s.contact_id);
    if (!prev || s.completed_at < prev) firstSend.set(s.contact_id, s.completed_at);
  }

  const emailed = contacts.filter((c) => sentSet.has(c.id));
  const notEmailed = contacts.filter((c) => !sentSet.has(c.id));

  const pipeline = {
    sent: emailed.length,
    replied: emailed.filter((c) => c.replied_at).length,
    positive: emailed.filter((c) => POSITIVE_INTENTS.includes(c.reply_intent ?? "")).length,
    booked: emailed.filter((c) => c.booked_at).length,
  };

  const offBooked = notEmailed.filter((c) => c.booked_at && c.booked_at >= new Date(Date.now() - 45 * DAY).toISOString());
  const offPipeline = {
    replied: notEmailed.filter((c) => c.replied_at && c.replied_at >= since).length,
    positive: notEmailed.filter((c) => POSITIVE_INTENTS.includes(c.reply_intent ?? "")).length,
    booked: offBooked.length,
    bookedNames: offBooked
      .sort((a, b) => (a.booked_at ?? "").localeCompare(b.booked_at ?? ""))
      .map((c) => `${c.booked_at?.slice(0, 10)} ${c.full_name ?? "?"}${c.company ? ` (${c.company})` : ""}`),
  };

  const breakdowns = [
    { title: "Angle", rows: bucketBy(emailed, (c) => (c.generated as { angle?: string } | null)?.angle) },
    { title: "Score tier", rows: bucketBy(emailed, (c) => c.score_tier) },
    { title: "Segment", rows: bucketBy(emailed, (c) => c.segment) },
    { title: "Language", rows: bucketBy(emailed, (c) => c.language) },
    { title: "Role", rows: bucketBy(emailed, (c) => role(c.title)) },
  ];

  const dayCount = new Map<string, number>();
  for (const s of sends) {
    if (s.completed_at < since) continue;
    const d = s.completed_at.slice(0, 10);
    dayCount.set(d, (dayCount.get(d) ?? 0) + 1);
  }
  const sendsByDay = [...dayCount.entries()].sort().map(([day, sent]) => ({ day, sent }));

  // The findings worth saying in words. Each one is a thing that was actually missed by eye.
  const notes: string[] = [];
  if (pipeline.booked === 0 && offPipeline.booked > 0) {
    notes.push(
      `ATTRIBUTION: all ${offPipeline.booked} booked call(s) came from OUTSIDE the cold-email pipeline. `
      + `Cold email has produced ${pipeline.booked} from ${pipeline.sent} contacts.`,
    );
  }
  const tiers = breakdowns.find((b) => b.title === "Score tier")?.rows ?? [];
  if (tiers.length >= 2) {
    const best = Math.max(...tiers.map((t) => t.positive / t.sent));
    const worst = Math.min(...tiers.map((t) => t.positive / t.sent));
    if (best - worst < 0.02) {
      notes.push(
        "SCORING HAS NO SIGNAL: the best and worst score tiers convert within 2 points of each other. "
        + "The score is not currently telling you who to email.",
      );
    }
  }
  const angles = breakdowns.find((b) => b.title === "Angle")?.rows ?? [];
  if (angles.length && angles.every((a) => a.positive === 0)) {
    notes.push(
      `NO ANGLE IS WORKING: ${angles.length} angles with ${MIN_BUCKET}+ sends each and zero positive replies between them. `
      + "This is a message problem — more volume or more sourcing will not move it.",
    );
  }
  if (pipeline.sent >= 100 && pipeline.positive / pipeline.sent < 0.01) {
    notes.push(
      `POSITIVE RATE ${(100 * pipeline.positive / pipeline.sent).toFixed(2)}% across ${pipeline.sent} contacts. `
      + "Below 1% the lane is not yet worth scaling.",
    );
  }
  if (!sendsByDay.length) notes.push(`NOTHING SENT in the last ${windowDays} days.`);

  return {
    generatedAt: new Date().toISOString(),
    windowDays,
    emailedEver: sentSet.size,
    pipeline,
    offPipeline,
    breakdowns,
    sendsByDay,
    notes,
  };
}

const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : "—");

/** Plain-text markdown for the vault. No blockquotes — they break copy-paste out of Obsidian. */
export function renderResearchMarkdown(r: ResearchReport): string {
  const L: string[] = [];
  L.push("---");
  L.push("type: outreach-research");
  L.push(`updated: ${r.generatedAt.slice(0, 10)}`);
  L.push("generated_by: outreach-dashboard weekly research loop");
  L.push("---");
  L.push("");
  L.push("# Outreach research");
  L.push("");
  L.push(`Window: last ${r.windowDays} days. Generated ${r.generatedAt.slice(0, 16).replace("T", " ")}.`);
  L.push("This file is REPLACED every run — edit nothing here, it will not survive.");
  L.push("");

  if (r.notes.length) {
    L.push("## What changed / what to look at");
    L.push("");
    for (const n of r.notes) L.push(`- ${n}`);
    L.push("");
  }

  L.push("## Cold email, attributed");
  L.push("");
  L.push(`Contacts this pipeline has ever emailed: ${r.emailedEver}`);
  L.push("");
  L.push("| | count | of contacted |");
  L.push("|---|---|---|");
  L.push(`| Emailed | ${r.pipeline.sent} | — |`);
  L.push(`| Replied | ${r.pipeline.replied} | ${pct(r.pipeline.replied, r.pipeline.sent)} |`);
  L.push(`| Positive | ${r.pipeline.positive} | ${pct(r.pipeline.positive, r.pipeline.sent)} |`);
  L.push(`| Booked | ${r.pipeline.booked} | ${pct(r.pipeline.booked, r.pipeline.sent)} |`);
  L.push("");
  L.push("## Everything the pipeline did NOT earn");
  L.push("");
  L.push(`Replies from people it never emailed (window): ${r.offPipeline.replied}`);
  L.push(`Positive, all time, off-pipeline: ${r.offPipeline.positive}`);
  L.push(`Booked in the last 45 days, off-pipeline: ${r.offPipeline.booked}`);
  if (r.offPipeline.bookedNames.length) {
    L.push("");
    for (const n of r.offPipeline.bookedNames) L.push(`- ${n}`);
  }
  L.push("");

  for (const b of r.breakdowns) {
    if (!b.rows.length) continue;
    L.push(`## ${b.title}`);
    L.push("");
    L.push("| key | sent | replied | positive | pos % | booked |");
    L.push("|---|---|---|---|---|---|");
    for (const row of b.rows) {
      L.push(`| ${row.key} | ${row.sent} | ${row.replied} | ${row.positive} | ${pct(row.positive, row.sent)} | ${row.booked} |`);
    }
    L.push("");
    L.push(`Buckets under ${MIN_BUCKET} sends are hidden — too small to read as a rate.`);
    L.push("");
  }

  L.push("## Sends per day");
  L.push("");
  if (!r.sendsByDay.length) L.push("Nothing sent in the window.");
  else for (const d of r.sendsByDay) L.push(`- ${d.day}: ${d.sent}`);
  L.push("");
  return L.join("\n");
}

/** One line for the cron log — the whole point is that a log entry can be read without opening anything. */
export function researchHeadline(r: ResearchReport): string {
  return `emailed ${r.pipeline.sent}, replied ${r.pipeline.replied}, positive ${r.pipeline.positive} `
    + `(${pct(r.pipeline.positive, r.pipeline.sent)}), booked ${r.pipeline.booked} `
    + `| off-pipeline booked ${r.offPipeline.booked}`
    + (r.notes.length ? ` | ${r.notes.length} finding(s)` : "");
}
