// The ledger: every Dream 100 person, the stage they are in, whose move it is and when the next thing is due.
//
// Adam, 14 Nov 2026: "we have missed follow-ups, if someone answered I didn't get back to them … I have been double-checking a lot in the inboxes
// because I don't trust you … a mind map of where we are starting, what the next step is, and what the possibilities are from that step."
//
// One rule holds the whole process together: a person who is still in play always has ONE next step, with an owner (the machine or Adam) and a time.
// This file works that out from the card alone, on purpose NOT through the list the sender works from (/api/send): it is the second opinion. A person
// whose machine step is long past due shows here as late, whatever the sender believes (that is how the skipped follow-ups after the Loom would have
// been seen on day one). Pure in ledgerRow / summarize so tests/ledger.test.ts can replay real cards; loadLedger reads the database.

import { db } from "@/lib/db";
import { fetchAllPages } from "@/lib/supabase";
import { talkLists, type WaitingRow } from "@/lib/talk";
import { getStep } from "@/lib/playbook";
import { ALL_CHANNELS, CH_LABEL, ROUND_GAPS, channelsOf, dayOf, roundGaps, type Ch } from "@/lib/cadence";
import { afterLoomPlan } from "@/lib/outreach-templates";
import { PAGE_FOLLOWUP_DAYS, nextFollowupAt } from "@/lib/press-flow";

export type Owner = "machine" | "you" | "done";
export type StageKey = "making" | "held" | "first" | "chasing" | "answer" | "loom" | "breakdown" | "after" | "later" | "paused" | "booked" | "deal" | "quiet" | "unreachable" | "no" | "client";

/** The map, in the order a person travels it. `lane`: the path it belongs to on the map page. */
export const STAGES: { key: StageKey; label: string; who: "machine" | "you" | "both" | "done"; lane: "before" | "talk" | "warm" | "sale" | "end"; what: string }[] = [
  { key: "making", label: "Video being made", who: "machine", lane: "before", what: "The machine finds their best moment and cuts the gift video." },
  { key: "held", label: "Video held back", who: "machine", lane: "before", what: "Parked, failed, or did not pass the check (someone else on screen, no video to cut from). Nothing goes to them until a video is made." },
  { key: "first", label: "First message going out", who: "machine", lane: "before", what: "The gift video goes out on every platform they have, in their daytime." },
  { key: "chasing", label: "Follow-ups before a yes", who: "machine", lane: "before", what: "Day 2, 5, 9 and 14 on every platform, until they answer." },
  { key: "answer", label: "They wrote", who: "both", lane: "talk", what: "The machine answers thanks, praise and simple questions in your words. Price, later, partnerships and anyone past the yes come to you." },
  { key: "loom", label: "Yes: Loom to record", who: "you", lane: "warm", what: "They asked for the breakdown. You record the Loom; the machine sends it the moment the link is in." },
  { key: "breakdown", label: "Breakdown going out", who: "machine", lane: "warm", what: "The Loom is on their page. The machine sends it where they talk to you." },
  { key: "after", label: "Follow-ups after the Loom", who: "machine", lane: "warm", what: "Day 2, 3, 6, 10, then every week, until they book a call or say no. A reply pauses it; two days after the answer it carries on." },
  { key: "later", label: "Interested, later", who: "you", lane: "warm", what: "They said not now. You check in on the date; gifts in between." },
  { key: "paused", label: "Follow-ups switched off", who: "you", lane: "warm", what: "Taken off the follow-ups by hand, until the date on the card." },
  { key: "booked", label: "Call booked", who: "you", lane: "sale", what: "The machine sends the reminders 24 h and 1 h before. You show up." },
  { key: "deal", label: "After the call", who: "you", lane: "sale", what: "Call 2, the concept and the price. Yours." },
  { key: "client", label: "Client", who: "done", lane: "sale", what: "Signed." },
  { key: "quiet", label: "No answer", who: "done", lane: "end", what: "Every follow-up went out and nobody answered. Nothing more is sent." },
  { key: "unreachable", label: "No way to reach them", who: "done", lane: "end", what: "Every platform on the card is closed or missing." },
  { key: "no", label: "Said no, or not a fit", who: "done", lane: "end", what: "Off the board." },
];

export interface LedgerRow {
  id: string; name: string; market: "sv" | "en"; stage: StageKey; owner: Owner;
  /** the next thing, in plain words */
  next: string;
  /** when it is due, null when nothing is scheduled */
  due_at: string | null;
  /** a machine step: whole hours past the moment it should have been done by (0 = on time) */
  late_h: number;
  /** why it is stuck, when it is */
  problem: string | null;
  /** since when they have been here */
  since: string | null;
}

type Done = Record<string, { at?: string; skipped?: boolean; closed?: boolean; by?: string } | undefined>;
export interface LedgerPerson {
  id: string; full_name: string | null; first_name?: string | null; market?: string | null; language?: string | null; tags?: string[] | null; relationship?: string | null;
  email?: string | null; emails?: string[] | null; instagram_handle?: string | null; facebook_url?: string | null; linkedin_url?: string | null; whatsapp?: string | null; x_handle?: string | null;
  account?: { id?: string | null; kind?: string | null; status?: string | null; next_call_at?: string | null } | null;
  vp: {
    status?: string | null; yes_at?: string | null; loom_id?: string | null; page_at?: string | null; page_sent_at?: string | null; page_fu_n?: number | null; checkin_at?: string | null;
    answered_at?: string | null; booked_at?: string | null; sent_at?: string | null; queued_at?: string | null; clip_note?: string | null; asset_url?: string | null; carousel_made?: string | null; carousel_ok?: string | null; error?: string | null;
    no_clip_why?: string | null; no_video_ok_at?: string | null; li_accepted_at?: string | null; closed_channels?: string[] | null; sent_on?: Record<string, string> | null;
    pressed?: { at?: string | null; button?: string | null } | null; reply?: { at?: string | null; channel?: string | null } | null;
    later?: { until?: string | null } | null; followups_off?: { why?: string | null; until?: string | null } | null; followups_to?: { who?: string | null } | null;
    done?: Done | null; resume_at?: string | null; steps_n?: number | null; contact_needed?: unknown;
  };
}
export interface LedgerCtx {
  now: Date;
  /** who wrote and has had no answer (lib/talk splitTalk), with whose it is to answer */
  waiting: Map<string, Pick<WaitingRow, "at" | "channel"> & { lane: "adam" | "machine"; why?: string | null }>;
  /** days between the rounds before a yes */
  gaps: number[];
  /** days after the page for each follow-up after the Loom, a market */
  afterDays: { sv: number[]; en: number[] };
  /** people whose video order is parked (work_orders blocked, "Paused 4 Nov 2026…": he stopped the making of new videos to save Claude usage) */
  parked?: Set<string>;
}

const HOUR = 3_600_000;
const MACHINE_CH: Ch[] = ["email", "instagram", "facebook", "linkedin"];
/** A sequence message is late when a whole sending day has passed since it came due (lanes run in their daytime only). */
export const LATE_SEQUENCE_H = 30;
/** The breakdown after his Loom: late after half a day. */
export const LATE_BREAKDOWN_H = 14;
/** A video still not made this long after it was queued. */
export const LATE_MAKING_H = 72;
/** The problem line of someone on the list whose video was never asked for. */
export const NOT_STARTED = "On the list, but the making of their video was never started";

const ms = (s: string | null | undefined) => (s ? Date.parse(s) : NaN);
const valid = (s: string | null | undefined): s is string => !!s && Number.isFinite(Date.parse(s));
const baliWhen = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Makassar", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(Date.parse(iso)).replace(",", "");
const dayLabel = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
const addDays = (day: string, n: number) => { const d = new Date(`${day}T12:00:00+08:00`); d.setDate(d.getDate() + n); return dayOf(d); };
const list = (chs: string[]) => chs.map((c) => CH_LABEL[c as Ch] ?? c).join(", ");
const lateBy = (dueAt: string | null, graceH: number, now: number) => (valid(dueAt) ? Math.max(0, Math.floor((now - ms(dueAt)) / HOUR - graceH)) : 0);
/** When the sending lanes open on a Bali day: Swedes from 14:00 (07:00 in Stockholm), English from 09:00. */
const laneOpens = (day: string, market: "sv" | "en") => new Date(`${day}T${market === "sv" ? "14" : "09"}:00:00+08:00`).toISOString();

export function ledgerRow(p: LedgerPerson, ctx: LedgerCtx): LedgerRow {
  const v = p.vp ?? {}, now = ctx.now.getTime(), status = String(v.status ?? "");
  const name = p.full_name?.trim() || "Someone", first = p.first_name?.trim() || name.split(/\s+/)[0];
  const market: "sv" | "en" = p.market === "en" || (p.market !== "sv" && p.language === "en") ? "en" : "sv";
  const tags = p.tags ?? [], done: Done = v.done ?? {};
  const row = (stage: StageKey, owner: Owner, next: string, due_at: string | null = null, extra: Partial<LedgerRow> = {}): LedgerRow =>
    ({ id: p.id, name, market, stage, owner, next, due_at, late_h: 0, problem: null, since: null, ...extra });

  if (p.account?.kind === "client" || p.relationship === "client") return row("client", "done", "A client");
  if (status === "no" || status === "skipped" || tags.includes("rejected")) return row("no", "done", status === "skipped" ? "Skipped" : "Said no, or not a fit");

  // a yes, or the breakdown button, and no Loom on their page yet
  const pressedYes = v.pressed?.button === "breakdown" && valid(v.pressed.at);
  const owesLoom = !v.loom_id && status !== "booked" && (status === "yes" || status === "loom_owed" || (pressedYes && status !== "page_live"));
  const yesAt = [v.yes_at, pressedYes ? v.pressed!.at : null, v.reply?.at].find(valid) ?? null;

  // they wrote and nobody has answered: nothing else moves until that is done. Their yes itself is answered by the Loom, not by words
  const w = ctx.waiting.get(p.id);
  if (w && !(owesLoom && !(ms(w.at) > ms(yesAt) + 60_000))) {
    return w.lane === "machine"
      ? row("answer", "machine", `The machine answers ${first} on ${list([w.channel.replace(/_dm$/, "")])}`, w.at, { since: w.at })
      : row("answer", "you", `Answer ${first}${w.why ? ` (${w.why})` : ""}`, w.at, { since: w.at });
  }

  if (status === "booked" || valid(v.booked_at)) {
    const call = p.account?.next_call_at ?? null;
    if (valid(call) && ms(call) > now - 2 * HOUR) return row("booked", "you", `Call ${baliWhen(call)} Bali`, call, { since: v.booked_at ?? null });
    return row("deal", "you", `After the call with ${first}: the next step is yours${p.account?.status ? ` (${p.account.status.replace(/_/g, " ")})` : ""}`, call ?? v.booked_at ?? null, { since: call ?? v.booked_at ?? null });
  }

  if (owesLoom) return row("loom", "you", `Record ${first}'s Loom`, yesAt, { since: yesAt });
  if (v.loom_id && !valid(v.page_sent_at) && ["yes", "loom_owed", "page_live"].includes(status)) {
    const at = v.page_at ?? null;
    return row("breakdown", "machine", `The breakdown goes to ${first}`, at, { since: at, late_h: lateBy(at, LATE_BREAKDOWN_H, now) });
  }

  const today = dayOf(ctx.now);
  const laterDay = v.later?.until && /^\d{4}-\d{2}-\d{2}$/.test(v.later.until) ? v.later.until : null;
  if (laterDay && ["sent", "page_live", "ready", "approved"].includes(status)) return row("later", "you", `Check in with ${first} on ${dayLabel(laterDay)}`, `${laterDay}T09:00:00+08:00`);

  if (status === "page_live" && valid(v.page_sent_at)) {
    const off = v.followups_off;
    if (off && (!off.until || off.until >= today)) return row("paused", "you", `No follow-ups${off.until ? ` until ${dayLabel(off.until)}` : ""}${off.why ? `: ${off.why}` : ""}`, off.until ? `${off.until}T09:00:00+08:00` : null, { since: v.page_sent_at });
    const n = v.page_fu_n ?? 0;
    const at = nextFollowupAt(v.page_sent_at, n, v.checkin_at, ctx.afterDays[market], v.answered_at).toISOString();
    const pageOn = Object.entries(done).filter(([k, d]) => k.startsWith("P:") && !d?.skipped).map(([k]) => k.slice(2));
    const closed = v.closed_channels ?? [];
    const reach = channelsOf({ ...p, linkedin_accepted: !!v.li_accepted_at, closed } as never);
    const where = v.followups_to ? ["email"] : (pageOn.length ? pageOn.filter((c) => !closed.includes(c)) : reach);
    const can = where.filter((c) => MACHINE_CH.includes(c as Ch));
    const label = n < ctx.afterDays[market].length ? `Follow-up ${n + 1} after the Loom` : "Weekly follow-up after the Loom";
    if (!where.length) return row("unreachable", "done", `No open platform left for ${first}`, null, { problem: "every platform the page went on is closed", since: v.page_sent_at });
    if (!can.length) return row("after", "you", `${label}: send it to ${first} on ${list(where)} (the machine can't send there)`, at, { since: v.page_sent_at });
    return row("after", "machine", `${label} on ${list(can)}${v.followups_to?.who ? `, to ${v.followups_to.who}` : ""}`, at, { since: v.page_sent_at, late_h: lateBy(at, LATE_SEQUENCE_H, now) });
  }

  if (status === "sent") {
    const all = channelsOf({ ...p, linkedin_accepted: !!v.li_accepted_at, closed: v.closed_channels ?? [] } as never);
    if (!all.length) return row("unreachable", "done", `No open platform left for ${first}`, null, { problem: "every platform on the card is closed or missing", since: v.sent_at ?? null });
    const n = v.steps_n ?? 0;
    if (!n) return row("chasing", "machine", "The follow-ups are being written", null, { problem: "no sequence on the card", since: v.sent_at ?? null });
    // each platform runs on its own clock: the next step there, and the day it comes due
    const sentOn = v.sent_on ?? {};
    const firstOut = [v.sent_at, ...Object.entries(done).filter(([k, d]) => k.startsWith("0:") && d && !d.skipped).map(([, d]) => d!.at)].filter(valid).sort()[0] ?? null;
    const pending: { step: number; ch: Ch; day: string }[] = [];
    for (const ch of all) {
      const d0 = done[`0:${ch}`] ?? (ch !== "linkedin" && sentOn[ch] ? { at: sentOn[ch] } : undefined);
      if (d0?.skipped) continue;
      let step = d0 ? 1 : 0;
      while (step < n && done[`${step}:${ch}`]) step++;
      if (step >= n) continue;
      // a first message still owed on one platform: due since the day the first one went out anywhere
      if (step === 0) { pending.push({ step, ch, day: firstOut ? dayOf(firstOut) : today }); continue; }
      const prev = step === 1 ? d0?.at : done[`${step - 1}:${ch}`]?.at;
      if (!valid(prev)) continue;
      const onClock = addDays(dayOf(prev), ctx.gaps[step - 1] ?? ctx.gaps.at(-1) ?? 1);
      pending.push({ step, ch, day: valid(v.resume_at) && dayOf(v.resume_at) > onClock ? dayOf(v.resume_at) : onClock });
    }
    const lastOut = Object.values(done).map((d) => (d && !d.skipped ? d.at : null)).filter(valid).sort().pop() ?? v.sent_at ?? null;
    // WhatsApp, X and communities are never sent by the machine, and Adam does not send follow-ups by hand: only the machine's platforms count
    const mine = pending.filter((x) => MACHINE_CH.includes(x.ch));
    const byHand = [...new Set(pending.filter((x) => !MACHINE_CH.includes(x.ch)).map((x) => x.ch))];
    if (!mine.length) return row("quiet", "done", `Every follow-up went out, no answer${byHand.length ? ` (${list(byHand)} is by hand only and is not sent)` : ""}`, null, { since: lastOut });
    const firstDay = mine.map((x) => x.day).sort()[0];
    const round = mine.filter((x) => x.day === firstDay);
    const stepN = Math.min(...round.map((x) => x.step));
    const what = stepN === 0 ? "First message" : stepN === n - 1 ? "Last follow-up" : `Follow-up ${stepN}`;
    const at = laneOpens(firstDay, market);
    return row("chasing", "machine", `${what} on ${list(round.map((x) => x.ch))}`, at, { since: v.sent_at ?? null, late_h: lateBy(at, LATE_SEQUENCE_H, now) });
  }

  if (status === "ready" || status === "approved") {
    // no video: the carousel is the gift once Adam cleared the first two (27 Nov 2026); made but not cleared stays held, and says so
    if (!v.asset_url && !v.no_video_ok_at && !v.carousel_ok) {
      if (v.carousel_made) return row("held", "you", "Carousel made, waits for your yes", null, { problem: "The first two carousels go to you once on Today. After your yes they go out by themselves." });
      return row("held", "machine", "No video could be made", null, { problem: v.no_clip_why ?? v.error ?? "no video found to cut from" });
    }
    if (status === "ready" && v.clip_note) return row("held", "machine", "The video did not pass the check", null, { problem: v.clip_note });
    return row("first", "machine", "First message goes out", laneOpens(today, market));
  }
  // a video that failed for good, or whose order he parked: held, and said so. Not "late": nothing is due until a video exists
  if (status === "failed") return row("held", "machine", "The video could not be made", null, { problem: v.error ?? "failed", since: v.queued_at ?? null });
  if (ctx.parked?.has(p.id)) return row("held", "done", "Parked: the making of new videos was stopped on 4 Nov. Made when you say so", null, { since: v.queued_at ?? null });
  // On the list, but nobody ever asked for their video (no queued_at: the Pipeline's "Not started"). 14 Nov 2026: three Swedes added in August
  // (Patrik Vik, Henrik Holmgren, Mattias) showed as "The video is being made" with no work order at all, never late, while the Swedish list was
  // empty. It is late from the first look; the hourly check starts the video (scripts/sender/health.mts, key not-started-*).
  if (!v.queued_at && !v.contact_needed) return row("making", "machine", "Not started: nobody asked for their video", null, { problem: NOT_STARTED, late_h: 1 });
  return row("making", "machine", v.contact_needed ? "Looking for a way to reach them before the video is made" : "The video is being made", v.queued_at ?? null, { since: v.queued_at ?? null, late_h: lateBy(v.queued_at ?? null, LATE_MAKING_H, now) });
}

export interface LedgerSummary {
  generated_at: string;
  total: number;
  stages: { key: StageKey; label: string; who: string; lane: string; what: string; sv: number; en: number }[];
  /** machine steps past due: the machine's own failures, by name */
  late: LedgerRow[];
  /** what is his to do */
  yours: LedgerRow[];
  /** what the machine does next, soonest first */
  machine_next: LedgerRow[];
}

export function summarize(rows: LedgerRow[], now = new Date()): LedgerSummary {
  const byDue = (a: LedgerRow, b: LedgerRow) => (ms(a.due_at) || Infinity) - (ms(b.due_at) || Infinity);
  return {
    generated_at: now.toISOString(), total: rows.length,
    stages: STAGES.map((s) => ({ ...s, sv: rows.filter((r) => r.stage === s.key && r.market === "sv").length, en: rows.filter((r) => r.stage === s.key && r.market === "en").length })),
    late: rows.filter((r) => r.owner === "machine" && r.late_h > 0).sort((a, b) => b.late_h - a.late_h),
    yours: rows.filter((r) => r.owner === "you").sort(byDue),
    machine_next: rows.filter((r) => r.owner === "machine" && r.late_h === 0 && valid(r.due_at)).sort(byDue),
  };
}

// ── the database half ────────────────────────────────────────────────────────────────────────────────────────────────────────

const STEP_PROBES = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => `s${i}:value_plan->cadence->steps->${i}->>purpose`).join(",");
const VP = (k: string) => `${k}:value_plan->>${k}`;
const VPJ = (k: string) => `${k}:value_plan->${k}`;
const LEDGER_COLS = [
  "id,full_name,first_name,market,language,tags,relationship,email,emails,instagram_handle,facebook_url,linkedin_url,whatsapp,x_handle",
  "accounts(id,kind,status,next_call_at)",
  "vp_status:value_plan->>status",
  ...["yes_at", "loom_id", "page_at", "page_sent_at", "page_fu_n", "checkin_at", "answered_at", "booked_at", "sent_at", "queued_at", "clip_note", "asset_url", "error", "no_clip_why", "no_video_ok_at", "li_accepted_at"].map(VP),
  ...["closed_channels", "sent_on", "pressed", "reply", "later", "followups_off", "followups_to", "contact_needed"].map(VPJ),
  "done:value_plan->cadence->done,resume_at:value_plan->cadence->>resume_at", "carousel_made:value_plan->carousel->>made_at,carousel_ok:value_plan->carousel->>ok_at", STEP_PROBES,
].join(",");

type Raw = Record<string, unknown> & { id: string; accounts?: unknown };
const toLedgerPerson = (r: Raw): LedgerPerson => {
  const acc = (Array.isArray(r.accounts) ? r.accounts[0] : r.accounts) as LedgerPerson["account"];
  const str = (k: string) => (typeof r[k] === "string" ? (r[k] as string) : null);
  return {
    id: r.id, full_name: str("full_name"), first_name: str("first_name"), market: str("market"), language: str("language"), tags: (r.tags as string[] | null) ?? [], relationship: str("relationship"),
    email: str("email"), emails: (r.emails as string[] | null) ?? [], instagram_handle: str("instagram_handle"), facebook_url: str("facebook_url"), linkedin_url: str("linkedin_url"), whatsapp: str("whatsapp"), x_handle: str("x_handle"),
    account: acc ?? null,
    vp: {
      status: str("vp_status"), yes_at: str("yes_at"), loom_id: str("loom_id"), page_at: str("page_at"), page_sent_at: str("page_sent_at"), page_fu_n: Number(r.page_fu_n) || 0, checkin_at: str("checkin_at"),
      answered_at: str("answered_at"), booked_at: str("booked_at"), sent_at: str("sent_at"), queued_at: str("queued_at"), clip_note: str("clip_note"), asset_url: str("asset_url"), error: str("error"),
      no_clip_why: str("no_clip_why"), no_video_ok_at: str("no_video_ok_at"), carousel_made: str("carousel_made"), carousel_ok: str("carousel_ok"), li_accepted_at: str("li_accepted_at"), closed_channels: (r.closed_channels as string[] | null) ?? [], sent_on: (r.sent_on as Record<string, string> | null) ?? {},
      pressed: r.pressed as never, reply: r.reply as never, later: r.later as never, followups_off: r.followups_off as never, followups_to: r.followups_to as never, contact_needed: r.contact_needed,
      done: (r.done as Done | null) ?? {}, resume_at: str("resume_at"), steps_n: [0, 1, 2, 3, 4, 5, 6, 7].filter((i) => typeof r[`s${i}`] === "string").length,
    },
  };
};

/** What went out today (Bali day), from the send record on the cards. */
export interface TodaySends { total: number; first: number; followups: number; after_loom: number; by_channel: Record<string, number>; last_at: string | null }
export function sendsToday(people: LedgerPerson[], now = new Date()): TodaySends {
  const start = new Date(`${dayOf(now)}T00:00:00+08:00`).getTime();
  const out: TodaySends = { total: 0, first: 0, followups: 0, after_loom: 0, by_channel: {}, last_at: null };
  for (const p of people) for (const [k, d] of Object.entries(p.vp.done ?? {})) {
    if (!d || d.skipped || !valid(d.at)) continue;
    if (!out.last_at || d.at > out.last_at) out.last_at = d.at;
    if (ms(d.at) < start) continue;
    const [step, ch] = k.split(":");
    out.total++; out.by_channel[ch] = (out.by_channel[ch] ?? 0) + 1;
    if (step === "0") out.first++; else if (step.startsWith("L") || step === "P") out.after_loom++; else out.followups++;
  }
  return out;
}

/** Everyone on the Dream 100 (test cards left out), each with their next step. */
export async function loadLedger(now = new Date()): Promise<{ rows: LedgerRow[]; summary: LedgerSummary; today: TodaySends }> {
  const { laneOf, orderFor, loadMovesInput } = await import("@/lib/moves");
  const [raw, input, followups, reply, parkedRows] = await Promise.all([
    fetchAllPages<Raw>((from, to) => db.from("contacts").select(LEDGER_COLS).eq("dream100", true).order("id").range(from, to) as never, { max: 5000 }),
    loadMovesInput(now), getStep("followups"), getStep("reply"),
    db.from("work_orders").select("contact_id").eq("status", "blocked").like("title", "Prepare value%").limit(500),
  ]);
  const parked = new Set(((parkedRows.data ?? []) as { contact_id: string | null }[]).map((r) => r.contact_id).filter((x): x is string => !!x));
  const people = new Map(input.people.map((x) => [x.id, x]));
  const waiting: LedgerCtx["waiting"] = new Map();
  for (const w of input.waiting) {
    const order = orderFor(input.orders, w);
    const answer = order?.steps?.at(-1)?.answer ?? null;
    const l = laneOf(w, people.get(w.id), answer, now);
    waiting.set(w.id, { at: w.at, channel: w.channel, lane: l.lane, why: l.why });
  }
  const ctx: LedgerCtx = {
    now, waiting, parked, gaps: roundGaps(followups.sequence as never) ?? ROUND_GAPS,
    afterDays: { sv: afterLoomPlan(reply.sequence as never, "sv").days ?? PAGE_FOLLOWUP_DAYS, en: afterLoomPlan(reply.sequence as never, "en").days ?? PAGE_FOLLOWUP_DAYS },
  };
  const all = raw.map(toLedgerPerson).filter((p) => !(p.tags ?? []).includes("test") && !/\btest\b/i.test(p.full_name ?? ""));
  const rows = all.map((p) => ledgerRow(p, ctx));
  return { rows, summary: summarize(rows, now), today: sendsToday(all, now) };
}
export { ALL_CHANNELS };
