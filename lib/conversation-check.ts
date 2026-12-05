/**
 * The whole conversation, read before anything goes out (Adam, 18 Nov 2026: "You need to keep track of the conversations, what has been said
 * and so on, take everything into consideration, because that's the thing you do wrong mostly overall. Just replying to a message on what
 * seems best only for that message and not what has been said before. So create something that … puts everything into consideration when
 * we craft a message before it goes out, … shows that we have put research into it, we remember the conversations we've had, and also
 * send the next message that is going to get us closer to the sale.")
 *
 * What went wrong that day: a voice message to Robin Pryce answered "what do you do", which Adam had already answered on 11 Nov; a
 * WhatsApp voice memo was planned for Hugo Nash, who had only ever written by email; Robin got the same Instagram follow-up twice
 * on 14 Nov. Each message was written from the last line, not the conversation.
 *
 * `conversationRecord` is every message both ways on every platform, his notes, opens and calls, oldest first, plus where they talk.
 * `checkBeforeSend` gives a message and that record to the model and gets back: send, rewrite (with the better words) or hold, and why.
 * The sender runs it before every message to someone who already has a conversation; the reply writer and anything that drafts words
 * for Adam use the record too. Runs on the Mac only (claude -p).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { db } from "@/lib/db";
import { getPersonTimeline } from "@/lib/person-timeline";
import { runClaude, extractJson } from "@/lib/claude";

export interface Record_ { name: string; lang: "sv" | "en"; text: string; platforms: { wrote: string[]; we_used: string[]; last_theirs: string | null }; stage: string; turns: number }
export interface Check { verdict: "send" | "rewrite" | "hold"; problems: string[]; words: string | null; next_step: string; at: string }

const PLATFORM = (c: string | null | undefined) => String(c ?? "").replace(/_dm$/, "").replace(/^note$/, "") || "other";
const day = (s: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Stockholm", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(Date.parse(s));

/** Everything that has passed between Adam and this person, oldest first, as plain lines. */
export async function conversationRecord(contactId: string): Promise<Record_ | null> {
  const { data: c } = await db.from("contacts").select("full_name,market,language,company,value_plan,accounts(status,next_call_at)").eq("id", contactId).maybeSingle();
  if (!c) return null;
  const p = c as { full_name: string | null; market: string | null; language: string | null; company: string | null; value_plan: Record<string, unknown> | null; accounts?: { status: string; next_call_at: string | null }[] | { status: string; next_call_at: string | null } | null };
  const v = p.value_plan ?? {};
  const acc = Array.isArray(p.accounts) ? p.accounts[0] : p.accounts;
  const items = (await getPersonTimeline(contactId, { limit: 400 })).filter((i) => i.status !== "draft").sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const wrote = new Set<string>(), used = new Set<string>();
  let lastTheirs: string | null = null, turns = 0;
  const lines = items.map((i) => {
    const body = String(i.body ?? "").replace(/\s+/g, " ").trim().slice(0, 1200);
    if (i.kind === "message" && i.direction === "inbound") { wrote.add(PLATFORM(i.channel)); lastTheirs = PLATFORM(i.channel); turns++; }
    if (i.kind === "message" && i.direction === "outbound") used.add(PLATFORM(i.channel));
    const who = i.kind === "note" ? "NOTE" : i.direction === "inbound" ? "THEM" : i.direction === "outbound" ? "ADAM" : i.kind.toUpperCase();
    return `${day(i.at)} · ${who} · ${i.title}${body ? `: ${body}` : ""}`;
  });
  const stage = [
    `status ${String(v.status ?? "none")}`,
    v.page_sent_at ? `Loom/breakdown sent ${String(v.page_sent_at).slice(0, 10)}` : null,
    v.loom_played_at ? `played the Loom ${String(v.loom_played_at).slice(0, 10)}${v.loom_watched ? ` (${v.loom_watched}%)` : ""}` : null,
    v.cal_seen_at ? `opened the calendar ${String(v.cal_seen_at).slice(0, 10)}` : null,
    v.booked_at ? `booked ${String(v.booked_at).slice(0, 10)}` : null,
    acc ? `account ${acc.status}${acc.next_call_at ? `, next call ${acc.next_call_at}` : ""}` : null,
  ].filter(Boolean).join(" · ");
  const lang = p.market === "en" || (p.market !== "sv" && p.language === "en") ? "en" : "sv";
  return { name: p.full_name ?? "them", lang, text: lines.join("\n"), platforms: { wrote: [...wrote], we_used: [...used], last_theirs: lastTheirs }, stage, turns };
}

const CACHE = path.join(os.homedir(), "Library", "Application Support", "outreach", "conversation-checks.json");
function cacheGet(k: string): Check | null { try { return (JSON.parse(fs.readFileSync(CACHE, "utf8")) as Record<string, Check>)[k] ?? null; } catch { return null; } }
function cachePut(k: string, v: Check) {
  let all: Record<string, Check> = {};
  try { all = JSON.parse(fs.readFileSync(CACHE, "utf8")); } catch { all = {}; }
  all[k] = v;
  const keep = Object.entries(all).sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at)).slice(0, 2000);
  try { fs.writeFileSync(CACHE, JSON.stringify(Object.fromEntries(keep))); } catch { /* a cache only */ }
}

/**
 * Before a message goes out: is it the right next message, given the whole conversation?
 * `kind`: what the message is (a follow-up after the Loom, an answer to what they wrote, a voice message he will speak, …).
 */
export async function checkBeforeSend(input: { contactId: string; channel: string; body: string; kind: string; voice?: boolean; sequence?: boolean; fresh?: boolean }): Promise<Check | null> {
  const rec = await conversationRecord(input.contactId);
  if (!rec) return null;
  // a voice message goes only into a chat where they have written to him themselves (Adam, 18 Nov 2026: "I can't send a WhatsApp voice memo
  // out of nowhere. So I'm gonna have to answer the email instead.")
  const ch = PLATFORM(input.channel);
  if (input.voice && !rec.platforms.wrote.includes(ch)) return { verdict: "hold", problems: [`${rec.name} has never written to Adam on ${ch}${rec.platforms.wrote.length ? `; they write on ${rec.platforms.wrote.join(", ")}` : ""}. A voice message there comes out of nowhere.`], words: null, next_step: rec.platforms.last_theirs ? `Answer on ${rec.platforms.last_theirs}, where they last wrote.` : "", at: new Date().toISOString() };
  const key = crypto.createHash("sha1").update([input.sequence ? "sequence-v2" : input.fresh ? "fresh-v2" : "v1", input.contactId, input.channel, input.body, rec.text.length, rec.text.slice(-400)].join("|")).digest("hex");
  const hit = cacheGet(key);
  if (hit) return hit;
  const sv = rec.lang === "sv";
  const prompt = `You check one message before it goes from Adam Bjöörn to ${rec.name}. Adam runs Bjoorn Ventures: he builds profitable personal brands for coaches and founders. The goal of every message is the next step toward a signed client: first a yes to his breakdown (a Loom video), then a 20-minute call, then the call where he proposes the work. Never pushy, never a sales phrase.

WHERE THEY STAND: ${rec.stage}
PLATFORMS: they have written to Adam on ${rec.platforms.wrote.join(", ") || "nothing yet"}; Adam has written on ${rec.platforms.we_used.join(", ") || "nothing yet"}; their last message came on ${rec.platforms.last_theirs ?? "-"}.

THE WHOLE CONVERSATION, oldest first (THEM = they wrote; ADAM = sent by Adam or his machine; NOTE = Adam's notes):
${rec.text || "(nothing yet)"}

THE MESSAGE ABOUT TO GO (${input.kind}${input.voice ? ", a voice message Adam will speak himself" : ""}, on ${PLATFORM(input.channel)}):
${input.body}

${input.sequence ? SEQUENCE_RULES : input.fresh ? AFTER_LOOM_RULES(sv) : PERSONAL_RULES(sv)}${input.fresh ? `\n\n${FRESH_RULES}` : ""}

Return JSON:
{
 "verdict": "send" if it is right as it is | "rewrite" if the idea is right but the words must change | "hold" if nothing should go now or not on this platform,
 "problems": ["each problem in one plain English line naming what was said before and when, e.g. 'Adam already answered what he does on 11 Nov'"],
 "words": "for rewrite: the message as it should go, in ${sv ? "Swedish" : "English"}, built from what Adam already wrote to them and the same length or shorter${input.fresh ? " (for this weekly follow-up: up to 60 words, at most one link)" : ""}; for a voice message, the points he says (about 30 seconds); else null",
 "next_step": "one line in English: what this person needs next to come closer to a client, from the whole conversation"
}`;
  const out = await runClaude({ prompt, model: "sonnet", noMcp: true, timeoutMs: 180_000, label: "conversation-check" } as Parameters<typeof runClaude>[0]);
  const j = extractJson<Partial<Check>>(out);
  if (!j?.verdict || !["send", "rewrite", "hold"].includes(j.verdict)) return null;
  // a step of his own sequence is never reworded by the machine: it goes as he wrote it, or it waits
  const verdict = input.sequence && j.verdict === "rewrite" ? "send" : j.verdict;
  const res: Check = { verdict, problems: (j.problems ?? []).map(String).slice(0, 6), words: input.sequence ? null : j.words ? String(j.words) : null, next_step: String(j.next_step ?? ""), at: new Date().toISOString() };
  cachePut(key, res);
  return res;
}

/**
 * A weekly follow-up after the Loom, past the steps Adam wrote (26 Nov 2026). His rule of 25 Nov: "they should say no
 * or book a call. That's the two options." The follow-ups never stop until a no or a booking, and each one adds something new. Until now every
 * week sent the same check-in ("hur går det? Har det växt något?"), a question already asked. The check rewrites it into one new thing.
 */
const FRESH_RULES = `THIS IS A WEEKLY FOLLOW-UP AFTER THE LOOM, past the follow-ups Adam wrote. They have not booked and have not said no, so it goes (only hold it for the reasons above: a no, an open question, a reason or a date to wait for, a redirect). Adam's rule: the follow-ups never stop until they say no or book, and EVERY ONE ADDS SOMETHING NEW. The words given are only a placeholder check-in.
The verdict is "rewrite" unless the given words already add something new that has not been said to them before. The new message:
- gives ONE new thing taken from the record: a finding about their content or offer from Adam's notes, the breakdown or the clip; a short story of what changed for someone in the same position (no invented clients, names or numbers); or a smaller, easier yes (for example: "want me to send the 3 points as text instead?" if that was never offered);
- never repeats a question, an offer or a line already sent to them, and never asks "how is it going" or "have you seen it";
- ends with one easy way in: book the 20 minutes, or just reply "no" so he stops;
- in Adam's voice: plain, warm, short sentences, no dashes, no sales phrases, no promised numbers, at most one link (the page or the calendar);
- NO sums of money at all, not even their own prices: write "a checkout" or "your program", never "19 997 kr" (2 Dec 2026: Arvid Nash's rewrite named his own 19 997 kr checkout, the send gate reads any kr/$ figure as a price, and his follow-up after the Loom sat 6 days).
Ending with that same easy way in (book the 20 minutes, or reply "no") is REQUIRED and is never a repeat: judge only whether the new thing before it is new.`;

/**
 * A step of the follow-up sequence before they have answered (21 Nov 2026). The five rules below were written for personal messages; applied to
 * the sequence they held nearly every follow-up: "repeats the offer" (the sequence repeats it on purpose), "they never answered on this platform"
 * (nobody has answered anywhere yet), "asks about the video, not the breakdown" (his own reminder, FU copy = his words). Cold follow-ups sent a
 * day: 14 on 18 Nov, then 3, 6 and 0 with 55, 9 and 28 held. For a sequence step only one thing is judged: what THEY said or did.
 */
const SEQUENCE_RULES = `THIS MESSAGE IS A STEP OF ADAM'S OWN FOLLOW-UP SEQUENCE. The words and the order are his and are approved. The sequence repeats his offer on purpose and goes on every platform he has for them. Do NOT judge the wording, do NOT judge that it repeats the sequence's own earlier messages, and do NOT judge the platform.

Judge one thing only: has THIS PERSON (or someone answering for them) said or done something that makes this step wrong? Hold it when:
- they said no, not interested, or asked him to stop, in any words;
- they asked a question that has not been answered, or gave a reason or a time to wait for (busy until a date, a project, a colleague who decides);
- they sent him to another person;
- they already said yes, got the breakdown, or booked a call;
- these exact words already went to them on this same platform.
If none of that is in the conversation, the verdict is "send". Never answer "rewrite" for a sequence step.`;

/**
 * A follow-up after the Loom (2 Dec 2026). The personal rules held Arvid Nash's follow-up 4 for 146 h: "email is the wrong place" (he asked
 * for the breakdown there on 6 Nov), "a new call request a week later adds pressure", "framed as an answer". Adam's rule of 25 Nov: after the
 * Loom they say no or book, nothing else ends it, and he does not care who gets annoyed. So after the Loom the platform, the pace and the
 * pressure are never a reason; wrong words are a rewrite, never a hold.
 */
const AFTER_LOOM_RULES = (sv: boolean) => `THIS IS A FOLLOW-UP AFTER THE LOOM. Adam's rule: after the Loom the person says no or books a call; nothing else ends the follow-ups, and he does not care if someone is annoyed. These follow-ups go on every platform Adam has for them.
HOLD only when, in the record, they (or someone for them): said no, not interested or stop in any words; asked a question not yet answered; gave a reason or a date to wait for that has not passed; sent him to another person or another address; or already booked.
NEVER hold because of the platform (email, Instagram, Facebook, LinkedIn are all right), because it comes soon after the last message, because it "adds pressure", because the 20-minute ask was made before, or because the draft is framed wrongly: wrong words are a "rewrite", with the right words.
Check the words: they never repeat a line already sent to them, never ask "have you seen it" or "how is it going", never quote them back, and sound like Adam: short, plain, ${sv ? "natural Swedish written by a Swede" : "plain English"}, no "just following up" (or "ville bara följa upp").`;

const PERSONAL_RULES = (sv: boolean) => `Check it against the whole conversation, not only the last message:
1. Does it repeat something already said? An answer Adam already gave (for example what he does), a question already asked and not answered, the same offer or link again, words sent before. Repeating is the worst failure.
2. Does it ignore something they said at any point: a question still open, a reason they gave (busy, production, a website project, a colleague who decides), a time they named, a person they sent him to?
3. Is it on the right platform? It belongs where the conversation lives: where they last wrote, and if they never wrote, where Adam's messages got a reaction. A platform where they have never answered, or a platform the machine only used for a follow-up, is "out of nowhere" for anything personal: hold it, unless they asked for it.
4. Is it the next step closer to a client from where they stand? Someone who opened the calendar and did not book needs an easy way to say yes or to say not now, not the same booking link again.
5. Does it sound like Adam: short, plain, ${sv ? "natural Swedish written by a Swede" : "plain English"}, one ask, no compliment, never quoting them back, no "just following up" (or "ville bara följa upp")?`;
