// Call reminders (12 Nov 2026). A booked call reminded nobody but the booker: Cal.com emails them at 24 h and 1 h (Swedish only), a Google
// Calendar invite (Tage Vik's Call 2, Fri 13 Nov 21:00 Bali) reminds no one, and nothing at all told Adam a call was coming.
//
//   Adam, a push through scripts/sender/alert.mts (this Mac + his phone):
//     booked    once, when the call first shows up
//     60 min    70 to 50 min before
//     5 min     10 to 3 min before, urgent, the tap opens the Meet
//     no-show   7 min after the start: are they there?
//   The prospect, sent by the machine. Adam, 12 Nov 2026: "24-hour and 1-hour call reminders should go out automatically … every follow-up
//   should go out on their email (the one they booked with on Cal.com) and on the preferred platform too." The words are lib/answer-templates.ts
//   CALL_REMINDERS, nothing else:
//     24 h      exactly 24 h before (the first 5-min tick after the mark, while "imorgon" is still true for them); none when booked < 25 h ahead
//     1 h       exactly 1 h before (Adam, 19 Nov: "never a window"): the first 5-min tick after the mark; a miss is pushed to Adam
//   After the sales call (Adam, 18 Nov 2026; the card is at proposal or they are a client, isAfterSalesCall): the 1 h only, and by email only.
//   Each goes by email (the address they booked with) AND on the platform they talk to Adam on (never WhatsApp), in the card's language,
//   the time in their zone, the link line left out when there is no link. The Mac's sender takes them from GET /api/reminders/due and answers
//   POST /api/reminders/sent. Every answer is an outreach_events row (event call_reminder), so a reminder never goes twice, whichever copy of
//   the hub serves the call. One that failed, or never went out in its window, is pushed to Adam once (with the words while they still hold).
//
// Adam's pushes: one per call per tick; when two are due at once (a call booked 55 min ahead) the later one goes and settles the earlier.
// Each is written to the state file BEFORE it goes out, so a crash costs one push and never sends one twice. Made for the 5-minute tick
// (app/api/cron/value, com.outreach.valuedrain). `npx tsx scripts/call-reminders.mts --dry` prints the next 7 days and sends nothing.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { SupabaseClient } from "@supabase/supabase-js";
import { langOf } from "./outreach-templates";
import { CALL_REMINDERS, fill } from "./answer-templates";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const BALI = "Asia/Makassar", STOCKHOLM = "Europe/Stockholm";
const ROOT = "/Users/you/outreach-machine";
const SITE = (process.env.NEXT_PUBLIC_SITE_URL || "https://hub.yourbrand.example").replace(/\/+$/, "");
const CAL_API = "https://api.cal.com/v2", CAL_VERSION = "2026-05-01"; // the version lib/email-calcom.ts and lib/account-calls.ts use
export const STATE_FILE = path.join(os.homedir(), "Library", "Application Support", "outreach", "call-reminders.json");
const LOCK_FILE = STATE_FILE.replace(/\.json$/, ".lock");
/** outreach_events.event for the prospect's reminders: one row per answer from the sender, and one per push to Adam about one that didn't go */
export const LOG_EVENT = "call_reminder";

export type Lang = "sv" | "en";
/** Adam's pushes. */
export type ReminderKind = "booked" | "60min" | "5min" | "noshow";
export const KIND_LABEL: Record<ReminderKind, string> = { booked: "booked", "60min": "60 min", "5min": "5 min", noshow: "no-show" };
/** The prospect's reminders: CALL_REMINDERS.day (24 h before) and .hour (1 h before). */
export type ProspectKind = "day" | "hour";
export const PROSPECT_LABEL: Record<ProspectKind, string> = { day: "24 h", hour: "1 h" };
export type ReminderCh = "email" | "instagram" | "facebook" | "linkedin";
export type PlatformCh = Exclude<ReminderCh, "email">;
export const CH_NAME: Record<ReminderCh, string> = { email: "email", instagram: "Instagram", facebook: "Facebook", linkedin: "LinkedIn" };

/** The platform they talk to Adam on, besides email: where the reminder's DM goes. */
export interface Platform { ch: PlatformCh; href: string | null; why: string }

export interface Call {
  /** who + when: `c:<contact id>@<start minute>` (else `cal:<uid>@…` / `a:<account id>@…`). A moved call is a new call, so its reminders re-arm. */
  id: string;
  source: "calcom" | "calendar" | "account";
  name: string;
  /** their first name, "" when unknown (the words then say "Hej!") */
  first: string;
  /** The first name of whoever owns the EMAIL address, when that is not the card's person. Adam, 19 Nov 2026: Tobias booked Mattias
   *  Moss's call with her own address and both reminders said "Hej Mattias!": "when we send emails to Tobias we use her name". */
  emailFirst?: string;
  /** That owner IS the card's person, under the name they booked with: one person, greeted once. 23 Nov 2026: Brandco booked as "Grant" (his
   *  Instagram chat is "Sefer Grant Holmgren") and both reminders were about to say "Hej Brandco och Grant!". */
  emailIsThem?: boolean;
  contactId: string | null;
  accountId: string | null;
  start: string;
  meet: string | null;
  /** the card's language (lib/outreach-templates langOf) */
  lang: Lang;
  /** their time zone: the one they gave Cal.com, else Stockholm for a Swedish card; null = unknown (the time is then said in UTC) */
  tz: string | null;
  /** when the booking was made (Cal.com createdAt, the Google event's created), null = unknown */
  bookedAt: string | null;
  /** "Call 1" (the intro) / "Call 2" (the concept) */
  label: string;
  /** how long the call is, from the booking or the calendar event itself; null = not known live (no reminder then) */
  minutes?: number | null;
  title?: string | null;
  /** the Cal.com uid or the Google event id */
  ref?: string | null;
  /** they accepted the invite; false = not yet (the state that comes before a no-show) */
  accepted?: boolean | null;
  /** the address the reminder email goes to: the Cal.com booking's, else the Google invite's, else the CRM's, else the card's */
  email?: string | null;
  /** the platform the reminder DM goes on (preferredPlatform); null = by email only */
  platform?: Platform | null;
  /** where the old 24 h reminder draft (before 12 Nov 2026) was sent by hand: the machine doesn't send its 24 h there again */
  sentByHand?: ReminderCh[];
  /** the sales call has been held with them (isAfterSalesCall): this call only gets the 1 h reminder, by email (Adam, 18 Nov 2026) */
  afterSalesCall?: boolean;
}

/**
 * The reminders are there so a stranger shows up to the first calls. Adam, 18 Nov 2026: "once I've had the sales call and we have another
 * call, then we have a better relationship. So then we only need a 1-hour reminder before the actual call, and those reminders doesn't need
 * to go on that platform as well … only email." Held = the card is at proposal (Call 2 done, the price said) or they are a client.
 */
const AFTER_SALES_CALL = ["proposal", "won", "active", "paused"];
export const isAfterSalesCall = (status: string | null | undefined): boolean => !!status && AFTER_SALES_CALL.includes(status);

export interface SentEntry { at: string; note?: string }
/** Adam's pushes, keyed `${call.id}|${kind}` */
export type SentState = Record<string, SentEntry>;
export type Priority = "default" | "high" | "urgent";
export type Push = (title: string, body: string, opts?: { url?: string; priority?: Priority; phoneBody?: string }) => Promise<void>;
export interface PushSpec { title: string; body: string; phoneBody: string; url: string | null; priority: Priority }

/** One of Adam's pushes. */
export interface Reminder {
  key: string;
  kind: ReminderKind;
  call: Call;
  /** when it may go out (null = as soon as the call is seen) and when it is too late */
  opens: string | null;
  closes: string;
  state: "due" | "later" | "sent" | "missed";
  /** keys this one settles: Adam's earlier pushes due at the same tick */
  covers?: string[];
  push: PushSpec;
}

/** One reminder to the prospect on one channel. */
export interface ProspectReminder {
  /** `${call.id}|${kind}|${ch}`: what POST /api/reminders/sent answers */
  key: string;
  kind: ProspectKind;
  ch: ReminderCh;
  call: Call;
  /** [opens, closes): due while opens <= now < closes */
  opens: string;
  closes: string;
  state: "due" | "later" | "sent" | "failed" | "missed" | "skipped";
  why?: string;
  /** the email address (email only) */
  to?: string;
  /** their profile on the platform (DMs) */
  href?: string;
  /** email only */
  subject?: string;
  body: string;
}

/** What GET /api/reminders/due hands the Mac's sender. */
export interface DueReminder {
  key: string;
  person_id: string | null;
  name: string;
  kind: ProspectKind;
  call_at: string;
  ch: ReminderCh;
  to?: string;
  href?: string;
  subject?: string;
  body: string;
}

/** The sender's answers, keyed like ProspectReminder.key (and `${key}|alert` once Adam was told it didn't go). A "sent" beats a "failed". */
export interface LogEntry { at: string; ok: boolean; why?: string | null }
export type ReminderLog = Record<string, LogEntry>;

// ── pure: times ─────────────────────────────────────────────────────────────────────────────────────────────────────
const t = (iso: string) => Date.parse(iso);
const iso = (ms: number) => new Date(ms).toISOString();
const isZone = (tz: string) => { try { new Intl.DateTimeFormat("en-GB", { timeZone: tz }); return true; } catch { return false; } };

function parts(at: number, tz: string): Record<string, string> {
  const out: Record<string, string> = {};
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  for (const p of f.formatToParts(at)) out[p.type] = p.value;
  return out;
}
/** The midnight that starts this moment's day in that zone (right on a clock-change day too). "Imorgon" written before it is wrong after it. */
export function localMidnight(at: number, tz: string): number {
  const p = parts(at, tz);
  let m = at - ((+p.hour * 60 + +p.minute) * 60 + +p.second) * 1000 - (at % 1000);
  const h = +parts(m, tz).hour; // a clock change that day: an hour off midnight
  if (h !== 0) m += (h >= 12 ? 24 - h : -h) * HOUR;
  return m;
}
/** Adam's clock: Bali. */
export const baliWhen = (ms: number) => new Intl.DateTimeFormat("en-GB", { timeZone: BALI, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ms);
const baliTime = (ms: number) => new Intl.DateTimeFormat("en-GB", { timeZone: BALI, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ms);

/** Their zone: the one they gave Cal.com, else Stockholm for a Swedish card, else unknown. A made-up zone counts as none. */
export function prospectZone(lang: Lang, attendeeTz: string | null | undefined): string | null {
  if (attendeeTz && isZone(attendeeTz)) return attendeeTz;
  return lang === "sv" ? STOCKHOLM : null;
}
const zoneOf = (c: Pick<Call, "tz" | "lang">) => c.tz ?? (c.lang === "sv" ? STOCKHOLM : "UTC");

/** The call time on their clock: "14:00" (sv), "2:00 PM" (en). Zone unknown: in UTC, and it says so. */
export function clockText(at: number, tz: string | null, lang: Lang): string {
  const zone = tz ?? (lang === "sv" ? STOCKHOLM : "UTC");
  const s = lang === "sv"
    ? new Intl.DateTimeFormat("sv-SE", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at)
    : new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit", hour12: true }).format(at).replace(/[\u202f\u00a0]/g, " ");
  return tz || lang === "sv" ? s : `${s} UTC`;
}

// ── pure: the prospect's words ──────────────────────────────────────────────────────────────────────────────────────
/** The sentence with {meet} taken out, for a call with no link: fill() alone would leave "Här är länken:" hanging. */
export function withoutLink(text: string): string {
  return text.replace(/(?:\n\n|\n| )?[^\n.!?]*\{meet\}[^\n]*/g, "");
}

/** CALL_REMINDERS in their language, their first name, the time on their clock, the link (or no link line). Email gets the subject. */
export function reminderWords(kind: ProspectKind, c: Pick<Call, "lang" | "first" | "emailFirst" | "emailIsThem" | "start" | "tz" | "meet" | "minutes">, ch: ReminderCh): { subject?: string; body: string } {
  const tpl = CALL_REMINDERS[kind];
  // Adam, 23 Nov 2026: Tobias booked Mattias's call and both join: "say hello to both Mattias and Tobias", on every channel.
  // One person under two names (Brandco booked as "Grant") is never two: the name they booked with, on every channel (Adam, 23 Nov 2026:
  // "say Grant on both of them").
  const both = c.emailIsThem ? c.emailFirst || c.first
    : c.emailFirst && c.first ? `${c.first} ${c.lang === "sv" ? "och" : "and"} ${c.emailFirst}` : c.emailFirst || c.first;
  const values = { first: both, time: clockText(t(c.start), c.tz, c.lang), meet: c.meet, minutes: c.minutes ? String(c.minutes) : null };
  // the length from the booking or the calendar, or no number at all (12 Nov 2026: Tage's 45-minute call was called "de 20 minuterna")
  const words = c.minutes ? tpl[c.lang] : tpl[c.lang].replace("av de {minutes} minuterna", "av samtalet").replace("of the {minutes} minutes", "of the call");
  const body = fill(c.meet ? words : withoutLink(words), values).trim();
  return ch === "email" ? { subject: fill(tpl.subject[c.lang], values).trim(), body } : { body };
}

/** [opens, closes) for one of the prospect's reminders, or why there is none. */
export function prospectWindow(kind: ProspectKind, c: Pick<Call, "start" | "bookedAt" | "tz" | "lang" | "afterSalesCall" | "label">): { opens: number; closes: number; skip?: string } {
  const s = t(c.start);
  // Adam, 28 Nov 2026 (Mattias + Tobias got the stranger's "Sitt gärna vid datorn…" before their concept call): "Only reminders for new discovery
  // calls for now making sure they show up". Call 2 (the sales call) and every call after it get nothing from the machine; his own pushes stay.
  if (c.afterSalesCall || c.label !== "Call 1") {
    const w = kind === "hour" ? { opens: s - 60 * MIN, closes: s - 55 * MIN } : { opens: s - DAY, closes: s - DAY + 5 * MIN };
    return { ...w, skip: "only discovery calls (Call 1) get reminders for now" };
  }
  // Adam, 19 Nov 2026: "it needs to be exactly 1h before". It opens AT the mark and closes one 5-minute tick later; a miss goes to Adam.
  if (kind === "hour") return { opens: s - 60 * MIN, closes: s - 55 * MIN };
  // the words say "imorgon": they go the day before in their zone, from 24 h before, until 2 h before or their midnight, whichever is first
  const opens = s - DAY, closes = Math.min(s - DAY + 5 * MIN, localMidnight(s, zoneOf(c)));
  if (c.afterSalesCall) return { opens, closes, skip: "after the sales call only the 1 h reminder goes" };
  if (c.bookedAt && s - t(c.bookedAt) < 25 * HOUR) return { opens, closes, skip: "booked less than 25 h ahead" };
  if (opens >= closes) return { opens, closes, skip: "no time left that is still the day before for them" };
  return { opens, closes };
}

/** Where a call's reminders go: email (the address they booked with), then their platform. After the sales call: email only (the platform only when there is no address). */
export function channelsOf(c: Pick<Call, "email" | "platform" | "afterSalesCall">): { ch: ReminderCh; to?: string; href?: string }[] {
  const out: { ch: ReminderCh; to?: string; href?: string }[] = [];
  if (c.email) out.push({ ch: "email", to: c.email });
  if (c.platform && !(c.afterSalesCall && c.email)) out.push({ ch: c.platform.ch, ...(c.platform.href ? { href: c.platform.href } : {}) });
  return out;
}

const DMS: PlatformCh[] = ["instagram", "facebook", "linkedin"];

/** Every reminder to every prospect, per channel, with its window and where it stands. Pure. */
export function prospectSchedule(calls: Call[], log: ReminderLog, now: Date): ProspectReminder[] {
  const n = now.getTime();
  const out: ProspectReminder[] = [];
  for (const c of [...calls].sort((a, b) => t(a.start) - t(b.start))) {
    for (const kind of ["day", "hour"] as const) {
      // read live from Cal.com or Google Calendar, or nothing goes to them: never a time, length or link we're not sure of (12 Nov 2026)
      if (c.source === "account") { out.push({ key: `${c.id}|${kind}|email`, kind, ch: "email", call: c, opens: iso(t(c.start)), closes: iso(t(c.start)), state: "skipped", why: "the call isn't in Cal.com or the calendar, so its time and link can't be checked" } as ProspectReminder); continue; }
      const w = prospectWindow(kind, c);
      const hand = kind === "day" ? c.sentByHand ?? [] : [];
      for (const via of channelsOf(c)) {
        const key = `${c.id}|${kind}|${via.ch}`;
        const rec = log[key];
        // one platform per reminder: they wrote on LinkedIn after it went on Instagram, it doesn't go again there
        const elsewhere = via.ch === "email" ? undefined : DMS.find((x) => x !== via.ch && (!!log[`${c.id}|${kind}|${x}`] || hand.includes(x)));
        let state: ProspectReminder["state"], why: string | null | undefined;
        if (rec) { state = rec.ok ? "sent" : "failed"; why = rec.why; }
        else if (w.skip) { state = "skipped"; why = w.skip; }
        else if (hand.includes(via.ch)) { state = "sent"; why = "Adam sent the old 24 h reminder there by hand"; }
        else if (elsewhere) { state = "skipped"; why = `it went on ${CH_NAME[elsewhere]} already`; }
        else if (n >= w.closes) state = "missed";
        else if (n < w.opens) state = "later";
        else state = "due";
        out.push({
          key, kind, ch: via.ch, call: c, opens: iso(w.opens), closes: iso(w.closes), state, ...(why ? { why } : {}),
          ...(via.to ? { to: via.to } : {}), ...(via.href ? { href: via.href } : {}), ...reminderWords(kind, c, via.ch),
        });
      }
    }
  }
  return out;
}

/** The schedule's due items as the sender gets them: due, not answered yet, the call still ahead. Pure. */
export function dueOf(schedule: ProspectReminder[], now: Date): DueReminder[] {
  return schedule
    .filter((r) => r.state === "due" && t(r.call.start) > now.getTime())
    .map((r) => ({
      key: r.key, person_id: r.call.contactId, name: r.call.name, kind: r.kind, call_at: r.call.start, ch: r.ch,
      ...(r.to ? { to: r.to } : {}), ...(r.href ? { href: r.href } : {}), ...(r.subject ? { subject: r.subject } : {}), body: r.body,
    }));
}

/** What the sender sends now. Pure. */
export function dueReminders(calls: Call[], log: ReminderLog, now: Date): DueReminder[] {
  return dueOf(prospectSchedule(calls, log, now), now);
}

/**
 * Adam's lane when the machine couldn't: reminders that failed, or whose window closed with nothing sent, for calls still ahead. One push
 * per call and reminder per tick; each channel is told once (`${key}|alert`). A failure still in its window carries the words to send.
 */
export function reminderAlerts(schedule: ProspectReminder[], log: ReminderLog, now: Date): { keys: string[]; push: PushSpec }[] {
  const n = now.getTime();
  const open = schedule.filter((r) => (r.state === "failed" || r.state === "missed") && !log[`${r.key}|alert`] && t(r.call.start) > n);
  const groups = new Map<string, ProspectReminder[]>();
  for (const r of open) groups.set(`${r.call.id}|${r.kind}`, [...(groups.get(`${r.call.id}|${r.kind}`) ?? []), r]);
  return [...groups.values()].map((rs) => {
    const c = rs[0].call, label = PROSPECT_LABEL[rs[0].kind];
    const what = rs.map((r) => (r.state === "failed" ? `${CH_NAME[r.ch]} failed${r.why ? ` (${r.why})` : ""}` : `${CH_NAME[r.ch]} never went out`)).join(", ");
    const words = rs.find((r) => r.state === "failed" && n < t(r.closes));
    const say = words ? `\n\nSend it yourself:\n${words.subject ? `${words.subject}\n\n` : ""}${words.body}` : "";
    return {
      keys: rs.map((r) => `${r.key}|alert`),
      push: {
        title: `Reminder not sent: ${c.name}`, body: `The ${label} reminder before ${c.label} (${baliWhen(t(c.start))} Bali): ${what}.${say}`,
        phoneBody: `${label} reminder: ${what}`, url: c.contactId ? `${SITE}/people/${c.contactId}#talk` : c.meet, priority: "high",
      },
    };
  });
}

const KEY_RE = /^((?:c|cal|a):[\w-]+@\d{4}-\d{2}-\d{2}T\d{2}:\d{2})\|(day|hour)\|(email|instagram|facebook|linkedin)$/;
/** A reminder key back into its parts; null = not one of ours. */
export function parseKey(key: string): { callId: string; contactId: string | null; kind: ProspectKind; ch: ReminderCh } | null {
  const m = KEY_RE.exec(key);
  if (!m) return null;
  return { callId: m[1], contactId: /^c:([0-9a-f-]{36})@/.exec(m[1])?.[1] ?? null, kind: m[2] as ProspectKind, ch: m[3] as ReminderCh };
}

// ── pure: the platform they talk to Adam on ─────────────────────────────────────────────────────────────────────────
export interface PlatformFacts {
  /** messages rows on the card (no drafts, no failed sends): channel as stored (instagram_dm, email, …) */
  rows: { channel: string; direction: string; at: string }[];
  /** value_plan.reply and reply_history: where their replies came in (channel instagram / email / …) */
  replies: { channel: string; at: string }[];
  /** what went out from Send today and the sender: value_plan.sent_on and cadence.done ({ ch: instagram / email / … }) */
  sends: { ch: string; at: string }[];
  instagram_handle?: string | null;
  facebook_url?: string | null;
  linkedin_url?: string | null;
  /** they accepted the LinkedIn connect, so a LinkedIn message can reach them */
  li_accepted?: boolean;
}
const CH_OF: Record<string, ReminderCh> = {
  instagram_dm: "instagram", instagram: "instagram", facebook_dm: "facebook", facebook: "facebook", linkedin_dm: "linkedin", linkedin: "linkedin", email: "email",
};
const isUrl = (s: string | null | undefined): s is string => !!s && /^https?:\/\//.test(s);
const igName = (h: string) => h.trim().replace(/^@/, "").replace(/^https?:\/\/(www\.)?instagram\.com\//i, "").replace(/[/?#].*$/, "");

/** Their profile on that platform, from the card. */
export function platformHref(ch: PlatformCh, f: Pick<PlatformFacts, "instagram_handle" | "facebook_url" | "linkedin_url">): string | null {
  if (ch === "instagram") return f.instagram_handle && igName(f.instagram_handle) ? `https://www.instagram.com/${igName(f.instagram_handle)}/` : null;
  if (ch === "facebook") return isUrl(f.facebook_url) ? f.facebook_url : null;
  return isUrl(f.linkedin_url) ? f.linkedin_url : null;
}

/**
 * The platform for the reminder's DM: the DM channel they last wrote to Adam on, else where their reply came in, else where he last wrote to
 * them. Never WhatsApp. Email there means email only (the email goes anyway). Pure.
 */
export function preferredPlatform(f: PlatformFacts): Platform | null {
  const newest = <T extends { at: string }>(xs: T[]) => [...xs].sort((a, b) => (t(b.at) || 0) - (t(a.at) || 0));
  const dm = (ch: string): PlatformCh | null => { const c = CH_OF[ch]; return c && c !== "email" ? c : null; };
  const of = (ch: PlatformCh, why: string): Platform => ({ ch, href: platformHref(ch, f), why });
  const wrote = newest(f.rows.filter((r) => r.direction === "inbound" && dm(r.channel)))[0];
  if (wrote) return of(dm(wrote.channel)!, `they last wrote on ${CH_NAME[dm(wrote.channel)!]}`);
  const reply = newest(f.replies.filter((r) => CH_OF[r.channel]))[0];
  if (reply) return CH_OF[reply.channel] === "email" ? null : of(dm(reply.channel)!, `they replied on ${CH_NAME[dm(reply.channel)!]}`);
  const mine = newest([...f.rows.filter((r) => r.direction === "outbound").map((r) => ({ ch: r.channel, at: r.at })), ...f.sends])
    .find((s) => CH_OF[s.ch] && (CH_OF[s.ch] !== "linkedin" || f.li_accepted));
  if (mine) return CH_OF[mine.ch] === "email" ? null : of(dm(mine.ch)!, `Adam last wrote on ${CH_NAME[dm(mine.ch)!]}`);
  return null;
}

// ── pure: Adam's pushes ─────────────────────────────────────────────────────────────────────────────────────────────
function adamPush(kind: ReminderKind, c: Call): PushSpec {
  const card = c.contactId ? `${SITE}/people/${c.contactId}` : null;
  const when = `${baliWhen(t(c.start))} Bali`, at = `${baliTime(t(c.start))} Bali`;
  const what = c.label + (c.accepted === false ? " · not accepted yet" : "");
  switch (kind) {
    case "booked": return { title: `Call booked: ${c.name}`, body: `${what} · ${when}`, phoneBody: `${c.label} · ${when}`, url: card ?? c.meet, priority: "default" };
    case "60min": return { title: `Call in 1 hour: ${c.name}`, body: `${what} at ${at}. The prep is on their card.`, phoneBody: `${c.label} at ${at}`, url: card ?? c.meet, priority: "high" };
    case "5min": return { title: `Call in 5 min: ${c.name}`, body: `${c.label} at ${at}. ${c.meet ? "Tap to join." : "No Meet link on the booking."}`, phoneBody: c.meet ? "Tap to join" : "No Meet link on the booking", url: c.meet ?? card, priority: "urgent" };
    case "noshow": return { title: `No-show check: ${c.name}`, body: "7 min in. Not there? Write to them from the card.", phoneBody: "7 min in: are they there?", url: card ? `${card}#talk` : c.meet, priority: "high" };
  }
}

/** [opens, closes): due while opens <= now < closes. */
const RULES: { kind: ReminderKind; window: (start: number) => [number, number] }[] = [
  { kind: "booked", window: (s) => [-Infinity, s] },
  { kind: "60min", window: (s) => [s - 70 * MIN, s - 50 * MIN] },
  { kind: "5min", window: (s) => [s - 10 * MIN, s - 3 * MIN] },
  { kind: "noshow", window: (s) => [s + 7 * MIN, s + 17 * MIN] },
];
const ADAM_ORDER: ReminderKind[] = ["booked", "60min", "5min", "noshow"];

/** Every one of Adam's pushes for every call, with its window and where it stands. Pure. */
export function reminderSchedule(calls: Call[], sent: SentState, now: Date): Reminder[] {
  const n = now.getTime();
  const out: Reminder[] = [];
  for (const c of [...calls].sort((a, b) => t(a.start) - t(b.start))) {
    for (const r of RULES) {
      const [open, close] = r.window(t(c.start));
      const key = `${c.id}|${r.kind}`;
      const state: Reminder["state"] = sent[key] ? "sent" : n >= close ? "missed" : n < open ? "later" : "due";
      out.push({ key, kind: r.kind, call: c, opens: Number.isFinite(open) ? iso(open) : null, closes: iso(close), state, push: adamPush(r.kind, c) });
    }
  }
  return out;
}

/** Adam's pushes due now. Pure: the caller records what it sends. */
export function planReminders(calls: Call[], sent: SentState, now: Date): Reminder[] {
  const due = reminderSchedule(calls, sent, now).filter((r) => r.state === "due");
  const out: Reminder[] = [];
  const rank = (x: Reminder) => ADAM_ORDER.indexOf(x.kind);
  for (const r of due) {
    const mine = due.filter((x) => x.call.id === r.call.id);
    if (mine.some((x) => rank(x) > rank(r))) continue; // a later one is due too: it goes, this one is settled by it
    const earlier = mine.filter((x) => rank(x) < rank(r)).map((x) => x.key);
    out.push(earlier.length ? { ...r, covers: earlier } : r);
  }
  return out;
}

// ── Adam's push state: a file on the Mac, written before anything goes out ──────────────────────────────────────────
/** What has gone out. A missing file is a first run; an unreadable one stops a live run (an empty state would push everything twice). */
export function readSentState(opts: { strict?: boolean } = {}): SentState {
  if (!fs.existsSync(STATE_FILE)) return {};
  try {
    const j = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as { sent?: SentState };
    return j.sent && typeof j.sent === "object" ? j.sent : {};
  } catch (e) {
    if (opts.strict) throw new Error(`${STATE_FILE} is unreadable (${e instanceof Error ? e.message : e}): fix or move it before a live run`);
    return {};
  }
}
function writeSentState(sent: SentState): void {
  const cutoff = Date.now() - 30 * DAY;
  const kept = Object.fromEntries(Object.entries(sent).filter(([, v]) => !(t(v.at) < cutoff)));
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  const tmp = `${STATE_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ sent: kept }, null, 1));
  fs.renameSync(tmp, STATE_FILE);
}
/** One live run at a time, across processes (two overlapping ticks would both see a key missing). A lock older than 10 min is a crashed run. */
async function withLock<T>(fn: () => Promise<T>): Promise<T | null> {
  fs.mkdirSync(path.dirname(LOCK_FILE), { recursive: true });
  const take = () => { try { fs.writeFileSync(LOCK_FILE, String(process.pid), { flag: "wx" }); return true; } catch { return false; } };
  if (!take()) {
    try { if (Date.now() - fs.statSync(LOCK_FILE).mtimeMs < 10 * MIN) return null; fs.rmSync(LOCK_FILE, { force: true }); } catch { return null; }
    if (!take()) return null;
  }
  try { return await fn(); } finally { fs.rmSync(LOCK_FILE, { force: true }); }
}

// ── the prospect's reminder log: outreach_events, the same for the Mac and the hosted hub ───────────────────────────
type Db = SupabaseClient;
type LogRow = { at: string; meta: { key?: unknown; ok?: unknown; why?: unknown } | null };

function logOf(rows: LogRow[]): ReminderLog {
  const log: ReminderLog = {};
  for (const r of [...rows].sort((a, b) => t(a.at) - t(b.at))) {
    const key = r.meta?.key;
    if (typeof key !== "string") continue;
    const ok = r.meta?.ok === true;
    if (log[key]?.ok && !ok) continue; // sent beats failed
    log[key] = { at: r.at, ok, why: typeof r.meta?.why === "string" ? r.meta.why : null };
  }
  return log;
}

/** The last 30 days of answers. Throws when it can't be read: an empty log would send every reminder again. */
export async function readReminderLog(now = new Date()): Promise<ReminderLog> {
  const { db } = await import("./db");
  const { data, error } = await db.from("outreach_events").select("at,meta").eq("event", LOG_EVENT).gte("at", iso(now.getTime() - 30 * DAY))
    .order("at", { ascending: false }).limit(1000);
  if (error) throw new Error(`the reminder log (outreach_events): ${error.message}`);
  return logOf((data ?? []) as LogRow[]);
}

async function writeLog(entries: { key: string; ok: boolean; why?: string | null; meta?: Record<string, unknown> }[], at = new Date().toISOString()): Promise<void> {
  if (!entries.length) return;
  const { db } = await import("./db");
  const { error } = await db.from("outreach_events")
    .insert(entries.map((e) => ({ lead_id: null, event: LOG_EVENT, at, meta: { key: e.key, ok: e.ok, why: e.why ?? null, ...e.meta } })));
  if (error) throw new Error(`the reminder log (outreach_events): ${error.message}`);
}

/** The words the old drafts carried (before 12 Nov 2026): "Hej Tage, en påminnelse om vårt samtal i morgon kl 14:00. …" */
const OLD_DAY_WORDS = /^(?:Hej|Hi)\b[^\n]{0,80}?(?:en påminnelse om vårt samtal|a reminder about our call)/i;

export interface MarkResult { key: string; recorded: boolean; state: "sent" | "failed"; at: string }

/**
 * POST /api/reminders/sent: the sender's answer for one channel, so it never goes twice. The first answer stays, except that a "sent" after a
 * "failed" is recorded (sent beats failed). A sent one goes on their card as a note (not as a message: it answers nothing they asked, so they
 * stay in "waiting" if they were), and the old draft of the 24 h reminder still on the card goes, so he can't send it on top.
 */
export async function markReminder(key: string, ok: boolean, why: string | null, now = new Date()): Promise<MarkResult> {
  const k = parseKey(key);
  if (!k) throw new Error(`not a reminder key: ${key.slice(0, 120)}`);
  const { db } = await import("./db");
  const { data, error } = await db.from("outreach_events").select("at,meta").eq("event", LOG_EVENT).eq("meta->>key", key).order("at", { ascending: false }).limit(20);
  if (error) throw new Error(`the reminder log (outreach_events): ${error.message}`);
  const prev = logOf((data ?? []) as LogRow[])[key];
  if (prev && (prev.ok || !ok)) return { key, recorded: false, state: prev.ok ? "sent" : "failed", at: prev.at };
  const at = now.toISOString();
  await writeLog([{ key, ok, why, meta: { kind: k.kind, ch: k.ch, call: k.callId, person_id: k.contactId } }], at);
  if (ok && k.contactId) {
    const { addNote } = await import("./people");
    await addNote(k.contactId, `The ${PROSPECT_LABEL[k.kind]} call reminder went out on ${CH_NAME[k.ch]}. The machine did it.`, at).catch(() => null);
    if (k.kind === "day") {
      const { data: drafts } = await db.from("messages").select("id,body").eq("contact_id", k.contactId).eq("status", "draft").eq("direction", "outbound")
        .gte("created_at", iso(now.getTime() - 3 * DAY)).limit(50);
      const old = ((drafts ?? []) as { id: string; body: string | null }[]).filter((m) => OLD_DAY_WORDS.test(m.body ?? "")).map((m) => m.id);
      if (old.length) await db.from("messages").delete().in("id", old).eq("status", "draft");
    }
  }
  return { key, recorded: true, state: ok ? "sent" : "failed", at };
}

// ── reading the calls (read-only) ───────────────────────────────────────────────────────────────────────────────────
interface CalAttendee { name?: string; email?: string; timeZone?: string; language?: string | { locale?: string } | null }
export interface CalBooking { uid: string; title?: string; status?: string; start: string; end?: string; duration?: number; createdAt?: string; meetingUrl?: string | null; location?: string | null; eventType?: { slug?: string } | null; metadata?: Record<string, unknown> | null; attendees?: CalAttendee[] }
interface GEvent { status?: string; summary?: string; created?: string; start?: { dateTime?: string }; end?: { dateTime?: string }; hangoutLink?: string; location?: string; conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] }; attendees?: { email?: string; displayName?: string; self?: boolean; responseStatus?: string }[] }
/** A card as the reminders read it: who, the language, where to write, and the value_plan bits that say where they talk. */
export interface CardRow {
  id: string;
  full_name?: string | null; first_name?: string | null;
  market?: string | null; language?: string | null; language_locked?: boolean | null; lang_locked?: string | null;
  email?: string | null; emails?: string[] | null;
  instagram_handle?: string | null; facebook_url?: string | null; linkedin_url?: string | null;
  reply?: { channel?: unknown; at?: unknown } | null;
  reply_history?: { channel?: unknown; at?: unknown }[] | null;
  /** the name on their own chat per platform, as the sender read it ("Sefer Grant Holmgren" for the card "Brandco") */
  chat_names?: Record<string, unknown> | null;
  sent_on?: Record<string, unknown> | null;
  done?: Record<string, { at?: unknown; skipped?: unknown; closed?: unknown } | null> | null;
  li_accepted_at?: string | null;
}
interface AccountRow { id: string; name: string; email: string | null; status: string | null; language: string | null; contact_id: string | null; next_call_at: string; next_call_kind: string | null; next_call_confirmed: boolean | null; calcom_booking_uid: string | null; google_event_id: string | null }
type MsgRow = { channel: string; direction: string; occurred_at: string | null; created_at: string };

const CARD_COLS = [
  "id,full_name,first_name,market,language,language_locked,email,emails,instagram_handle,facebook_url,linkedin_url",
  "lang_locked:value_plan->>lang_locked,reply:value_plan->reply,reply_history:value_plan->reply_history,sent_on:value_plan->sent_on,chat_names:value_plan->chat_names",
  "done:value_plan->cadence->done,li_accepted_at:value_plan->>li_accepted_at",
].join(",");
const TALK_CHANNELS = ["email", "instagram_dm", "linkedin_dm", "facebook_dm", "whatsapp"];
const CLOSED = ["lost", "not_a_fit", "churned", "on_hold"];
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);
const firstOf = (first: string | null | undefined, name: string) => first?.trim() || name.trim().split(/\s+/)[0] || "";
/** "lotta" → "Tobias": the first word of the name someone typed, capitalised. */
const firstWord = (name: string | null | undefined) => { const w = (name ?? "").trim().split(/[\s@]+/)[0] ?? ""; return w ? w[0].toUpperCase() + w.slice(1) : ""; };
/** The email's own owner's first name, only when the email is theirs and it is not the card's person. */
export function emailOwnerFirst(email: string | null, owner: { email?: string | null; name?: string | null } | null | undefined, first: string): string | undefined {
  if (!email || !owner?.email || owner.email.trim().toLowerCase() !== email.toLowerCase()) return undefined;
  const f = firstWord(owner.name);
  return f && f.toLowerCase() !== first.toLowerCase() ? f : undefined;
}
const nameWords = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 1);
/**
 * Is this first name one of the card person's OWN names? Their name on the card, the name on their own chats, their LinkedIn address.
 * A chat shared by two ("Mattias & Tobias Moss") names nobody: there the booker is the other person.
 */
export function isOwnName(first: string | undefined, card: Pick<CardRow, "full_name" | "first_name" | "chat_names" | "linkedin_url"> | null): boolean {
  const f = nameWords(first ?? "")[0];
  if (!f || !card) return false;
  const chats = Object.values(card.chat_names ?? {}).filter((v): v is string => typeof v === "string" && !/[&+/]| och | and /i.test(v));
  const slug = (card.linkedin_url ?? "").split("/in/")[1] ?? "";
  return [card.full_name ?? "", card.first_name ?? "", ...chats, slug].some((n) => nameWords(n).includes(f));
}
const cardLang = (c: CardRow): Lang => langOf({ market: c.market, language: c.language, lang_locked: c.lang_locked === "true" || c.language_locked === true });
const labelOf = (kind: string | null | undefined) => (kind === "sales" ? "Call 2" : kind === "discovery" ? "Call 1" : "Call");
/** The Cal.com event: `koncept` is Call 2, the 20-min intro is Call 1 (lib/account-calls.ts callKindFromTitle reads titles the same way). */
const calKind = (s: string) => (/koncept|genomgång|genomgang|sales|closing|förslag|forslag/i.test(s) ? "sales" : "discovery");
const callId = (who: string, start: string) => `${who}@${iso(t(start)).slice(0, 16)}`;
const isEmail = (e: string | null | undefined): e is string => !!e && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());
/** The first real address of these, in this order. */
export const pickEmail = (...xs: (string | null | undefined)[]): string | null => xs.find(isEmail)?.trim() ?? null;
/** A Cal.com booking that still stands. */
export const calLive = (b: Pick<CalBooking, "status">) => b.status !== "cancelled" && b.status !== "rejected";

/** The card's facts for preferredPlatform: its message rows and the value_plan bits. Pure. */
export function platformOfCard(card: CardRow, rows: MsgRow[]): Platform | null {
  const str = (v: unknown): v is string => typeof v === "string" && !!v;
  const replies = [card.reply, ...(card.reply_history ?? [])].filter((r): r is { channel: string; at: string } => !!r && str(r.channel) && str(r.at));
  const sends = [
    // sent_on.linkedin is the connect, not a message
    ...Object.entries(card.sent_on ?? {}).filter(([ch, at]) => ch !== "linkedin" && str(at)).map(([ch, at]) => ({ ch, at: at as string })),
    // cadence.done "<round>:<channel>": what Send today and the sender sent (not the skipped, not "couldn't send")
    ...Object.entries(card.done ?? {}).filter(([, d]) => !!d && str(d.at) && !d.skipped && !d.closed).map(([k, d]) => ({ ch: k.split(":")[1] ?? "", at: d!.at as string })),
  ];
  return preferredPlatform({
    rows: rows.map((m) => ({ channel: m.channel, direction: m.direction, at: m.occurred_at ?? m.created_at })), replies, sends,
    instagram_handle: card.instagram_handle, facebook_url: card.facebook_url, linkedin_url: card.linkedin_url, li_accepted: !!card.li_accepted_at,
  });
}

/** A Cal.com booking as a call: null when it is cancelled or rejected. Pure; the card and its platform are read by the caller. */
export function calCall(b: CalBooking, card: CardRow | null, facts: { platform: Platform | null; sentByHand?: ReminderCh[] } | null = null): Call | null {
  if (!calLive(b)) return null;
  const att = b.attendees?.[0];
  const hint = typeof att?.language === "string" ? att.language : att?.language?.locale;
  const lang: Lang = card ? cardLang(card) : hint?.toLowerCase().startsWith("sv") ? "sv" : "en";
  const name = card?.full_name?.trim() || att?.name?.trim() || "";
  const email = pickEmail(att?.email, card?.email, ...(card?.emails ?? []));
  const first = firstOf(card?.first_name, name);
  const emailFirst = emailOwnerFirst(email, att, first);
  return {
    id: callId(card ? `c:${card.id}` : `cal:${b.uid}`, b.start), source: "calcom", name: name || "Someone", first, emailFirst, ...(isOwnName(emailFirst, card) ? { emailIsThem: true } : {}),
    contactId: card?.id ?? null, accountId: null, start: iso(t(b.start)), meet: isUrl(b.meetingUrl) ? b.meetingUrl : isUrl(b.location) ? b.location : null,
    lang, tz: prospectZone(lang, att?.timeZone), bookedAt: b.createdAt ?? null, label: labelOf(calKind(`${b.eventType?.slug ?? ""} ${b.title ?? ""}`)),
    minutes: b.duration && b.duration > 0 ? Math.round(b.duration) : b.end ? Math.round((t(b.end) - t(b.start)) / MIN) || null : null,
    title: b.title ?? null, ref: b.uid, accepted: true,
    email, platform: facts?.platform ?? null, sentByHand: facts?.sentByHand ?? [],
  };
}

function calcomKey(): string | undefined {
  return (process.env.CALCOM_API_KEY || process.env.CAL_API_KEY || process.env.CALCOM_KEY || process.env.CAL_COM_API_KEY || process.env.CALCOM_TOKEN)?.trim();
}
const calHeaders = (key: string) => ({ Authorization: `Bearer ${key}`, "cal-api-version": CAL_VERSION });

async function calUpcoming(key: string, notes: string[]): Promise<CalBooking[]> {
  const res = await fetch(`${CAL_API}/bookings?status=upcoming&take=100&sortStart=asc`, { headers: calHeaders(key), signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Cal.com ${res.status}: ${(await res.text()).slice(0, 160)}`);
  const json = (await res.json()) as { data?: CalBooking[]; pagination?: { hasMore?: boolean } };
  if (json.pagination?.hasMore) notes.push("cal.com: more than 100 upcoming bookings, only the first 100 were read");
  return json.data ?? [];
}
/** One booking by uid (their earlier Call 1, for the address and the time zone they gave Cal.com). */
async function calBooking(key: string, uid: string): Promise<CalBooking | null> {
  const res = await fetch(`${CAL_API}/bookings/${encodeURIComponent(uid)}`, { headers: calHeaders(key), signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Cal.com ${res.status}`);
  return ((await res.json()) as { data?: CalBooking }).data ?? null;
}

/** The Google event behind an account's call: the Meet link, when it was made, whether they accepted. `cancelled` when it is gone. */
async function googleEvent(id: string): Promise<GEvent | null> {
  const { googleCreds, googleAccessToken } = await import("./google-oauth");
  const creds = googleCreds();
  if (!creds) return null;
  const token = await googleAccessToken(creds);
  const res = await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 404 || res.status === 410) return { status: "cancelled" };
  if (!res.ok) throw new Error(`Calendar ${res.status}`);
  return (await res.json()) as GEvent;
}
const meetOf = (e: GEvent): string | null =>
  e.hangoutLink ?? e.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri ?? (isUrl(e.location) ? e.location : null);

const firstRow = <T>(r: { data: unknown[] | null }) => ((r.data ?? [])[0] as T | undefined) ?? null;

/** The card a Cal.com booking belongs to: the page it was booked from, else an email, else a name nobody else has. */
async function findCard(db: Db, b: { slug: string | null; emails: string[]; name: string | null }): Promise<CardRow | null> {
  const cards = () => db.from("contacts").select(CARD_COLS);
  if (b.slug) {
    const r = firstRow<CardRow>(await cards().eq("value_plan->>page_slug", b.slug).order("dream100", { ascending: false }).limit(1));
    if (r) return r;
  }
  if (b.emails.length) {
    const r = firstRow<CardRow>(await cards().in("email", b.emails).order("dream100", { ascending: false }).limit(1))
      ?? firstRow<CardRow>(await cards().overlaps("emails", b.emails).order("dream100", { ascending: false }).limit(1));
    if (r) return r;
  }
  if (b.name?.trim()) {
    const { data } = await cards().ilike("full_name", b.name.trim().replace(/[%_\\]/g, "\\$&")).limit(2);
    if (data?.length === 1) return data[0] as unknown as CardRow;
  }
  return null;
}
async function cardById(db: Db, id: string): Promise<CardRow | null> {
  const { data } = await db.from("contacts").select(CARD_COLS).eq("id", id).maybeSingle();
  return (data as unknown as CardRow | null) ?? null;
}
/** Where the reminder DM goes (platformOfCard), and where the old 24 h draft went out by hand for this call. */
async function cardFacts(db: Db, c: CardRow, start: string): Promise<{ platform: Platform | null; sentByHand: ReminderCh[] }> {
  const [talk, old] = await Promise.all([
    db.from("messages").select("channel,direction,occurred_at,created_at").eq("contact_id", c.id).in("channel", TALK_CHANNELS).in("direction", ["inbound", "outbound"])
      .not("status", "in", "(draft,failed,bounced)").order("created_at", { ascending: false }).limit(100),
    db.from("messages").select("channel,body").eq("contact_id", c.id).eq("direction", "outbound").eq("status", "sent").gte("created_at", iso(t(start) - 2 * DAY)).limit(40),
  ]);
  const sentByHand = [...new Set(((old.data ?? []) as { channel: string; body: string | null }[])
    .filter((m) => OLD_DAY_WORDS.test(m.body ?? "")).map((m) => CH_OF[m.channel]).filter((x): x is ReminderCh => !!x))];
  return { platform: platformOfCard(c, (talk.data ?? []) as MsgRow[]), sentByHand };
}

/**
 * The calls in the next 7 days (and the last 30 min, for the no-show check): Cal.com's upcoming bookings, then the CRM accounts with a
 * next_call_at (the Google Calendar sync writes those), the same call never twice; each with where its reminders go. Read-only. Problems go
 * into `notes`, not exceptions.
 */
export async function upcomingCalls(now = new Date(), notes: string[] = []): Promise<Call[]> {
  const { db } = await import("./db");
  const from = now.getTime() - 30 * MIN, to = now.getTime() + 7 * DAY;
  const inWindow = (s: string | null | undefined) => !!s && t(s) >= from && t(s) <= to;
  const calls: Call[] = [];
  const calEmails = new Map<string, string[]>();

  const key = calcomKey();
  if (!key) notes.push("cal.com: no API key in the environment");
  else {
    try {
      for (const b of await calUpcoming(key, notes)) {
        if (!calLive(b) || !inWindow(b.start)) continue;
        const emails = [...new Set((b.attendees ?? []).flatMap((a) => (a.email ? [a.email.trim(), a.email.trim().toLowerCase()] : [])))];
        const card = await findCard(db, { slug: typeof b.metadata?.slug === "string" ? b.metadata.slug : null, emails, name: b.attendees?.[0]?.name ?? null });
        const call = calCall(b, card, card ? await cardFacts(db, card, b.start) : null);
        if (!call) continue;
        calEmails.set(call.id, emails.map((e) => e.toLowerCase()));
        calls.push(call);
      }
    } catch (e) { notes.push(`cal.com: ${errText(e)}`); }
  }
  // a Cal.com booking by someone the sales call was already held with: the stage is on their account, found by the person (it may hold no next call yet)
  const people = [...new Set(calls.map((c) => c.contactId).filter((x): x is string => !!x))];
  if (people.length) {
    const { data: staged, error: stageErr } = await db.from("accounts").select("contact_id,status").in("contact_id", people);
    if (stageErr) notes.push(`accounts (stage): ${stageErr.message}, the full reminders are planned`);
    const held = new Set(((staged ?? []) as { contact_id: string | null; status: string | null }[]).filter((r) => isAfterSalesCall(r.status)).map((r) => r.contact_id));
    for (const c of calls) if (c.contactId && held.has(c.contactId)) c.afterSalesCall = true;
  }

  const { data, error } = await db.from("accounts")
    .select("id,name,email,status,language,contact_id,next_call_at,next_call_kind,next_call_confirmed,calcom_booking_uid,google_event_id")
    .gte("next_call_at", iso(from)).lte("next_call_at", iso(to)).order("next_call_at");
  if (error) notes.push(`accounts: ${error.message}`);
  for (const a of (data ?? []) as AccountRow[]) {
    if (CLOSED.includes(a.status ?? "")) continue;
    const mail = a.email?.trim().toLowerCase() ?? null;
    const same = calls.find((c) => c.source === "calcom" && Math.abs(t(c.start) - t(a.next_call_at)) < 5 * MIN
      && ((!!a.calcom_booking_uid && c.ref === a.calcom_booking_uid) || (!!a.contact_id && c.contactId === a.contact_id) || (!!mail && !!calEmails.get(c.id)?.includes(mail))));
    if (same) { same.accountId ??= a.id; if (isAfterSalesCall(a.status)) same.afterSalesCall = true; continue; }
    let start = a.next_call_at, meet: string | null = null, bookedAt: string | null = null, title: string | null = null, invited: string | null = null, invitedName: string | null = null, minutes: number | null = null;
    let accepted: boolean | null = a.next_call_confirmed ?? null, source: Call["source"] = "account";
    if (a.google_event_id) {
      try {
        const e = await googleEvent(a.google_event_id);
        if (e?.status === "cancelled") { notes.push(`${a.name}: the calendar event is cancelled or gone, no reminders`); continue; }
        if (e) {
          source = "calendar"; meet = meetOf(e); bookedAt = e.created ?? null; title = e.summary ?? null;
          if (e.start?.dateTime) start = e.start.dateTime; // fresher than the hourly sync
          if (e.start?.dateTime && e.end?.dateTime) minutes = Math.round((t(e.end.dateTime) - t(e.start.dateTime)) / MIN) || null; // 12 Nov 2026: Tage's 45 min, not "20"
          const them = (e.attendees ?? []).filter((x) => !x.self);
          const theirs = them.find((x) => !!mail && x.email?.toLowerCase() === mail) ?? them[0];
          if (theirs?.responseStatus === "declined") { notes.push(`${a.name} declined the invite, no reminders`); continue; }
          if (theirs) { accepted = theirs.responseStatus === "accepted"; invited = theirs.email ?? null; invitedName = theirs.displayName ?? null; }
        }
      } catch (e) { notes.push(`${a.name}: calendar ${errText(e)}, the CRM's time is used and there is no Meet link`); }
    }
    if (!inWindow(start)) continue;
    // the address and time zone they gave Cal.com when they booked (Tage's Call 1), for a call set up by hand
    let calMail: string | null = null, calTz: string | null = null, calName: string | null = null;
    if (a.calcom_booking_uid && key) {
      try { const att = (await calBooking(key, a.calcom_booking_uid))?.attendees?.[0]; calMail = att?.email ?? null; calTz = att?.timeZone ?? null; calName = att?.name ?? null; }
      catch (e) { notes.push(`${a.name}: their Cal.com booking ${errText(e)}`); }
    }
    const card = a.contact_id ? await cardById(db, a.contact_id) : null;
    const lang: Lang = card ? cardLang(card) : a.language === "sv" ? "sv" : "en";
    const name = card?.full_name?.trim() || a.name;
    const facts = card ? await cardFacts(db, card, start) : null;
    const email = pickEmail(calMail, invited, a.email, card?.email, ...(card?.emails ?? []));
    const first = firstOf(card?.first_name, name);
    const emailFirst = emailOwnerFirst(email, { email: calMail, name: calName }, first) ?? emailOwnerFirst(email, { email: invited, name: invitedName }, first);
    calls.push({
      id: callId(card ? `c:${card.id}` : `a:${a.id}`, start), source, name, first, emailFirst, ...(isOwnName(emailFirst, card) ? { emailIsThem: true } : {}), contactId: card?.id ?? null, accountId: a.id,
      start: iso(t(start)), meet, lang, tz: prospectZone(lang, calTz), bookedAt, label: isAfterSalesCall(a.status) ? "Call" : labelOf(a.next_call_kind), title, ref: a.google_event_id, accepted, minutes,
      email, platform: facts?.platform ?? null, sentByHand: facts?.sentByHand ?? [],
      afterSalesCall: isAfterSalesCall(a.status),
    });
  }
  // 28 Nov 2026, Mattias + Tobias: their "not now" email put them in Later on 27 Nov, and the 24 h reminder still went the next morning.
  // Someone put in Later (or a deal put on hold) AFTER the call was booked gets no reminders and Adam no pushes for that call.
  const ids = [...new Set(calls.map((c) => c.contactId).filter((x): x is string => !!x))];
  const laterAt = new Map<string, number>();
  if (ids.length) {
    const { data: rows, error: lErr } = await db.from("contacts").select("id,value_plan").in("id", ids);
    if (lErr) notes.push(`contacts (later): ${lErr.message}`);
    for (const r of (rows ?? []) as { id: string; value_plan: { later?: { at?: string | null; until?: string | null } | null } | null }[]) {
      const l = r.value_plan?.later;
      if (l?.at && (!l.until || t(`${l.until}T23:59:59Z`) > now.getTime())) laterAt.set(r.id, t(l.at));
    }
  }
  const held = (c: Call) => {
    const at = c.contactId ? laterAt.get(c.contactId) : undefined;
    if (at === undefined) return false;
    if (c.bookedAt && t(c.bookedAt) > at) return false; // booked again after Later: the call is on
    notes.push(`${c.name}: in Later since ${new Date(at).toISOString().slice(0, 10)}, no reminders for the call ${c.start.slice(0, 16)}`);
    return true;
  };
  const seen = new Set<string>();
  return calls.filter((c) => !held(c)).filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true))).sort((x, y) => t(x.start) - t(y.start));
}

// ── GET /api/reminders/due ──────────────────────────────────────────────────────────────────────────────────────────
/** What the sender sends now. A log that can't be read throws: nothing goes, rather than everything again. */
export async function remindersDue(now = new Date()): Promise<{ due: DueReminder[]; notes: string[] }> {
  const notes: string[] = [];
  const calls = await upcomingCalls(now, notes);
  const log = await readReminderLog(now);
  return { due: dueReminders(calls, log, now), notes };
}

// ── the tick ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** scripts/sender/alert.mts, loaded when it runs and never bundled (lib/ does not import scripts/): Node runs the .mts itself, tsx does too. */
export async function loadAlert(): Promise<Push> {
  const here = path.join(process.cwd(), "scripts", "sender", "alert.mts");
  const file = fs.existsSync(here) ? here : path.join(ROOT, "scripts", "sender", "alert.mts");
  const mod = (await import(/* webpackIgnore: true */ pathToFileURL(file).href)) as { alert?: Push };
  if (typeof mod.alert !== "function") throw new Error(`${file} has no alert()`);
  return mod.alert;
}

/** One line for one of Adam's pushes, for logs and the dry run. */
export function describe(r: Reminder): string {
  const who = `${r.call.name} (${r.call.label}, ${baliWhen(t(r.call.start))} Bali)`;
  return `push Adam ${KIND_LABEL[r.kind]} · ${who}: "${r.push.title}" | ${r.push.body}${r.push.url ? ` → ${r.push.url}` : ""}${r.covers?.length ? ` (settles ${r.covers.map((k) => KIND_LABEL[k.split("|").pop() as ReminderKind]).join(", ")})` : ""}`;
}

export interface RunResult {
  calls: Call[];
  /** Adam's pushes due now */
  due: Reminder[];
  done: string[];
  notes: string[];
  errors: string[];
  /** the prospect's reminders, every channel, where each stands (empty when the log couldn't be read) */
  prospect: ProspectReminder[];
}

/**
 * The 5-minute tick: Adam's pushes, then a push for any reminder to the prospect that failed or never went out (the Mac's sender sends the
 * reminders themselves, from GET /api/reminders/due). dry: works out what is due, pushes and writes nothing.
 * Every push is recorded before it goes; a failure after that is a missed push, never a second one.
 */
export async function runReminders(opts: { dry: boolean; now?: Date; push?: Push; log?: (line: string) => void }): Promise<RunResult> {
  const now = opts.now ?? new Date();
  const log = opts.log ?? ((line: string) => console.log(`[call-reminders] ${line}`));
  const notes: string[] = [], errors: string[] = [], done: string[] = [];
  const calls = await upcomingCalls(now, notes);
  const readLog = () => readReminderLog(now).catch((e) => { notes.push(errText(e)); return null; });
  if (opts.dry) {
    const due = planReminders(calls, readSentState(), now);
    for (const r of due) log(`DRY ${describe(r)}`);
    const rlog = await readLog();
    const prospect = rlog ? prospectSchedule(calls, rlog, now) : [];
    if (rlog) for (const a of reminderAlerts(prospect, rlog, now)) log(`DRY push Adam "${a.push.title}" | ${a.push.body}`);
    return { calls, due, done, notes, errors, prospect };
  }
  let prospect: ProspectReminder[] = [];
  const ran = await withLock(async () => {
    const sent = readSentState({ strict: true });
    const due = planReminders(calls, sent, now);
    let push = opts.push ?? null;
    const pusher = async () => (push ??= await loadAlert());
    for (const r of due) {
      const keys = [r.key, ...(r.covers ?? [])];
      if (keys.some((k) => sent[k])) continue;
      const at = new Date().toISOString();
      for (const k of keys) sent[k] = { at };
      writeSentState(sent); // BEFORE it goes out. If this throws, the run stops and nothing is pushed.
      try {
        await (await pusher())(r.push.title, r.push.body, { url: r.push.url ?? undefined, priority: r.push.priority, phoneBody: r.push.phoneBody });
        done.push(describe(r));
        log(describe(r));
      } catch (e) {
        errors.push(`${r.key}: ${errText(e)}`);
        log(`failed ${r.key}: ${errText(e)} (not retried)`);
      }
    }
    // the prospect's reminders the machine couldn't send: Adam's lane, once
    const rlog = await readLog();
    if (rlog) {
      prospect = prospectSchedule(calls, rlog, now);
      for (const a of reminderAlerts(prospect, rlog, now)) {
        try {
          await writeLog(a.keys.map((key) => ({ key, ok: true, why: "Adam was told" }))); // BEFORE the push: told once
          await (await pusher())(a.push.title, a.push.body, { url: a.push.url ?? undefined, priority: a.push.priority, phoneBody: a.push.phoneBody });
          done.push(`push Adam "${a.push.title}" | ${a.push.phoneBody}`);
          log(`push Adam "${a.push.title}" | ${a.push.phoneBody}`);
        } catch (e) {
          errors.push(`${a.keys.join(",")}: ${errText(e)}`);
          log(`failed ${a.keys.join(",")}: ${errText(e)}`);
        }
      }
    }
    return due;
  });
  if (ran === null) notes.push("another run holds the lock: skipped this tick");
  return { calls, due: ran ?? [], done, notes, errors, prospect };
}
