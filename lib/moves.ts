// Your moves (12 Nov 2026, plan v2 part 3). Adam: "the manual task of just pressing buttons, I can't do that, and that's what we're building here."
// The machine does the outreach; this is the one list of what only he does, at the top of Today and in the 08:00 and 20:00 reports, in this order:
//   loom     a yes (or the breakdown button) and no Loom on their page yet, oldest yes first
//   answer   a reply in his lane, with the draft ready when the Mac wrote one (Later, price, partnership, past the yes, anything not flagged for the machine)
//   follow   after the Loom (14 Nov 2026): a follow-up written and waiting on /looms/follow-up, or someone who watched the Loom, opened the calendar or
//            pressed the button again and has had nothing from him since (Robin Sandberg pressed again 12 Nov, Rhys Pryce watched it all 13 Nov:
//            neither was on any list). 14 Looms were out and 1 call was booked; the people between those two numbers are these.
//   checkin  a Later relationship whose day has come (their words from when they said later)
//   gift     a gift planned for someone in Later and not sent yet (Anders's stories)
//   call     a booked call in the next 7 days: prep for it (17 Nov 2026: 48 h hid Brandco on Monday and Tage's Thursday)
//   machine  anything the machine says it could not do (~/Library/Application Support/outreach/moves-machine.json, written by the operator)
// The builders are pure (tests/moves.test.ts replays them with rows in memory); loadMoves reads the database and the machine's file. The reports for
// 08:00 and 20:00 are at the end (GET /api/report). Nothing here sends anything.

import fs from "node:fs";
import path from "node:path";
import { db } from "@/lib/db";
import { fetchAllPages } from "@/lib/supabase";
import { HOME } from "@/lib/runtime";
import { lastSentOn, talkLists, type WaitingRow } from "@/lib/talk";
import { countOnly, talkChannelOf, talkLabel } from "@/lib/talk-shared";
import { askedIn, askedLine, isNotNow } from "@/lib/email-reply";
import { dayOf } from "@/lib/cadence";
import { checkinStopped, replyWords } from "@/lib/press-flow";
import { chatLinks } from "@/lib/send-links";

export type MoveKind = "loom" | "answer" | "follow" | "checkin" | "gift" | "call" | "machine";
export const MOVE_ORDER: MoveKind[] = ["loom", "answer", "follow", "checkin", "gift", "call", "machine"];
export const MOVE_LABEL: Record<MoveKind, string> = { loom: "Loom", answer: "Answer", follow: "Follow up", checkin: "Check in", gift: "Gift", call: "Call", machine: "Machine" };

export interface Move {
  kind: MoveKind;
  person_id: string | null;
  name: string;
  /** what to do, in plain words */
  title: string;
  /** their words, or the context, short */
  detail: string;
  /** since when it has waited (their yes, their reply, the check-in day, the gift planned), or when it is (a call) */
  due_at: string | null;
  /** the words ready to send, when there are any */
  text: string | null;
  /** where those words go: the record's channel (email, instagram_dm…) */
  channel: string | null;
  /** their card */
  href: string | null;
  /** answers: why it is his and not the machine's */
  why?: string | null;
  /** answers: everything they wrote, not cut short (detail is the short form for the reports) */
  said?: string | null;
  /** answers: the row on the record that is what they wrote (table messages), when it is one */
  inbound_id?: string | null;
  /** answers: the chat list showed only this many new messages, their words are not on the record (lib/talk-shared countOnly) */
  unread?: number | null;
  /** answers with hidden words: their chat, to open and read */
  chat?: string | null;
  /** the draft on the record these words are (an answer): what "Send it" approves */
  message_id?: string | null;
  /** the follow-up card these words are (table loom_followups) */
  card_id?: string | null;
  /** a follow-up he speaks himself: the words are what to say, the machine cannot send it (18 Nov 2026) */
  voice?: boolean;
  /** he pressed Send it: the machine is sending it through his browser (lib/talk approveSend) */
  queued?: boolean;
  /** when he pressed it */
  queued_at?: string | null;
}
export type MoveCounts = Record<MoveKind, number> & { total: number };
export interface MovesResult { items: Move[]; counts: MoveCounts; generated_at: string }

// ── the rows the builders read ───────────────────────────────────────────────────────────────────────────────────────────────

/** A card, with the value-plan fields Your moves reads (raw, not sanitized: a field the talk system adds is seen as it is). */
export interface MovePerson {
  id: string;
  full_name: string | null;
  first_name?: string | null;
  instagram_handle?: string | null;
  /** where their chats are: one click from an answer opens the conversation (20 Nov 2026, Adam: "open the platform from here with 1 click") */
  facebook_url?: string | null; linkedin_url?: string | null; email?: string | null; emails?: string[] | null; x_handle?: string | null; gmail_thread?: string | null;
  dream100?: boolean | null;
  tags?: string[] | null;
  relationship?: string | null;
  account?: { id?: string | null; kind?: string | null; status?: string | null } | null;
  /** the last thing that went to them, on any platform */
  last_outbound_at?: string | null;
  vp?: {
    status?: string | null; yes_at?: string | null; loom_id?: string | null; message_id?: string | null; page_sent_at?: string | null; booked_at?: string | null;
    /** how many follow-ups after the Loom have gone */
    page_fu_n?: number | null;
    pressed?: { at?: string | null; via?: string | null; button?: string | null } | null;
    reply?: { channel?: string | null; at?: string | null; snippet?: string | null; from?: string | null } | null;
    /** they handed him to someone else: the Loom and what follows are for that person */
    followups_to?: { name?: string | null; who?: string | null } | null;
    /** the last thing we had sent them where they wrote their yes: the question it answers (loadMovesInput fills it for the Looms owed) */
    reply_to?: string | null;
    reply_history?: { channel?: string | null; at?: string | null; snippet?: string | null }[] | null;
    later?: { at?: string | null; until?: string | null; said?: string | null; gifts?: { at?: string | null; what?: string | null; sent_at?: string | null }[] | null } | null;
    /** "adam" | "machine": who answers what they wrote, when the talk system puts it on the card */
    lane?: string | null;
    /** when he dropped them (status skipped) */
    skipped_at?: string | null;
    /** after the Loom: how much of it they watched (0-100), when they pressed play, when the calendar came into view, when the page was opened (by link) */
    loom_watched?: number | null; loom_played_at?: string | null; cal_seen_at?: string | null; value_opens?: Record<string, string | null> | null;
    followups_off?: { at?: string | null; why?: string | null; until?: string | null } | null;
  } | null;
}
/** The answer the Mac wrote (lib/worker/talk-jobs.ts), loosely: `lane` / `owner` is read when the talk system writes one ("adam" | "machine"). */
export interface TalkAnswerLike {
  situation?: string | null; todo?: string[] | null; status?: string | null; lane?: string | null; owner?: string | null;
  replies?: { id?: string | null; to?: string | null; channel?: string | null; body?: string | null; cc?: string | null; subject?: string | null }[] | null;
}
export interface TalkOrderRow { id: string; contact_id: string; status: string; created_at: string; blocked_reason: string | null; steps: { answer?: TalkAnswerLike | null; error?: string | null }[] | null }
export interface DraftRow { id: string; contact_id: string; channel: string; body: string | null; subject?: string | null; source?: string | null; created_at: string }
/** The "Get back in touch" reminder setLater leaves on the card (it stays when Later wakes on the day). */
export interface TouchRow { id: string; contact_id: string; label: string; due_at: string | null; status?: string | null }
export interface CallRow { id: string; name: string | null; contact_id: string | null; next_call_at: string; next_call_kind?: string | null; next_call_confirmed?: boolean | null; status?: string | null; has_prep?: boolean | null }
export interface MachineEntry { title: string; detail?: string | null; at?: string | null; person_id?: string | null; name?: string | null; href?: string | null; text?: string | null; channel?: string | null }
/** A follow-up after the Loom, written and waiting on /looms/follow-up (table loom_followups, status todo). */
export interface FollowCard { id: string; contact_id: string; stands: string | null; they_said?: string | null; body: string | null; subject?: string | null; channels?: string[] | null; created_at: string; name?: string | null; status?: string | null; sent_at?: string | null }
export interface MovesInput { waiting: WaitingRow[]; people: MovePerson[]; orders: TalkOrderRow[]; drafts: DraftRow[]; touches: TouchRow[]; calls: CallRow[]; machine: MachineEntry[]; follow?: FollowCard[] }

// ── small pure helpers ───────────────────────────────────────────────────────────────────────────────────────────────────────

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** A reply flagged for the machine that is still unanswered this long after it reached the record is his again. */
export const MACHINE_GRACE_H = 12;
const ms = (s: string | null | undefined) => (s ? Date.parse(s) : NaN);
const valid = (s: string | null | undefined): s is string => !!s && Number.isFinite(Date.parse(s));
const short = (s: string | null | undefined, n = 160) => {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const quoted = (s: string | null | undefined, n = 150) => (short(s, n) ? `“${short(s, n)}”` : "");
const firstOf = (p: MovePerson | undefined, name: string) => p?.first_name?.trim() || name.trim().split(/\s+/)[0] || name;
const cardHref = (id: string | null | undefined) => (id ? `/people/${id}` : null);
// "not-a-fit": he took them off himself (1 Dec 2026), nothing of theirs is his to answer again
const isOff = (p: MovePerson | undefined) => !!p && (p.vp?.status === "no" || (p.tags ?? []).some((t) => t === "test" || t === "rejected" || t === "not-a-fit"));
const platform = (channel: string | null | undefined) => talkLabel(talkChannelOf(channel));
const VIA_CH: Record<string, string> = { ig: "instagram", li: "linkedin", fb: "facebook", wa: "whatsapp", x: "x", em: "email", co: "other" };

/** "20 min", "5 h", "6 d": how long since. */
export function ago(from: string | null | undefined, now: Date): string {
  if (!valid(from)) return "";
  const m = Math.max(0, Math.round((now.getTime() - Date.parse(from)) / MIN));
  if (m < 60) return `${Math.max(1, m)} min`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h`;
  return `${Math.round(m / 1440)} d`;
}
/** "Fri 13 Nov 21:00": Adam's clock, Bali. */
export const baliWhen = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Makassar", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
  .format(Date.parse(iso)).replace(",", "");
/** "Thu 12 Nov", Bali. */
export const baliDay = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Makassar", weekday: "short", day: "numeric", month: "short" }).format(d);
/** A YYYY-MM-DD day as "11 Dec". */
const dayLabel = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/** Their yes is owed a Loom: a yes or the breakdown button, and no Loom on their page yet. */
export function owesLoom(p: MovePerson): boolean {
  const v = p.vp;
  if (!v || isOff(p) || v.loom_id) return false;
  const pressed = v.pressed?.button === "breakdown" && valid(v.pressed.at);
  return v.status === "yes" || v.status === "loom_owed" || (pressed && !["no", "skipped", "booked", "page_live"].includes(v.status ?? ""));
}
const yesAt = (p: MovePerson) => [p.vp?.yes_at, p.vp?.pressed?.button === "breakdown" ? p.vp.pressed.at : null, p.vp?.reply?.at].find(valid) ?? null;

// ── who answers: his lane or the machine's ───────────────────────────────────────────────────────────────────────────────────

// "What do you charge" (Folke Ward, 19 Nov 2026) was not a price question here, so the machine kept it
export const PRICE = /(?<![\p{L}\p{N}])(pris(et|er|erna)?|kostar|kostnad(en|er)?|kosta|vad tar (du|ni)|investering(en)?|budget(en)?|price|pricing|prices|cost|costs|how much|rates?|fee|fees|charge|charges|what do you charge)(?![\p{L}\p{N}])/iu;
export const PARTNER = /(?<![\p{L}\p{N}])(samarbet\p{L}*|partner\p{L}*|collab\p{L}*|affiliate|joint venture)(?![\p{L}\p{N}])/iu;
export const UPSET = /(?<![\p{L}\p{N}])(spam\p{L}*|scam|bluff|wtf|fuck\p{L}*|idiot\p{L}*|skräp|irriterande|annoying|harass\p{L}*|report(ing)? you|anmäl\p{L}*)(?![\p{L}\p{N}])/iu;
const BOOKED_DEAL = /call|booked|proposal|negotiat/i;

/**
 * Whose reply this is to answer (plan v2, the two lanes). His, whatever the machine says: someone who is not on the outreach list, a client, a booked call,
 * interested-but-later, a price, a partnership, someone upset. The machine's only when the talk system flagged it so (lane "machine" on the Mac's answer or
 * on the card), and only for MACHINE_GRACE_H hours: unanswered after that, it is his again. Nothing flagged = his (12 Nov 2026: when unsure, it is his).
 */
export function laneOf(w: Pick<WaitingRow, "body" | "at" | "recorded_at">, p: MovePerson | undefined, answer: TalkAnswerLike | null, now: Date): { lane: "adam" | "machine"; why: string } {
  const flag = answer?.lane ?? answer?.owner ?? p?.vp?.lane ?? null;
  const v = p?.vp;
  const body = w.body ?? "";
  if (flag === "adam") return { lane: "adam", why: "the machine handed it to you" };
  if (p && !p.dream100) return { lane: "adam", why: "your own contact" };
  if (p?.account?.kind === "client" || p?.relationship === "client" || p?.relationship === "partner") return { lane: "adam", why: "a client" };
  if (v?.status === "booked" || answer?.status === "booked" || (p?.account?.kind === "prospect" && BOOKED_DEAL.test(p.account.status ?? ""))) return { lane: "adam", why: "a call is booked" };
  if (PRICE.test(body)) return { lane: "adam", why: "a price question" };
  if (PARTNER.test(body)) return { lane: "adam", why: "about working together" };
  if (UPSET.test(body)) return { lane: "adam", why: "they sound upset" };
  // the writer flagged it for the machine (lib/worker/talk-jobs.ts): since 24 Nov 2026 that is every answer that is not a price, a deal, a
  // client or a promise only he can keep, "not now, later" included (his own words to Anders go out, and the card moves to Later)
  if (flag === "machine") {
    const since = valid(w.recorded_at) ? w.recorded_at : w.at;
    return now.getTime() - ms(since) > MACHINE_GRACE_H * HOUR
      ? { lane: "adam", why: `the machine left this one to you` }
      : { lane: "machine", why: "the machine answers it" };
  }
  if (v?.later || answer?.status === "later") return { lane: "adam", why: "interested, but later" };
  if (isNotNow(body)) return { lane: "adam", why: "not now, maybe later" };
  if (["yes", "loom_owed", "page_live"].includes(v?.status ?? "")) return { lane: "adam", why: "past the yes" };
  return { lane: "adam", why: "" };
}

/** The talk order about this reply: the one made for its message, or the newest one made after it reached the record. An older conversation's answer is not it. */
export function orderFor(orders: TalkOrderRow[], w: Pick<WaitingRow, "id" | "msg_id" | "recorded_at" | "at">): TalkOrderRow | null {
  const mine = orders.filter((o) => o.contact_id === w.id).sort((a, b) => ms(b.created_at) - ms(a.created_at));
  const byMsg = w.msg_id ? mine.find((o) => o.blocked_reason?.startsWith(`talk ${w.msg_id}`)) : null;
  const known = valid(w.recorded_at) ? w.recorded_at : w.at;
  const newest = mine.find((o) => ms(o.created_at) >= ms(known) - MIN) ?? null;
  // asked again later (the card's "ask", the health check's retry): the newest thinking wins over the first order for that message
  // (13 Nov 2026: Gustav Marsh's move kept the old title "asking the team to pass it to Gustav" over the new draft's words)
  return newest && (!byMsg || ms(newest.created_at) > ms(byMsg.created_at)) ? newest : byMsg ?? newest;
}

/** The prospect's call reminders are drafts on the card too (lib/call-reminders.ts): never an answer to what they wrote. */
const REMINDER = /påminnelse om vårt samtal|reminder about our call|vi ses om tio minuter|see you in ten minutes|länken till samtalet|the link for our call/i;

/** The words ready for this reply: the drafts the Mac's answer made (first one still a draft), else the newest draft written after their words reached the record. */
export function draftFor(w: Pick<WaitingRow, "id" | "recorded_at" | "at">, p: MovePerson | undefined, order: TalkOrderRow | null, drafts: DraftRow[]): DraftRow | null {
  const mine = drafts.filter((d) => d.contact_id === w.id && d.id !== p?.vp?.message_id && (d.body ?? "").trim() && !REMINDER.test(d.body ?? ""));
  const ids = (order?.steps?.[1]?.answer?.replies ?? []).map((r) => r.id).filter((x): x is string => !!x);
  for (const id of ids) { const d = mine.find((x) => x.id === id); if (d) return d; }
  const known = valid(w.recorded_at) ? w.recorded_at : w.at;
  return mine.filter((d) => ms(d.created_at) >= ms(known) - MIN).sort((a, b) => ms(b.created_at) - ms(a.created_at))[0] ?? null;
}

// ── the builders, one per kind ───────────────────────────────────────────────────────────────────────────────────────────────

const byDue = (a: Move, b: Move) => (valid(a.due_at) ? ms(a.due_at) : Infinity) - (valid(b.due_at) ? ms(b.due_at) : Infinity);

/** a. Looms to record: oldest yes first. */
export function loomMoves(people: MovePerson[]): Move[] {
  const out: Move[] = [];
  const seen = new Set<string>();
  for (const p of people) {
    if (seen.has(p.id) || !owesLoom(p)) continue;
    seen.add(p.id);
    const v = p.vp!;
    const name = p.full_name ?? "Someone";
    const pressed = v.pressed?.button === "breakdown" && valid(v.pressed.at) ? v.pressed : null;
    const r = v.reply?.snippet?.trim() ? v.reply : null;
    const via = pressed?.via ? VIA_CH[pressed.via] ?? null : null;
    // their yes next to the question it answered, so he sees the conversation and not a word (17 Nov 2026, Adam: "it can be yes on another
    // question"). A yes that did not answer the offer says so: the machine should not have put it here, and the hourly check moves it
    const to = r ? askedLine(v.reply_to) : null;
    const toOffer = !v.reply_to || askedIn(v.reply_to) === "offer";
    // sent on to someone else, and that person said yes: the card names who the Loom is for (23 Nov 2026, Daniel Nash → Viktor Hedlund)
    const forName = v.followups_to?.name?.trim() || null;
    const detail = r ? `${r.from ? `${r.from}: ` : ""}${quoted(replyWords(r.snippet))} on ${platform(r.channel)}${to ? `, answering “${to}”` : ""}${toOffer ? "" : " · check first: this may not be a yes to the breakdown"}`
      : pressed ? `Pressed "send me the breakdown"${via ? ` on the ${platform(via)} link` : ""}` : "Said yes";
    out.push({ kind: "loom", person_id: p.id, name, title: forName ? `Record the Loom for ${forName} (${name} handed over)` : `Record the Loom for ${firstOf(p, name)}`, detail, due_at: yesAt(p), text: null, channel: r?.channel || via ? talkChannelOf(r?.channel ?? via) : null, href: cardHref(p.id) });
  }
  return out.sort(byDue);
}

/** b. Replies only he answers, with the Mac's draft: longest wait first. Their yes itself is the Loom's move; what they wrote after it is an answer. */
export function answerMoves(waiting: WaitingRow[], people: Map<string, MovePerson>, orders: TalkOrderRow[], drafts: DraftRow[], now: Date): Move[] {
  const out: Move[] = [];
  for (const w of waiting) {
    const p = people.get(w.id);
    if (isOff(p)) continue;
    // he took them off the list after they wrote ("stop all messages and follow-ups to Isak", 13 Nov 2026): that was his answer. The card sat
    // on Today as "watch the whole clip" for four days after it. Only something they write AFTER that moment is his again
    // a drop by script stamps skipped_at, not followups_off (1 Dec 2026: Isak Ahl's "Ok kör" of 11 Nov sat on Today 4 days after Adam dropped him on 27 Nov)
    const droppedAt = p?.vp?.followups_off?.at ?? p?.vp?.skipped_at ?? null;
    if (p?.vp?.status === "skipped" && valid(droppedAt) && ms(w.at) <= ms(droppedAt)) continue;
    if (p && owesLoom(p) && !(ms(w.at) > ms(yesAt(p)) + MIN)) continue;
    const order = orderFor(orders, w);
    const answer = order?.status === "done" ? order.steps?.[1]?.answer ?? null : null;
    const draft = draftFor(w, p, order, drafts);
    let lane = laneOf(w, p, answer, now);
    // the machine looked at its own answer and would not send it (too long, a price, the wrong language: operator answersLane hands it back as "worker"):
    // his at once, not after the grace hours (14 Nov 2026: such a reply sat on no list for 12 h)
    if (lane.lane === "machine" && draft?.source === "worker") lane = { lane: "adam", why: "the machine would not send its own answer" };
    if (lane.lane === "machine") continue;
    const first = firstOf(p, w.name);
    const todo = answer?.todo?.find((t) => typeof t === "string" && t.trim())?.trim() ?? null;
    // the chat list gave a count, not words: the card says so and opens the chat, it never quotes the count as what they wrote
    const hidden = countOnly(w.body);
    const handle = (p?.instagram_handle ?? "").replace(/^@/, "").trim();
    const state = order?.status === "running" ? " · the draft is being written" : order?.status === "failed" ? " · the draft failed, ask again on the card" : "";
    out.push({
      kind: "answer", person_id: w.id, name: w.name,
      title: hidden ? `Read ${first}'s ${hidden} new messages on ${talkLabel(w.channel)}` : todo ? short(todo, 120) : `Answer ${first} on ${talkLabel(w.channel)}`,
      detail: hidden ? `${talkLabel(w.channel)} shows only the count until the chat is opened, so the machine has not read them${state}` : `${quoted(w.body) || "(no words caught)"}${state}`,
      due_at: w.at, text: draft?.body?.trim() || null, channel: draft?.channel ?? w.channel, href: cardHref(w.id), why: hidden ? "the machine can't read it" : lane.why || null,
      message_id: draft?.id ?? null, queued: draft?.source === "approved", queued_at: draft?.source === "approved" ? draft.created_at : null,
      said: hidden ? null : (w.body ?? "").trim().slice(0, 3000) || null,
      inbound_id: w.msg_id ?? null,
      unread: hidden, chat: hidden && w.channel === "instagram_dm" && handle ? `https://ig.me/m/${handle}` : chatOf(p, w.channel),
    });
  }
  return out.sort(byDue);
}

/** Their conversation on the platform they wrote on, one click away (email: the Gmail thread when the Mac found it). */
export function chatOf(p: MovePerson | undefined, channel: string | null | undefined): string | null {
  if (!p || !channel) return null;
  const ch = channel.replace(/_dm$/, "");
  if (!["instagram", "facebook", "linkedin", "email", "x"].includes(ch)) return null;
  try {
    return chatLinks({ ...p, value_plan: { gmail_thread: p.gmail_thread ?? null } })(ch as Parameters<ReturnType<typeof chatLinks>>[0], { subject: ch === "email" && p.gmail_thread ? "Re:" : null, body: null });
  } catch { return null; }
}

/** "Get back in touch: they said "…"" → their words. */
const saidIn = (label: string) => label.match(/they said "([\s\S]*)"\s*$/)?.[1]?.trim() || null;

/** How long they get to book by themselves after watching, before it is his move (Tage Vik booked 23 h after he watched). */
export const FOLLOW_GRACE_H = 24;
/** How long someone who wrote after the Loom may be quiet before a follow-up is written for them (the weekly check-in's own pace). */
export const QUIET_DAYS = 7;
const FOLLOW_HREF = "/looms/follow-up";
/**
 * b2. After the Loom. A follow-up that is written and waiting (one card on /looms/follow-up), then anyone with the Loom out who did something
 * (watched it, opened the calendar, pressed the button again) and has had nothing from him since, a day on. Not for people who are booked, off, or Later.
 */
export function followMoves(people: Map<string, MovePerson>, cards: FollowCard[], now: Date, drafts: DraftRow[] = []): Move[] {
  const out: Move[] = [];
  const carded = new Set<string>();
  for (const c of cards) {
    const p = people.get(c.contact_id);
    if (isOff(p) || carded.has(c.contact_id)) continue;
    carded.add(c.contact_id);
    // something went to them after this was written (he sent it from the chat, or the card was taken back after a send): not a move, so it can't go twice
    if (c.status !== "queued" && valid(p?.last_outbound_at) && ms(p!.last_outbound_at) > ms(c.created_at)) continue;
    const name = p?.full_name ?? c.name ?? "Someone";
    // a voice message (subject "voice"): Adam, 18 Nov 2026, on the people who opened the calendar and did not book: "a personal voice message would be
    // good … I need that in the today list, what I need to do, and a voice message that's crafted as well"
    out.push({ kind: "follow", person_id: c.contact_id, name, voice: c.subject === "voice", title: c.subject === "voice" ? `Voice message to ${firstOf(p, name)}` : `Follow up with ${firstOf(p, name)}`, detail: short(c.stands, 220), due_at: c.created_at, text: c.body?.trim() || null,
      channel: c.channels?.[0] ? talkChannelOf(c.channels[0]) : null, href: FOLLOW_HREF, card_id: c.id, queued: c.status === "queued", queued_at: c.status === "queued" ? c.sent_at ?? null : null });
  }
  for (const p of people.values()) {
    const v = p.vp;
    if (!v || carded.has(p.id) || isOff(p) || v.status !== "page_live" || valid(v.booked_at) || !valid(v.page_sent_at)) continue;
    if (v.later?.until && v.later.until >= dayOf(now)) continue;
    if (v.followups_off && (!v.followups_off.until || v.followups_off.until >= dayOf(now))) continue;
    const sent = ms(v.page_sent_at);
    // They wrote to him after the Loom, he answered, and a week has passed with nothing either way. The weekly check-in no longer goes to them
    // by itself (17 Nov 2026, his decision "checkin-after-reply"): one follow-up written from what they said comes here, for one press.
    // While their words still wait for his answer it is an Answer, not this.
    const theirs = [v.reply, ...(v.reply_history ?? [])].filter((h): h is NonNullable<typeof h> => valid(h?.at) && ms(h!.at) > sent).sort((a, b) => ms(b.at) - ms(a.at))[0];
    if (theirs && checkinStopped({ page_sent_at: v.page_sent_at, page_fu_n: v.page_fu_n, reply: v.reply, reply_history: v.reply_history })) {
      if (v.reply?.at && ms(v.reply.at) > sent) continue;
      const last = Math.max(ms(theirs.at), valid(p.last_outbound_at) ? ms(p.last_outbound_at) : 0);
      if (now.getTime() - last < QUIET_DAYS * DAY) continue;
      const name = p.full_name ?? "Someone", first = firstOf(p, name);
      const d = drafts.filter((x) => x.contact_id === p.id && x.id !== v.message_id && (x.body ?? "").trim() && ms(x.created_at) >= last).sort((a, b) => ms(b.created_at) - ms(a.created_at))[0] ?? null;
      out.push({ kind: "follow", person_id: p.id, name, title: `${first} went quiet after writing to you`,
        detail: `${first} wrote ${quoted(theirs.snippet, 110) || "to you"} (${baliWhen(theirs.at!)} Bali). Nothing either way for ${Math.floor((now.getTime() - last) / DAY)} days. No automatic check-in goes to ${first}: this one is written from what they said.`,
        due_at: new Date(last + QUIET_DAYS * DAY).toISOString(), text: d?.body?.trim() || null, channel: d?.channel ?? null, href: cardHref(p.id), message_id: d?.id ?? null,
        queued: d?.source === "approved", queued_at: d?.source === "approved" ? d.created_at : null });
      continue;
    }
    const opens = Object.values(v.value_opens ?? {}).filter(valid);
    const again = v.pressed && valid(v.pressed.at) && ms(v.pressed.at) > sent ? v.pressed.at! : null;
    const sig = [v.cal_seen_at, v.loom_played_at, ...opens, again].filter(valid).sort((a, b) => ms(b) - ms(a))[0];
    if (!sig || ms(sig) < sent - HOUR || now.getTime() - ms(sig) < FOLLOW_GRACE_H * HOUR) continue;
    if (valid(p.last_outbound_at) && ms(p.last_outbound_at) > ms(sig)) continue; // something went to them after it: the sequence has it
    const name = p.full_name ?? "Someone";
    const did = again && again === sig ? "pressed “send me the breakdown” again" : (v.loom_watched ?? 0) >= 90 ? `watched the whole Loom${valid(v.cal_seen_at) ? " and opened the calendar" : ""}` : valid(v.cal_seen_at) ? "opened the calendar" : valid(v.loom_played_at) ? "started the Loom" : "opened the page";
    // the follow-up the Mac wrote for this moment (the health check asks for one, lib/talk askNow): the words and the one press that sends them.
    // Not pressed: the follow-ups of the sequence carry on by themselves, so nobody waits on him (14 Nov 2026)
    const d = drafts.filter((x) => x.contact_id === p.id && x.id !== v.message_id && (x.body ?? "").trim() && ms(x.created_at) >= ms(sig) - MIN).sort((a, b) => ms(b.created_at) - ms(a.created_at))[0] ?? null;
    out.push({ kind: "follow", person_id: p.id, name, title: `${firstOf(p, name)} ${did}, no call booked`, detail: `${firstOf(p, name)} ${did} (${baliWhen(sig)} Bali). Nothing has gone to them since.`, due_at: sig,
      text: d?.body?.trim() || null, channel: d?.channel ?? null, href: cardHref(p.id), message_id: d?.id ?? null, queued: d?.source === "approved", queued_at: d?.source === "approved" ? d.created_at : null });
  }
  return out.sort(byDue);
}

/** c. Later relationships whose day has come (Bali): from Later itself, and from the reminder it left, which stays once the tick wakes Later on the day. */
export function checkinMoves(people: Map<string, MovePerson>, touches: TouchRow[], drafts: DraftRow[], now: Date): Move[] {
  const today = dayOf(now);
  const due = new Map<string, { until: string; due_at: string; said: string | null }>();
  for (const p of people.values()) {
    const l = p.vp?.later;
    if (isOff(p) || !l?.until || !/^\d{4}-\d{2}-\d{2}$/.test(l.until) || l.until > today) continue;
    due.set(p.id, { until: l.until, due_at: `${l.until}T01:00:00.000Z`, said: l.said ?? null });
  }
  for (const t of touches) {
    if (!valid(t.due_at) || dayOf(t.due_at) > today || due.has(t.contact_id) || isOff(people.get(t.contact_id))) continue;
    due.set(t.contact_id, { until: dayOf(t.due_at), due_at: t.due_at, said: saidIn(t.label) });
  }
  const out: Move[] = [];
  for (const [id, d] of due) {
    const p = people.get(id);
    const name = p?.full_name ?? "Someone";
    // a check-in the machine prepared: a draft from the last few days before the day (an old answer's leftover is not it)
    const from = Date.parse(`${d.until}T00:00:00+08:00`) - 3 * DAY;
    const draft = drafts.filter((x) => x.contact_id === id && x.id !== p?.vp?.message_id && (x.body ?? "").trim() && !REMINDER.test(x.body ?? "") && ms(x.created_at) >= from)
      .sort((a, b) => ms(b.created_at) - ms(a.created_at))[0] ?? null;
    const last = [p?.vp?.reply, ...(p?.vp?.reply_history ?? [])].filter((r) => valid(r?.at)).sort((a, b) => ms(b!.at) - ms(a!.at))[0];
    out.push({
      kind: "checkin", person_id: id, name, title: `Check in with ${firstOf(p, name)} (you said ${dayLabel(d.until)})`,
      detail: d.said ? `They said: ${quoted(d.said)}` : "Interested, but later", due_at: d.due_at,
      text: draft?.body?.trim() || null, channel: draft?.channel ?? (last?.channel ? talkChannelOf(last.channel) : null), href: cardHref(id),
    });
  }
  return out.sort(byDue);
}

/** d. Gifts planned for people in Later and not sent yet, oldest first. */
export function giftMoves(people: Map<string, MovePerson>): Move[] {
  const out: Move[] = [];
  for (const p of people.values()) {
    const l = p.vp?.later;
    if (isOff(p) || !l) continue;
    const name = p.full_name ?? "Someone";
    for (const g of l.gifts ?? []) {
      if (!g?.what?.trim() || g.sent_at) continue;
      out.push({ kind: "gift", person_id: p.id, name, title: `Send ${firstOf(p, name)} the gift`, detail: short(g.what, 220), due_at: valid(g.at) ? g.at : null, text: null, channel: null, href: cardHref(p.id) });
    }
  }
  return out.sort(byDue);
}

const CALL_DAYS = 7;
const CLOSED_DEAL = ["lost", "not_a_fit", "churned"];
const callLabel = (kind: string | null | undefined) => (kind === "sales" ? "Call 2" : kind === "discovery" ? "Call 1" : "Call");

/** e. Calls in the next 7 days (one that started in the last hour still counts): soonest first. */
export function callMoves(calls: CallRow[], people: Map<string, MovePerson>, now: Date): Move[] {
  const out: Move[] = [];
  const seen = new Set<string>();
  for (const c of calls) {
    const t = ms(c.next_call_at);
    if (!Number.isFinite(t) || t < now.getTime() - HOUR || t > now.getTime() + CALL_DAYS * 24 * HOUR || CLOSED_DEAL.includes(c.status ?? "")) continue;
    const key = `${c.contact_id ?? c.id}@${new Date(t).toISOString().slice(0, 16)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const p = c.contact_id ? people.get(c.contact_id) : undefined;
    const name = p?.full_name ?? c.name ?? "Someone";
    out.push({
      kind: "call", person_id: c.contact_id, name, title: `Prep for the call with ${name}, ${baliWhen(c.next_call_at)} Bali`,
      detail: `${callLabel(c.next_call_kind)}${c.next_call_confirmed === false ? ", not confirmed yet" : ""}. ${c.has_prep ? "The prep is on their card." : "The prep isn't written yet."}`,
      due_at: new Date(t).toISOString(), text: null, channel: null, href: c.contact_id ? cardHref(c.contact_id) : `/accounts/${c.id}`,
    });
  }
  return out.sort(byDue);
}

/** f. What the machine says it could not do, newest first. */
export function machineMoves(entries: MachineEntry[]): Move[] {
  return entries.filter((e) => e && typeof e.title === "string" && e.title.trim()).map((e) => ({
    kind: "machine" as const, person_id: e.person_id ?? null, name: e.name?.trim() || "The machine", title: short(e.title, 160), detail: short(e.detail, 300),
    due_at: valid(e.at) ? e.at : null, text: e.text?.trim() || null, channel: e.channel ?? null, href: e.href ?? cardHref(e.person_id),
  })).sort((a, b) => (valid(b.due_at) ? ms(b.due_at) : 0) - (valid(a.due_at) ? ms(a.due_at) : 0));
}

/** Every move, in the order he does them. Pure. */
export function buildMoves(input: MovesInput, now = new Date()): MovesResult {
  const people = new Map<string, MovePerson>();
  for (const p of input.people) if (!people.has(p.id)) people.set(p.id, p);
  const items = [
    ...loomMoves([...people.values()]),
    ...answerMoves(input.waiting, people, input.orders, input.drafts, now),
    ...followMoves(people, input.follow ?? [], now, input.drafts),
    ...checkinMoves(people, input.touches, input.drafts, now),
    ...giftMoves(people),
    ...callMoves(input.calls, people, now),
    ...machineMoves(input.machine),
  ];
  const counts = Object.fromEntries(MOVE_ORDER.map((k) => [k, items.filter((i) => i.kind === k).length])) as Record<MoveKind, number>;
  return { items, counts: { ...counts, total: items.length }, generated_at: now.toISOString() };
}

// ── reading it all (the database, the machine's file) ────────────────────────────────────────────────────────────────────────

export const MACHINE_FILE = path.join(HOME, "Library", "Application Support", "outreach", "moves-machine.json");
export const SENDER_LOG = path.join(HOME, "Library", "Logs", "outreach", "sender.jsonl");

/** The machine's own list of what it could not do: an array of { title, detail, at }. Missing or unreadable (always on the hosted hub) = nothing. */
export function readMachineFile(file = MACHINE_FILE): MachineEntry[] {
  try {
    if (!fs.existsSync(file)) return [];
    const j = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    const list = Array.isArray(j) ? j : Array.isArray((j as { items?: unknown })?.items) ? (j as { items: unknown[] }).items : [];
    return (list as MachineEntry[]).filter((e) => e && typeof e === "object" && typeof e.title === "string").slice(0, 100);
  } catch { return []; }
}

const PERSON_COLS = "id,full_name,first_name,instagram_handle,facebook_url,linkedin_url,email,emails,x_handle,gmail_thread:value_plan->>gmail_thread,dream100,tags,relationship,last_outbound_at,accounts(id,kind,status)," +
  "vp_status:value_plan->>status,yes_at:value_plan->>yes_at,loom_id:value_plan->>loom_id,message_id:value_plan->>message_id,page_sent_at:value_plan->>page_sent_at,page_fu_n:value_plan->page_fu_n," +
  "booked_at:value_plan->>booked_at,pressed:value_plan->pressed,reply:value_plan->reply,reply_history:value_plan->reply_history,later:value_plan->later,lane:value_plan->>lane," +
  "loom_watched:value_plan->loom_watched,loom_played_at:value_plan->>loom_played_at,cal_seen_at:value_plan->>cal_seen_at,value_opens:value_plan->value_opens,followups_off:value_plan->followups_off,followups_to:value_plan->followups_to,skipped_at:value_plan->>skipped_at";
type PersonRaw = {
  id: string; full_name: string | null; first_name: string | null; instagram_handle?: string | null; facebook_url?: string | null; linkedin_url?: string | null; email?: string | null; emails?: string[] | null; x_handle?: string | null; gmail_thread?: string | null; dream100: boolean | null; tags: string[] | null; relationship: string | null; last_outbound_at: string | null;
  accounts: { id: string; kind: string | null; status: string | null } | { id: string; kind: string | null; status: string | null }[] | null;
  vp_status: string | null;
} & Omit<NonNullable<MovePerson["vp"]>, "status">;
const toPerson = (r: PersonRaw): MovePerson => ({
  id: r.id, full_name: r.full_name, first_name: r.first_name, instagram_handle: r.instagram_handle ?? null, facebook_url: r.facebook_url ?? null, linkedin_url: r.linkedin_url ?? null, email: r.email ?? null, emails: r.emails ?? null, x_handle: r.x_handle ?? null, gmail_thread: r.gmail_thread ?? null, dream100: r.dream100, tags: r.tags, relationship: r.relationship, last_outbound_at: r.last_outbound_at,
  account: (Array.isArray(r.accounts) ? r.accounts[0] : r.accounts) ?? null,
  vp: { status: r.vp_status, yes_at: r.yes_at, loom_id: r.loom_id, message_id: r.message_id, page_sent_at: r.page_sent_at, page_fu_n: Number(r.page_fu_n) || 0, booked_at: r.booked_at, pressed: r.pressed, reply: r.reply, reply_history: r.reply_history, later: r.later, lane: r.lane,
    loom_watched: typeof r.loom_watched === "number" ? r.loom_watched : Number(r.loom_watched) || null, loom_played_at: r.loom_played_at, cal_seen_at: r.cal_seen_at, value_opens: r.value_opens, followups_off: r.followups_off, followups_to: r.followups_to, skipped_at: r.skipped_at },
});

async function peopleById(ids: string[]): Promise<MovePerson[]> {
  const out: MovePerson[] = [];
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await db.from("contacts").select(PERSON_COLS).in("id", ids.slice(i, i + 150));
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as unknown as PersonRaw[]).map(toPerson));
  }
  return out;
}

/** Everything the builders need, read in one go. Read-only. */
/** outreach_events.event for the copy of the machine's list the operator keeps in the database, so the hosted hub shows it too. */
export const MACHINE_EVENT = "machine_moves";
/**
 * The machine's list: its own file on the Mac, else the newest copy the operator wrote to the database (13 Nov 2026: the hosted hub, where
 * Adam looks, never showed "25 videos wait for your look" or a logged-out platform, because the file only exists on the Mac).
 */
export async function machineEntries(): Promise<MachineEntry[]> {
  const local = readMachineFile();
  if (local.length || fs.existsSync(MACHINE_FILE)) return local;
  try {
    const { data } = await db.from("outreach_events").select("meta,at").eq("event", MACHINE_EVENT).order("at", { ascending: false }).limit(1);
    const items = ((data ?? [])[0] as { meta?: { items?: unknown } } | undefined)?.meta?.items;
    return Array.isArray(items) ? (items as MachineEntry[]).filter((e) => e && typeof e === "object" && typeof e.title === "string").slice(0, 100) : [];
  } catch { return []; }
}

export async function loadMovesInput(now = new Date()): Promise<MovesInput> {
  const today = dayOf(now);
  const endOfToday = new Date(`${today}T23:59:59.999+08:00`).toISOString();
  const [talk, yes, pressed, later, touches, calls, live, cards] = await Promise.all([
    talkLists(),
    db.from("contacts").select(PERSON_COLS).eq("dream100", true).in("value_plan->>status", ["yes", "loom_owed"]).limit(500),
    db.from("contacts").select(PERSON_COLS).eq("dream100", true).not("value_plan->pressed->>at", "is", null).is("value_plan->>loom_id", null).limit(500),
    db.from("contacts").select(PERSON_COLS).not("value_plan->later->>until", "is", null).limit(500),
    db.from("touches").select("id,contact_id,label,due_at,status").eq("sequence_key", "manual").ilike("label", "Get back in touch%").in("status", ["pending", "claimed"])
      .lte("due_at", endOfToday).limit(300),
    db.from("accounts").select("id,name,contact_id,status,next_call_at,next_call_kind,next_call_confirmed,call_prep")
      .gte("next_call_at", new Date(now.getTime() - HOUR).toISOString()).lte("next_call_at", new Date(now.getTime() + CALL_DAYS * 24 * HOUR).toISOString()).order("next_call_at").limit(50),
    db.from("contacts").select(PERSON_COLS).eq("dream100", true).eq("value_plan->>status", "page_live").limit(500),
    db.from("loom_followups").select("id,contact_id,stands,they_said,body,subject,channels,created_at,status,sent_at,contacts(full_name)").in("status", ["todo", "queued"]).order("created_at").limit(200),
  ]);
  for (const r of [yes, pressed, later, touches, calls, live, cards]) if (r.error) throw new Error(r.error.message);
  const people = new Map<string, MovePerson>();
  for (const r of [...(yes.data ?? []), ...(pressed.data ?? []), ...(later.data ?? []), ...(live.data ?? [])] as unknown as PersonRaw[]) people.set(r.id, toPerson(r));
  const follow = ((cards.data ?? []) as unknown as (FollowCard & { contacts?: { full_name?: string | null } | null })[]).map(({ contacts, ...c }) => ({ ...c, name: contacts?.full_name ?? null }));
  const touchRows = (touches.data ?? []) as TouchRow[];
  const callRows = ((calls.data ?? []) as (Omit<CallRow, "has_prep"> & { call_prep: unknown })[]).map(({ call_prep, ...c }) => ({ ...c, has_prep: call_prep != null }));
  const missing = [...new Set([...talk.waiting.map((w) => w.id), ...touchRows.map((t) => t.contact_id), ...callRows.map((c) => c.contact_id).filter((x): x is string => !!x)])]
    .filter((id) => !people.has(id));
  for (const p of await peopleById(missing)) people.set(p.id, p);
  // each written yes with the question it answered: the last thing we had sent them there before it (a handful of people at most)
  for (const p of people.values()) {
    const r = p.vp?.reply;
    if (!p.vp || !["yes", "loom_owed"].includes(p.vp.status ?? "") || p.vp.loom_id || !r?.at || !r.channel) continue;
    p.vp.reply_to = await lastSentOn(p.id, r.channel, r.at).catch(() => null);
  }

  // the Mac's answers and the drafts on the cards: for the replies waiting and the check-ins due
  // also everyone after the Loom: a follow-up the Mac wrote for a hot moment is a draft on their card (followMoves)
  const askIds = [...new Set([...talk.waiting.map((w) => w.id), ...touchRows.map((t) => t.contact_id), ...[...people.values()].filter((p) => p.vp?.later?.until || p.vp?.status === "page_live").map((p) => p.id)])];
  const orders: TalkOrderRow[] = [], drafts: DraftRow[] = [];
  const since = new Date(now.getTime() - 60 * DAY).toISOString();
  for (let i = 0; i < askIds.length; i += 150) {
    const chunk = askIds.slice(i, i + 150);
    const [o, d] = await Promise.all([
      fetchAllPages<TalkOrderRow>((from, to) => db.from("work_orders").select("id,contact_id,status,created_at,blocked_reason,steps").in("contact_id", chunk)
        .like("title", "What to answer %").gte("created_at", since).order("created_at", { ascending: false }).range(from, to), { max: 2000 }),
      fetchAllPages<DraftRow>((from, to) => db.from("messages").select("id,contact_id,channel,body,subject,source,created_at").in("contact_id", chunk)
        .eq("direction", "outbound").eq("status", "draft").gte("created_at", since).order("created_at", { ascending: false }).range(from, to), { max: 2000 }),
    ]);
    orders.push(...o);
    drafts.push(...d);
  }
  return { waiting: talk.waiting, people: [...people.values()], orders, drafts, touches: touchRows, calls: callRows, machine: await machineEntries(), follow };
}

/** GET /api/moves. */
export async function loadMoves(now = new Date()): Promise<MovesResult> {
  return buildMoves(await loadMovesInput(now), now);
}

// ── the reports: 08:00 (today's moves) and 20:00 (what the machine did) ──────────────────────────────────────────────────────

export interface Report { title: string; lines: string[]; push: string; moves_count: number }

const PUSH_MAX = 180;
const clip = (s: string, n = PUSH_MAX) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const KIND_COUNT: Record<MoveKind, [string, string]> = {
  loom: ["Loom", "Looms"], answer: ["answer", "answers"], follow: ["follow-up", "follow-ups"], checkin: ["check-in", "check-ins"], gift: ["gift", "gifts"], call: ["call to prep", "calls to prep"], machine: ["machine problem", "machine problems"],
};

/** One plain line per move, for the reports and the start of a chat. */
export function moveLine(m: Move, now: Date): string {
  const wait = m.kind === "loom" || m.kind === "answer" || m.kind === "follow" ? ago(m.due_at, now) : m.kind === "checkin" ? (valid(m.due_at) && dayOf(m.due_at) < dayOf(now) ? `due since ${dayLabel(dayOf(m.due_at))}` : "due today") : "";
  const first = m.name.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  const who = m.kind === "machine" || (first && m.title.toLowerCase().includes(first)) ? "" : `${m.name}: `;
  const tail = m.kind === "machine" && m.detail ? `: ${m.detail}` : "";
  return `${who}${m.title}${tail}${wait ? ` (${m.kind === "checkin" ? wait : `waiting ${wait}`})` : ""}${m.text ? ". The words are ready." : ""}`;
}

/** What the moves add up to, "2 Looms, 3 answers, 1 call to prep". */
export function movesSummary(c: MoveCounts): string {
  return MOVE_ORDER.filter((k) => c[k] > 0).map((k) => `${c[k]} ${c[k] === 1 ? KIND_COUNT[k][0] : KIND_COUNT[k][1]}`).join(", ");
}

/** 08:00: today's moves, a line each. */
export function morningReport(m: MovesResult, now = new Date(), score: string[] = []): Report {
  const n = m.items.length;
  const lines = [...(n ? [`${plural(n, "move")} for you today: ${movesSummary(m.counts)}.`, ...m.items.map((i) => moveLine(i, now))] : ["Nothing for you right now."]), ...score];
  const first = m.items[0];
  const push = n ? clip(`${plural(n, "move")}: ${movesSummary(m.counts)}.${first ? ` First: ${moveLine(first, now)}` : ""}`) : "Nothing for you right now.";
  return { title: `Your moves, ${baliDay(now)}`, lines, push, moves_count: n };
}

// ── the scoreboard (14 Nov 2026): the funnel from the cards themselves, a line a market, in the 08:00 report ───────────────────────────────
// Adam: "we've had two people say yes to Looms and basically nothing more". The count showed why: by 14 Nov Swedish had 44 messaged and 14 yes, English 72
// messaged and 2 yes, and since the machine took over the sending (11 Nov) 59 of its 61 first messages were English, with 4 Swedes left to send to.
// No report said so. These lines do, every morning, so the mix and the stock are seen the day they go wrong.

/** A card's funnel facts, as the scoreboard reads them. */
export interface ScoreCard { market: string | null; status: string | null; yes_at?: string | null; page_sent_at?: string | null; booked_at?: string | null; clip_note?: string | null; done?: Record<string, { at?: string | null; skipped?: boolean | null } | null> | null }
export interface MarketScore { market: string; messaged: number; yes: number; looms_out: number; booked: number; week_messaged: number; left: number; held: number }

/** Messaged = a first message on any platform. Left = made and clean, not messaged yet; held = made, waiting for his look at the clip. Pure. */
export function scoreOf(cards: ScoreCard[], now = new Date()): MarketScore[] {
  const out = new Map<string, MarketScore>();
  const weekAgo = now.getTime() - 7 * DAY;
  for (const c of cards) {
    const m = c.market === "en" ? "en" : "sv";
    const s = out.get(m) ?? { market: m, messaged: 0, yes: 0, looms_out: 0, booked: 0, week_messaged: 0, left: 0, held: 0 };
    out.set(m, s);
    const firsts = Object.entries(c.done ?? {}).filter(([k, v]) => k.startsWith("0:") && v && !v.skipped && valid(v.at)).map(([, v]) => ms(v!.at));
    if (firsts.length) {
      s.messaged++;
      if (Math.min(...firsts) >= weekAgo) s.week_messaged++;
      if (valid(c.yes_at)) s.yes++;
      if (valid(c.page_sent_at)) s.looms_out++;
      if (c.status === "booked" || valid(c.booked_at)) s.booked++;
    } else if (["ready", "approved"].includes(c.status ?? "")) { if (c.clip_note) s.held++; else s.left++; }
  }
  return [...out.values()].sort((a, b) => (a.market === "sv" ? -1 : 1) - (b.market === "sv" ? -1 : 1));
}

/** "Swedish: 44 messaged (1 this week), 14 yes, 12 Looms out, 1 call booked. 4 left to send to." */
export function scoreLines(scores: MarketScore[]): string[] {
  return scores.filter((s) => s.messaged + s.left + s.held > 0).map((s) =>
    `${s.market === "en" ? "English" : "Swedish"}: ${s.messaged} messaged (${s.week_messaged} this week), ${s.yes} yes, ${plural(s.looms_out, "Loom")} out, ${plural(s.booked, "call")} booked. ${s.left} left to send to${s.held ? `, ${s.held} more wait for your look` : ""}.`);
}

export async function loadScore(now = new Date()): Promise<MarketScore[]> {
  const { data, error } = await db.from("contacts")
    .select("market,full_name,tags,status:value_plan->>status,yes_at:value_plan->>yes_at,page_sent_at:value_plan->>page_sent_at,booked_at:value_plan->>booked_at,clip_note:value_plan->>clip_note,done:value_plan->cadence->done")
    .eq("dream100", true).limit(3000);
  if (error) throw new Error(error.message);
  const rows = ((data ?? []) as unknown as (ScoreCard & { full_name: string | null; tags: string[] | null })[]).filter((r) => !(r.tags ?? []).includes("test") && !/\btest\b/i.test(r.full_name ?? ""));
  return scoreOf(rows, now);
}

/** The 20:00 report's facts about today (Bali), besides the moves. */
export interface EveningFacts {
  /** sent per platform (the machine's platform names: email, instagram…), from the send record on the cards */
  sent: Record<string, number>;
  /** what didn't go out, from the sender's log when it can be read (on the Mac), counted by reason */
  notSent: { ch: string; why: string; n: number }[] | null;
  replies: { id: string; name: string; channel: string; at: string; state: "answered" | "waiting" | "loom" }[];
  booked: string[];
  /** what the machine answered today without his press, with the words (24 Nov 2026: he reads them here, after, instead of pressing each) */
  machineAnswers?: { name: string; channel: string; body: string }[];
}

const CH_WORD: Record<string, [string, string]> = {
  email: ["email", "emails"], instagram: ["on Instagram", "on Instagram"], facebook: ["on Facebook", "on Facebook"], linkedin: ["on LinkedIn", "on LinkedIn"],
  whatsapp: ["on WhatsApp", "on WhatsApp"], x: ["on X", "on X"], other: ["in a community", "in communities"],
};
const CH_LABEL_PLAIN: Record<string, string> = { email: "email", instagram: "Instagram", facebook: "Facebook", linkedin: "LinkedIn", whatsapp: "WhatsApp", x: "X", other: "a community" };
const sentWords = (sent: Record<string, number>) => Object.entries(sent).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])
  .map(([ch, n]) => `${n} ${(CH_WORD[ch] ?? [`on ${ch}`, `on ${ch}`])[n === 1 ? 0 : 1]}`);

/** 20:00: what the machine did today, in plain words, and what is still his. */
export function eveningReport(f: EveningFacts, m: MovesResult, now = new Date()): Report {
  const total = Object.values(f.sent).reduce((a, b) => a + b, 0);
  const lines: string[] = [];
  lines.push(total ? `Sent today: ${sentWords(f.sent).join(", ")}. ${total} in all.` : "Nothing went out today.");
  if (f.notSent?.length) lines.push(`Didn't go out: ${f.notSent.slice(0, 5).map((x) => `${x.n} on ${CH_LABEL_PLAIN[x.ch] ?? x.ch} (${x.why})`).join(", ")}.`);
  const waiting = f.replies.filter((r) => r.state === "waiting").length;
  if (!f.replies.length) lines.push("No replies today.");
  else {
    lines.push(`${plural(f.replies.length, "reply", "replies")} today${waiting ? `, ${waiting} still waiting for you` : ", all answered"}.`);
    for (const r of f.replies) lines.push(`${r.name} on ${talkLabel(r.channel)}: ${r.state === "answered" ? "answered" : r.state === "loom" ? "said yes, the Loom is owed" : "waiting for your answer"}.`);
  }
  if (f.machineAnswers?.length) {
    lines.push(`The machine answered ${plural(f.machineAnswers.length, "person", "people")} for you today. Tell me if any of these words are off:`);
    for (const a of f.machineAnswers) lines.push(`${a.name} on ${talkLabel(a.channel)}: ${quoted(a.body, 260)}`);
  }
  lines.push(f.booked.length ? `Calls booked today: ${f.booked.join(", ")}.` : "No calls booked today.");
  lines.push(m.items.length ? `Still open for you: ${plural(m.items.length, "move")} (${movesSummary(m.counts)}).` : "Nothing open for you.");
  for (const i of m.items) lines.push(moveLine(i, now));
  const push = clip(`Today: ${total} sent · ${plural(f.replies.length, "reply", "replies")}${waiting ? ` (${waiting} waiting)` : ""} · ${plural(f.booked.length, "call")} booked · ${plural(m.items.length, "move")} open`);
  return { title: `What the machine did today, ${baliDay(now)}`, lines, push, moves_count: m.items.length };
}

/** Every send the machine recorded on the cards today (cadence.done: first messages, follow-ups, the page and the after-Loom ones), per platform. Pure. */
export function sentToday(cards: { done?: Record<string, { at?: string | null; skipped?: boolean | null } | null> | null }[], now: Date): Record<string, number> {
  const today = dayOf(now), out: Record<string, number> = {};
  for (const c of cards) for (const [k, d] of Object.entries(c.done ?? {})) {
    if (!d || d.skipped || !valid(d.at) || dayOf(d.at) !== today) continue;
    const ch = k.split(":")[1];
    if (ch) out[ch] = (out[ch] ?? 0) + 1;
  }
  return out;
}

/** The sender's log lines that mean "this one did not go out" (a retry on the way is not one), counted by plain reason. Pure. */
export function notSentToday(lines: string[], now: Date): { ch: string; why: string; n: number }[] {
  const today = dayOf(now), count = new Map<string, { ch: string; why: string; n: number }>();
  for (const l of lines) {
    let j: { at?: string; ch?: string | null; result?: string };
    try { j = JSON.parse(l); } catch { continue; }
    if (!j?.at || !j.ch || !j.result || !valid(j.at) || dayOf(j.at) !== today) continue;
    const r = j.result;
    const why = /^blocked: they wrote last/.test(r) ? "they wrote last, so nothing was sent"
      : /^blocked: a follow-up, but our first message/.test(r) ? "our first message isn't in that chat"
      : /^blocked: the open conversation is/.test(r) ? "the chat that opened was someone else's"
      : /^blocked: no Facebook link/.test(r) ? "no Facebook link that opens a chat"
      : /^blocked: no chat box|^no box$/.test(r) ? "no chat box"
      : /^not connected on LinkedIn/.test(r) ? "not connected yet"
      : /^stopped/.test(r) ? "stopped"
      : /^wrong recipient/.test(r) ? "wrong person, stopped"
      : /^blocked: /.test(r) ? r.replace(/^blocked: /, "").slice(0, 60)
      : null;
    if (!why) continue;
    const key = `${j.ch}|${why}`;
    const e = count.get(key) ?? { ch: j.ch, why, n: 0 };
    e.n++;
    count.set(key, e);
  }
  return [...count.values()].sort((a, b) => b.n - a.n);
}

/** The last ~2 MB of the sender's log, as lines. Null when it can't be read (the hosted hub). */
function senderLogLines(file = SENDER_LOG): string[] | null {
  try {
    if (!fs.existsSync(file)) return null;
    const size = fs.statSync(file).size, take = Math.min(size, 2_000_000);
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(take);
      fs.readSync(fd, buf, 0, take, size - take);
      const lines = buf.toString("utf8").split("\n");
      return (size > take ? lines.slice(1) : lines).filter(Boolean);
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}

/** Today's facts for the 20:00 report: the sends on the cards, the sender's log, the replies that reached the record (and whether they're answered), the bookings. */
export async function loadEveningFacts(waiting: WaitingRow[], moves: MovesResult, now = new Date()): Promise<EveningFacts> {
  const today = dayOf(now);
  const start = new Date(`${today}T00:00:00+08:00`).toISOString();
  const [cards, inbound, replied, booked, notes] = await Promise.all([
    fetchAllPages<{ id: string; done: Record<string, { at?: string; skipped?: boolean }> | null }>((from, to) => db.from("contacts").select("id,done:value_plan->cadence->done").eq("dream100", true).range(from, to)),
    fetchAllPages<{ contact_id: string; channel: string; occurred_at: string | null; created_at: string }>((from, to) => db.from("messages").select("contact_id,channel,occurred_at,created_at")
      .eq("direction", "inbound").gte("created_at", start).range(from, to), { max: 2000 }),
    db.from("contacts").select("id,full_name,tags,reply:value_plan->reply,reply_history:value_plan->reply_history").eq("dream100", true).or(`value_plan->reply->>at.gte.${start},value_plan->>answered_at.gte.${start}`).limit(500),
    db.from("contacts").select("id,full_name").gte("value_plan->>booked_at", start).limit(100),
    db.from("messages").select("contact_id").eq("direction", "note").gte("created_at", start).ilike("body", "Booked a call%").limit(100),
  ]);
  for (const r of [replied, booked, notes]) if (r.error) throw new Error(r.error.message);
  const waitingAt = new Map(waiting.map((w) => [w.id, w.at]));
  const looms = new Set(moves.items.filter((i) => i.kind === "loom").map((i) => i.person_id));
  // their newest words today, per person: on the record, or caught on the card (a yes by DM)
  const theirs = new Map<string, { channel: string; at: string }>();
  const take = (id: string, channel: string, at: string) => { const e = theirs.get(id); if (!e || ms(at) > ms(e.at)) theirs.set(id, { channel, at }); };
  for (const m of inbound) take(m.contact_id, m.channel, m.occurred_at ?? m.created_at);
  const names = new Map<string, string>();
  for (const c of (replied.data ?? []) as { id: string; full_name: string | null; tags: string[] | null; reply: { channel?: string; at?: string } | null; reply_history: { channel?: string; at?: string }[] | null }[]) {
    if ((c.tags ?? []).includes("test")) continue;
    names.set(c.id, c.full_name ?? "Someone");
    for (const r of [c.reply, ...(c.reply_history ?? [])]) if (r?.at && valid(r.at) && dayOf(r.at) === today) take(c.id, talkChannelOf(r.channel), r.at);
  }
  const unnamed = [...theirs.keys()].filter((id) => !names.has(id));
  for (let i = 0; i < unnamed.length; i += 150) {
    const { data } = await db.from("contacts").select("id,full_name,tags").in("id", unnamed.slice(i, i + 150));
    for (const c of (data ?? []) as { id: string; full_name: string | null; tags: string[] | null }[]) if (!(c.tags ?? []).includes("test")) names.set(c.id, c.full_name ?? "Someone");
  }
  const replies = [...theirs.entries()].filter(([id]) => names.has(id)).map(([id, r]) => {
    const w = waitingAt.get(id);
    const state: EveningFacts["replies"][number]["state"] = looms.has(id) ? "loom" : w && ms(w) >= ms(r.at) - MIN ? "waiting" : "answered";
    return { id, name: names.get(id)!, channel: r.channel, at: r.at, state };
  }).sort((a, b) => ms(a.at) - ms(b.at));
  const bookedIds = new Set([...((booked.data ?? []) as { id: string }[]).map((b) => b.id), ...((notes.data ?? []) as { contact_id: string }[]).map((n) => n.contact_id)]);
  const bookedNames = await (async () => {
    const ids = [...bookedIds];
    if (!ids.length) return [];
    const { data } = await db.from("contacts").select("id,full_name,tags").in("id", ids);
    return ((data ?? []) as { full_name: string | null; tags: string[] | null }[]).filter((c) => !(c.tags ?? []).includes("test")).map((c) => c.full_name ?? "Someone");
  })();
  const log = senderLogLines();
  const { data: ev } = await db.from("outreach_events").select("meta,at").eq("event", "machine_answer").gte("at", start).order("at").limit(100);
  const machineAnswers = ((ev ?? []) as { meta?: { name?: string | null; channel?: string | null; body?: string | null } | null }[])
    .map((e) => ({ name: e.meta?.name ?? "Someone", channel: e.meta?.channel ?? "", body: e.meta?.body ?? "" })).filter((a) => a.body.trim());
  return { sent: sentToday(cards, now), notSent: log ? notSentToday(log, now) : null, replies, booked: bookedNames, machineAnswers };
}

/** GET /api/report?kind=morning|evening. */
export async function loadReport(kind: "morning" | "evening", now = new Date()): Promise<Report> {
  const input = await loadMovesInput(now);
  const moves = buildMoves(input, now);
  if (kind === "morning") return morningReport(moves, now, scoreLines(await loadScore().catch(() => [])));
  return eveningReport(await loadEveningFacts(input.waiting, moves, now), moves, now);
}
