// Gmail as evidence for the Dream 100 pipeline (29 Oct 2026). Adam: "I need to know as well if they
// have responded … do I just go through all of the platforms manually in the morning?"
//
// For email, no: every five minutes (the value drain) this asks Gmail two questions about the people
// on the board, using the read-only access lib/gmail.ts already has:
//   1. did Adam send them the opener from his Gmail → tick Email on the card (it moves to Sent);
//   2. did they write back after it went out → the card moves to Replied, with their first lines.
// Only addresses already on these cards are queried, never the inbox at large (lib/gmail.ts rule).

import { db } from "@/lib/db";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { mailboxSecretEnv, type EmailMailbox } from "@/lib/email";
import { getStep } from "@/lib/playbook";
import { sentTo, receivedFrom, repliesInThread, type InboundMail, type SentMail } from "@/lib/gmail";
import { googleCreds } from "@/lib/google-oauth";
import { markAnswered, markSentOn, markReplied, takeOffBoard } from "@/lib/value-actions";
import { bouncedAddresses, deliveryNotice, isExplicitNo, loomAnswers, machineWrote, readReply, SELLS_REASON } from "@/lib/email-reply";
import { addNote, updatePerson, updateValuePlan } from "@/lib/people";
import { numberFor, phonesIn } from "@/lib/contact-fields";
import { replyOnly } from "@/lib/press-flow";
import { lastSentOn, saveTheirs, startTalk } from "@/lib/talk";
import type { ValuePlan } from "@/lib/value-plan";

interface Row { id: string; full_name: string; company?: string | null; email: string | null; emails: string[] | null; whatsapp?: string | null; market?: string | null; country?: string | null; value_plan: { closed_channels?: string[]; gmail_thread?: string; status?: string; prepared_at?: string; sent_at?: string; sent_on?: Record<string, string>; page_sent_at?: string; reply?: { at?: string } | null; reply_history?: { at?: string }[]; answered_at?: string; gmail_seen_at?: string; email_unseen?: boolean; mail_seen?: string[]; followups_to?: { email?: string | null; name?: string | null } | null } }

const addr = (r: Row) => [r.email, ...(r.emails ?? [])].filter((e): e is string => !!e).map((e) => e.toLowerCase());
// a company's own domain finds a colleague they sent him to; a mail provider's finds strangers
const GENERIC = /^(gmail|googlemail|hotmail|outlook|live|msn|icloud|me|mac|yahoo|ymail|aol|proton|protonmail|pm|gmx|telia|comhem|bredband|spray|tele2|bahnhof|passagen|swipnet)\./i;
const domainsOf = (r: Row) => [...new Set(addr(r).map((a) => a.split("@")[1] ?? "").filter((d) => d && !GENERIC.test(d)))];
const recipients = (m: SentMail) => m.to.split(/[,\s<>"]+/).filter((a) => a.includes("@"));
/** The newest thing of theirs already dealt with: their reply on the card, an answered one moved aside, his answer. Nothing older is new. */
const heardUpTo = (v: Row["value_plan"]) => [v.reply?.at, v.answered_at, ...(v.reply_history ?? []).map((h) => h.at)].filter((x): x is string => !!x).sort().pop() ?? "";
/** An autoresponder by its subject line: never read further. */
const AUTO_SUBJECT = /^(auto|automatic|autosvar|out of office|frånvaro)/i;

/**
 * Each Gmail message is looked at once (12 Nov 2026: the five-minute tick read the same auto-replies and bounces again and again and wrote 705 duplicate
 * notes, 285 for Erik Rask; and a person's answer is now a message on the record, which must never be saved twice). value_plan.mail_seen keeps their ids,
 * the last 50; `looked` is this tick's, because the thread read and the address read can both find the same mail. The list is read fresh before it is
 * written: the thread read and the address read hold two copies of the same card.
 */
const isSeen = (r: Row, id: string, looked: Set<string>) => looked.has(id) || (r.value_plan.mail_seen ?? []).includes(id);
async function remember(r: Row, id: string, looked: Set<string>, also: { closed_channels?: string[] } = {}): Promise<void> {
  looked.add(id);
  const { data } = await db.from("contacts").select("seen:value_plan->mail_seen").eq("id", r.id).maybeSingle();
  const fresh = (data as { seen?: unknown } | null)?.seen;
  const cur = Array.isArray(fresh) ? fresh.filter((x): x is string => typeof x === "string") : r.value_plan.mail_seen ?? [];
  const mail_seen = [...cur.filter((x) => x !== id), id].slice(-50);
  r.value_plan = { ...r.value_plan, ...also, mail_seen };
  const patch: Partial<ValuePlan> & { mail_seen: string[] } = { ...also, mail_seen };
  await updateValuePlan(r.id, patch);
}

/** His own addresses: his Gmail, the warm-up mailboxes' domains, his old personal one. A mail from one of them is never their answer. */
const OURS = /@(?:[\w-]+\.)?(?:yourbrand|your-brand)\.com$|^you\.personal@gmail\.example$/i;
const fromAddr = (from: string) => (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();

const plainName = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
/**
 * Who wrote a mail, when it is not the person on the card: an address that is not theirs, the one they handed him to (value_plan.followups_to: that
 * address is on the card from the handoff on), or another named person on an address of the card (a colleague on the team inbox). Null = the person
 * themselves, or it cannot be told. 23 Nov 2026: Daniel Nash wrote "skickar vidare till Viktor Hedlund", the machine wrote to her, and her
 * "Skicka gärna över" stood on Daniel's card as his own words because her address was on his card by then. Adam read the Looms card as a wrong yes.
 */
export function writtenBy(r: { full_name: string | null; company?: string | null; emails: string[]; followups_to?: { email?: string | null; name?: string | null } | null }, fromHeader: string): string | null {
  const from = fromAddr(fromHeader);
  const shown = fromHeader.replace(/<.*/, "").replace(/"/g, "").trim();
  const who = shown && !/@/.test(shown) ? shown : "";
  if (!r.emails.includes(from)) return who || from;
  if (r.followups_to?.email && r.followups_to.email.trim().toLowerCase() === from) return who || r.followups_to.name?.trim() || from;
  const tokens = (x: string | null | undefined) => plainName((x ?? "").replace(/\(.*?\)/g, " ")).split(/[^a-z0-9]+/).filter((t) => t.length > 2);
  const squash = (x: string | null | undefined) => plainName(x ?? "").replace(/[^a-z0-9]/g, "");
  const names = tokens(who), own = tokens(r.full_name);
  // one word, or a name they share with the card: theirs
  if (names.length < 2 || names.some((t) => own.includes(t))) return null;
  // the company's name on a shared inbox ("Mindfulness Center" from person-4c75c@example.com), or their own address under another display name
  const [local = "", domain = ""] = from.split("@");
  const firm = [squash(r.company), squash(domain.split(".")[0])].filter((x) => x.length > 3);
  if (firm.some((f) => f.includes(squash(who)) || squash(who).includes(f)) || names.some((t) => tokens(r.company).includes(t))) return null;
  if (own.some((t) => plainName(local).includes(t))) return null;
  return who;
}
/** Their words as they go on the record when someone else wrote them (lib/press-flow replyWords takes the first line off again for a card). */
const saidBy = (by: string | null, from: string, words: string, thread = false) => (by ? `${by}${by === from ? "" : ` (${from})`} wrote ${thread ? "in their email thread" : "by email"}:\n\n${words}` : words);

/** The entities an HTML-only mail keeps once its tags are stripped (12 Nov 2026: Tage Ekström's reply came as "vidare&nbsp;" and "&lt;adam@…&gt;"). */
const ENTITY: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decodeEntities = (s: string) => s.replace(/&(nbsp|amp|lt|gt|quot|apos);/g, (_, k: string) => ENTITY[k]).replace(/&#(\d{2,5});/g, (_, n: string) => String.fromCharCode(Number(n)));

/** Where the quoted thread starts inside a line: a dated "… skrev"/"… wrote" (Gmail, Apple Mail, both languages) or Outlook's header block. */
const QUOTE_INLINE = new RegExp([
  String.raw`\s(?:Den|On)\s(?:\p{L}{2,9}\.?,?\s)?(?:\d{1,2}\.?\s\p{L}{3,9}\.?|\p{L}{3,9}\.?\s\d{1,2},?)\s20\d\d\b[^\n]{0,90}?(?:skrev|wrote)\b`,
  String.raw`\s\d{1,2}\.?\s\p{L}{3,9}\.?\s20\d\d,?\s(?:kl\.?\s|at\s)?\d{1,2}[:.]\d\d\s?(?:[AP]M\s)?(?:skrev|wrote)\b`,
  String.raw`-{3,}\s*Original Message`,
  String.raw`\sFrån:\s[^\n]{3,120}?Skickat:`,
  String.raw`\sFrom:\s[^\n]{3,120}?Sent:`,
].join("|"), "iu");

/**
 * Their own words, for the record: the thread their mail program pastes under them cut off. replyOnly knows the lines a quote starts with; an HTML-only
 * mail arrives as one line, so the dated attribution is looked for inside it too ("… www.handle-54b00.se 12 nov. 2026 kl. 08:26 skrev Adam Bjöörn",
 * "On Wed, 12 Nov 2026 at 08:26, Adam wrote:"). A date is required, so "Den var grym, jag skrev till min kollega" stays whole.
 */
export function theirWords(body: string): string {
  const text = decodeEntities(body ?? "").replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ");
  const head = replyOnly(text);
  const inline = head.search(QUOTE_INLINE);
  const words = (inline > 0 ? head.slice(0, inline) : head).replace(/[ \t]+$/gm, "").replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  return words || text.trim();
}

/** Their mail already on the record: the same time as Gmail has it, or the same words (pasted by hand, saved by an earlier tick). Never the same mail twice. */
async function onRecord(personId: string, at: string, texts: string[]): Promise<boolean> {
  const { data, error } = await db.from("messages").select("body,occurred_at,created_at").eq("contact_id", personId).eq("direction", "inbound").eq("channel", "email")
    .order("created_at", { ascending: false }).limit(30);
  if (error) throw new Error(error.message);
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  const t = Date.parse(at);
  const keys = texts.map((x) => norm(x)).filter(Boolean);
  return ((data ?? []) as { body: string | null; occurred_at: string | null; created_at: string }[]).some((m) => {
    const when = Date.parse(m.occurred_at ?? m.created_at), body = norm(m.body ?? "");
    if (Math.abs(when - t) < 2 * 60_000) return true;
    // a short "Ja!" is only the same mail around the same time; longer words are the same mail whenever they were saved
    return keys.some((k) => (k.length >= 12 ? body.includes(k.slice(0, 60)) : body === k && Math.abs(when - t) < 3 * 86_400_000));
  });
}

/**
 * A person's answer by email goes on the record the way a DM does (12 Nov 2026, the reply register: Tage Ekström's email never showed under "Waiting for
 * your answer"): lib/talk saveTheirs makes the inbound message with the time it arrived, last_inbound_at and the reply on the card. ask: an answer drafted
 * on the card as well (startTalk), the same as a DM the Mac reads. Once per mail: the Gmail id is in `looked` at once and in mail_seen when the caller is done.
 */
async function record(r: Row, m: InboundMail, text: string, looked: Set<string>, ask: boolean, words = text, from: string | null = null): Promise<void> {
  looked.add(m.id);
  if (await onRecord(r.id, m.at, [text, words])) return;
  if (ask) await startTalk(r.id, { text, channel: "email", at: m.at, from });
  else await saveTheirs(r.id, { text, channel: "email", at: m.at, from });
}

/** When our latest email to them left, at or before `before`: the first message, a follow-up, the page email. */
function lastMailTo(v: Row["value_plan"], before: string): string | null {
  const done = Object.entries(((v as { cadence?: { done?: Record<string, { at?: string | null }> } | null }).cadence?.done ?? {})).filter(([k]) => k.endsWith(":email")).map(([, d]) => d?.at);
  return [v.sent_on?.email, v.page_sent_at, ...done].filter((x): x is string => !!x && x <= before).sort().pop() ?? null;
}

/**
 * Not an answer: a mail server's notice, or an autoresponder by its subject. True = dealt with, the caller moves on.
 * A bounce is never a reply (12 Nov 2026: "Address not found" was saved as Reid Anders'tröm's, Sixten Thorn's and Daniel Ward's answer and stopped their
 * follow-ups on every platform). The address it names is blocked; email comes off their channels once no address of theirs is left; one note when that
 * changes something; every other platform keeps its clock. A delay ("still trying") and an auto-reply subject are only remembered.
 */
async function notAnAnswer(r: Row, m: InboundMail, looked: Set<string>, bounced: string[]): Promise<boolean> {
  const notice = deliveryNotice(m);
  if (!notice && !AUTO_SUBJECT.test(m.subject)) {
    // a machine wrote it (its headers, or back within seconds of our mail): a note, the follow-ups go on, and nothing is answered
    // (16 Nov 2026: Next State's inbox answered Henrik Holmgren in 9 seconds, and the machine's "Hej Sam!" went to Henrik himself)
    const why = machineWrote(m, lastMailTo(r.value_plan, m.at));
    if (!why) return false;
    await addNote(r.id, `Automatic reply by email, not an answer (${why}): "${m.body.replace(/\s+/g, " ").slice(0, 160)}". The follow-ups go on.`);
    await remember(r, m.id, looked);
    return true;
  }
  if (notice !== "bounce") { await remember(r, m.id, looked); return true; }
  const all = addr(r), dead = bouncedAddresses(m.body, all);
  const { data } = all.length ? await db.from("email_suppression").select("email").in("email", all) : { data: [] };
  const blocked = new Set(((data ?? []) as { email: string }[]).map((b) => b.email));
  const fresh = dead.filter((a) => !blocked.has(a)), left = all.filter((a) => !blocked.has(a) && !dead.includes(a));
  const closed = r.value_plan.closed_channels ?? [];
  const close = !!dead.length && !left.length && !closed.includes("email");
  if (fresh.length) await db.from("email_suppression").upsert(fresh.map((email) => ({ email, reason: "bounced" })), { onConflict: "email" });
  const said = m.body.replace(/\[https?:[^\]]*\]/g, "").replace(/\s+/g, " ").trim().slice(0, 140);
  if (fresh.length || close) await addNote(r.id, `Email bounced for ${dead.join(", ")}: "${said}". ${left.length ? `Still emailing ${left.join(", ")}` : "Email is closed for them"}; the other platforms carry on.`);
  else if (!dead.length) await addNote(r.id, `A mail in their email thread bounced, for no address on the card: "${said}". Nothing closed.`);
  await remember(r, m.id, looked, close ? { closed_channels: [...closed, "email"] } : {});
  if (dead.length) bounced.push(r.full_name);
  return true;
}

/**
 * A number in their own words or signature goes on the card: he is in Bali, so a number means WhatsApp (5 Nov 2026, Tage Ekström's reply had one the card didn't: "I saw in the email
 * that he has his number there"). Only when the card has none, or the one on it turned out not to be on WhatsApp. The thread under their words is cut off first.
 */
async function numberFromReply(r: Row, body: string): Promise<void> {
  const closed = r.value_plan.closed_channels ?? [];
  if (r.whatsapp && !closed.includes("whatsapp")) return;
  const found = phonesIn(replyOnly(body), r.market)[0];
  if (!found) return;
  const n = numberFor(found, { market: r.market, country: r.country });
  if (!n || n === r.whatsapp) return;
  await updatePerson(r.id, { whatsapp: n });
  await updateValuePlan(r.id, { closed_channels: closed.filter((c) => c !== "whatsapp") });
  await addNote(r.id, `WhatsApp number from their email: ${n}`);
}

export async function syncValueMail(): Promise<{ sent: string[]; replied: string[]; no: string[]; bounced: string[]; seen: string[]; unseen: string[]; answered: string[] }> {
  const out = { sent: [] as string[], replied: [] as string[], no: [] as string[], bounced: [] as string[], seen: [] as string[], unseen: [] as string[], answered: [] as string[] };
  if (!googleCreds()) return out;
  const looked = new Set<string>();
  const { data, error } = await db.from("contacts").select("id,full_name,company,email,emails,whatsapp,market,country,value_plan")
    .eq("dream100", true).in("value_plan->>status", ["ready", "approved", "sent", "page_live"]);
  if (error) throw new Error(error.message);
  const rows = ((data ?? []) as Row[]).filter((r) => addr(r).length);
  if (!rows.length) return out;
  const owner = new Map<string, Row>();
  for (const r of rows) for (const a of addr(r)) owner.set(a, r);
  const since = new Date(Date.now() - 21 * 86_400_000).toISOString();

  // 1. the opener went out from Gmail (only mail after the value was made counts)
  const waiting = rows.filter((r) => !r.value_plan.sent_on?.email && r.value_plan.status !== "page_live");
  // 1b. the Email button was pressed by hand in the last 3 days: is the mail in his Gmail? A green button only means he pressed it (Göran, 4 Nov 2026: pressed twice, nothing left)
  const hand = rows.filter((r) => r.value_plan.sent_on?.email && !r.value_plan.gmail_seen_at && r.value_plan.status !== "page_live" && Date.now() - new Date(r.value_plan.sent_on.email).getTime() < 3 * 86_400_000);
  if (waiting.length || hand.length) {
    const mails = await sentTo([...waiting, ...hand].flatMap(addr), since);
    for (const m of mails) {
      const r = m.to.toLowerCase().split(/[,\s<>"]+/).map((a) => owner.get(a)).find(Boolean);
      if (!r || r.value_plan.sent_on?.email) continue;
      if (r.value_plan.prepared_at && m.at < r.value_plan.prepared_at) continue;
      await markSentOn(r.id, "email", true, m.at);
      r.value_plan = { ...r.value_plan, status: "sent", sent_at: r.value_plan.sent_at ?? m.at, sent_on: { ...r.value_plan.sent_on, email: m.at } };
      out.sent.push(r.full_name);
    }
    for (const r of hand) {
      const marked = new Date(r.value_plan.sent_on!.email).getTime();
      const mine = addr(r);
      const seen = mails.find((m) => m.to.toLowerCase().split(/[,\s<>"]+/).some((a) => mine.includes(a)) && new Date(m.at).getTime() >= marked - 15 * 60_000);
      if (seen) { await updateValuePlan(r.id, { gmail_seen_at: seen.at, email_unseen: undefined }); out.seen.push(r.full_name); }
      else if (Date.now() - marked > 10 * 60_000 && !r.value_plan.email_unseen) { await updateValuePlan(r.id, { email_unseen: true }); out.unseen.push(r.full_name); }
    }
  }

  // 1c. the thread of the first email, so what comes after it can be a real reply. A new email with "Re:" in the subject is not one (Adam, 5 Nov 2026: "it's in the same thread, right?")
  // past the yes too: the page has to go out in the thread the minute the steps are done, and the board above only reads people before their yes
  const { data: pastYes } = await db.from("contacts").select("id,full_name,email,emails,value_plan").eq("dream100", true).in("value_plan->>status", ["yes", "loom_owed"]).not("value_plan->sent_on->>email", "is", null).is("value_plan->>gmail_thread", null);
  const noThread = [...rows, ...((pastYes ?? []) as Row[]).filter((r) => addr(r).length)].filter((r) => r.value_plan.sent_on?.email && !r.value_plan.gmail_thread);
  if (noThread.length) {
    const mails = (await sentTo(noThread.flatMap(addr), since)).sort((a, b) => a.at.localeCompare(b.at));
    for (const r of noThread) {
      const mine = addr(r);
      const first = mails.find((m) => m.to.toLowerCase().split(/[,\s<>"]+/).some((a) => mine.includes(a)));
      if (first) { await updateValuePlan(r.id, { gmail_thread: first.threadId }); r.value_plan = { ...r.value_plan, gmail_thread: first.threadId }; }
    }
  }

  // the address reads below hold the cards as they were when the tick began; what the thread read changes is copied onto them, so a mail the thread
  // read just put on the record is not new to them (a reply older than it would otherwise replace it on the card)
  const rowById = new Map(rows.map((r) => [r.id, r]));
  const heard = (id: string, at: string, status?: ValuePlan["status"]) => {
    const r = rowById.get(id);
    if (r) r.value_plan = { ...r.value_plan, reply: { at }, ...(status ? { status } : {}) };
  };
  const suppress = (r: Row) => db.from("email_suppression").upsert(addr(r).map((email) => ({ email, reason: "replied no" })), { onConflict: "email" });

  // 4. anyone who writes in OUR thread is their answer, whatever address it comes from (10 Nov 2026: Anders from a third address, Mattias's wife
  // Tobias for him; both missed by the address match above). Runs for everyone with a thread, before and after the yes. Only an explicit opt-out
  // is a no; an explicit yes before the page goes to the Looms tab; everything else is "they wrote back", with an answer drafted on the card.
  // Every answer from a person goes on the record (record): an inbound message, the way a DM does (12 Nov 2026)
  {
    const { data: threaded } = await db.from("contacts").select("id,full_name,company,email,emails,whatsapp,market,country,value_plan").eq("dream100", true)
      .in("value_plan->>status", ["sent", "page_live", "yes", "loom_owed", "booked"]).not("value_plan->>gmail_thread", "is", null).limit(600);
    for (const r of (threaded ?? []) as Row[]) {
      const v = r.value_plan;
      const since = [v.sent_on?.email, v.page_sent_at, heardUpTo(v), new Date(Date.now() - 21 * 86_400_000).toISOString()].filter((x): x is string => !!x).sort().pop()!;
      let mails: Awaited<ReturnType<typeof repliesInThread>> = [];
      try { mails = await repliesInThread(v.gmail_thread!, since); } catch { continue; }
      // the newest one not looked at before: an auto-reply or a bounce is read once
      const m = mails.filter((x) => !isSeen(r, x.id, looked)).sort((a, b) => a.at.localeCompare(b.at)).pop();
      if (!m || (v.reply?.at && m.at <= v.reply.at)) continue;
      const from = fromAddr(m.from);
      // his own mail in the thread (another of his mailboxes, a copy to himself) is never their answer
      if (OURS.test(from)) { await remember(r, m.id, looked); continue; }
      if (await notAnAnswer(r, m, looked, out.bounced)) continue;
      const read = await readReply({ full_name: r.full_name }, m.body, { lastOurs: await lastSentOn(r.id, "email", m.at).catch(() => null) });
      if (read.intent === "auto_reply") { await addNote(r.id, `Auto-reply in the thread (${read.reason}): "${m.body.replace(/\s+/g, " ").slice(0, 140)}"`); await remember(r, m.id, looked); continue; }
      const who = m.from.replace(/<.*/, "").replace(/"/g, "").trim() || from;
      const other = !addr(r).includes(from) ? ` (från ${who}, inte på kortet)` : "";
      const words = theirWords(m.body);
      // someone else in their thread: the record and the card say who wrote it (Adam pasted Tobias's answer for Mattias the same way). The one they
      // handed him to is someone else too, although that address is on the card by then (23 Nov 2026, Viktor Hedlund for Daniel Nash)
      const by = writtenBy({ full_name: r.full_name, company: r.company, emails: addr(r), followups_to: v.followups_to }, m.from);
      const text = saidBy(by, from, words, true);
      // only their own no in so many words takes them off; someone else's no in the thread is a reply for Adam (10 Nov 2026: a gatekeeper's no is not theirs)
      if (!other && isExplicitNo(m.body)) {
        await record(r, m, text, looked, false, words);
        await takeOffBoard(r.id, `Said no by email: ${words.slice(0, 200)}`);
        await suppress(r);
        await remember(r, m.id, looked);
        heard(r.id, m.at, "no");
        out.no.push(r.full_name);
        continue;
      }
      // "what do you sell?" while a Loom is owed stays on the Loom card: the Loom answers it, nothing is typed. After the Loom it is a reply
      // he answers (24 Nov 2026, lib/email-reply loomAnswers)
      const yes = read.intent === "interested" && (v.status === "sent" || (read.reason === SELLS_REASON && loomAnswers(v.status, v.page_sent_at)));
      await record(r, m, text, looked, !yes, words, by);
      if (yes) await markReplied(r.id, { channel: "email", at: m.at, snippet: text.slice(0, 600), ...(by ? { from: by } : {}) });
      if (other) await addNote(r.id, `They wrote back in the email thread${other}: "${words.replace(/\s+/g, " ").slice(0, 200)}"`);
      await remember(r, m.id, looked);
      heard(r.id, m.at, yes ? "loom_owed" : undefined);
      out.replied.push(r.full_name);
    }
  }

  // 2. they wrote back after the first send, on any channel
  const sent = rows.filter((r) => r.value_plan.status === "sent" && r.value_plan.sent_at);
  if (sent.length) {
    const first = sent.map((r) => r.value_plan.sent_at!).sort()[0];
    const done = new Set<string>();
    for (const m of await receivedFrom(sent.flatMap(addr), first)) {
      const from = fromAddr(m.from);
      const r = owner.get(from);
      if (!r || done.has(r.id) || r.value_plan.status !== "sent" || m.at < (r.value_plan.sent_at ?? "")) continue;
      // looked at before, or already on the card (or answered): not read again, and no model call every five minutes
      if (isSeen(r, m.id, looked) || m.at <= heardUpTo(r.value_plan)) continue;
      // a card with one of his own addresses on it: his mail is not their answer
      if (OURS.test(from)) { await remember(r, m.id, looked); continue; }
      if (await notAnAnswer(r, m, looked, out.bounced)) continue;
      done.add(r.id);
      // the email itself says "just say no" (4 Nov 2026), so a no has to take them off the board, not put them in the Loom queue
      const read = await readReply({ full_name: r.full_name }, m.body, { lastOurs: await lastSentOn(r.id, "email", m.at).catch(() => null) });
      // an autoresponder is not an answer (10 Nov 2026: Erik Rask's "checking these emails on a weekly basis" was counted as a yes and queued a Loom)
      if (read.intent === "auto_reply") { await addNote(r.id, `Auto-reply by email, not an answer (${read.reason}): "${m.body.replace(/\s+/g, " ").slice(0, 160)}". The follow-ups go on.`); await remember(r, m.id, looked); continue; }
      const words = theirWords(m.body);
      // but only a no in so many words (11 Nov 2026): "inte intresserad just nu" or the model's "not a fit" stays a reply for Adam
      if (isExplicitNo(m.body)) {
        await record(r, m, words, looked, false);
        await takeOffBoard(r.id, `Said no by email: ${words.slice(0, 200)}`);
        await suppress(r);
        await remember(r, m.id, looked);
        out.no.push(r.full_name);
        continue;
      }
      await numberFromReply(r, m.body);
      // only an explicit yes goes straight to the Looms tab. Anything else ("återkommer", a question, a redirect to a colleague, unclear) is "they wrote
      // back": the reply sits on the card with an answer drafted, the follow-ups pause, and Adam decides (10 Nov 2026)
      const yes = read.intent === "interested";
      const by = writtenBy({ full_name: r.full_name, company: r.company, emails: addr(r), followups_to: r.value_plan.followups_to }, m.from);
      const text = saidBy(by, from, words);
      await record(r, m, text, looked, !yes, words, by);
      if (yes) await markReplied(r.id, { channel: "email", at: m.at, snippet: text.slice(0, 600), ...(by ? { from: by } : {}) });
      await remember(r, m.id, looked);
      out.replied.push(r.full_name);
    }
  }

  // 3. they wrote back after the page went out: he answers that one himself (drafted on the card), so it shows on the Looms tab instead of the next follow-up
  const paged = rows.filter((r) => r.value_plan.status === "page_live" && r.value_plan.page_sent_at);
  if (paged.length) {
    const first = paged.map((r) => r.value_plan.page_sent_at!).sort()[0];
    const done = new Set<string>();
    for (const m of await receivedFrom(paged.flatMap(addr), first)) {
      const from = fromAddr(m.from);
      const r = owner.get(from);
      if (!r || done.has(r.id) || r.value_plan.status !== "page_live" || m.at < (r.value_plan.page_sent_at ?? "")) continue;
      // already on the card, or he has answered since: what they wrote before that is not new (6 Nov 2026: Answered, and the next tick put Rhys Pryce back)
      if (isSeen(r, m.id, looked) || m.at <= heardUpTo(r.value_plan)) continue;
      if (OURS.test(from)) { await remember(r, m.id, looked); continue; }
      if (await notAnAnswer(r, m, looked, out.bounced)) continue;
      done.add(r.id);
      const read = await readReply({ full_name: r.full_name }, m.body, { lastOurs: await lastSentOn(r.id, "email", m.at).catch(() => null) });
      if (read.intent === "auto_reply") { await remember(r, m.id, looked); continue; }
      const words = theirWords(m.body);
      if (isExplicitNo(m.body)) {
        await record(r, m, words, looked, false);
        await takeOffBoard(r.id, `Said no by email: ${words.slice(0, 200)}`);
        await suppress(r);
        await remember(r, m.id, looked);
        out.no.push(r.full_name);
        continue;
      }
      const by = writtenBy({ full_name: r.full_name, company: r.company, emails: addr(r), followups_to: r.value_plan.followups_to }, m.from);
      await record(r, m, saidBy(by, from, words), looked, true, words, by);
      await numberFromReply(r, m.body);
      await remember(r, m.id, looked);
      out.replied.push(r.full_name);
    }
  }

  // 4. he answered them from his Gmail (6 Nov 2026, Adam: "I have answered Rhys Pryce … and also contacted that guy Mattias told me to send an email to,
  //    but still there in the follow up tab"): in their thread, to any of their addresses, or to someone at their company (Mattias sent him on to a colleague
  //    at site-63ce.example). Answered by itself (markAnswered), and his email goes on their record.
  // only a reply AFTER the page ("They wrote back" on Send today): before it, the reply is their yes and the page email is not an answer to it (Arvid Nash, Tage Ekström)
  const wrote = rows.filter((r) => r.value_plan.status === "page_live" && !!r.value_plan.reply?.at && !!r.value_plan.page_sent_at && r.value_plan.reply.at > r.value_plan.page_sent_at);
  if (wrote.length) {
    const first = wrote.map((r) => r.value_plan.reply!.at!).sort()[0];
    const mails = await sentTo([...new Set(wrote.flatMap((r) => [...addr(r), ...domainsOf(r)]))], first, { cc: true });
    for (const r of wrote) {
      const mine = addr(r), theirs = domainsOf(r), after = r.value_plan.reply!.at!;
      const m = mails
        .filter((x) => x.at > after && ((!!r.value_plan.gmail_thread && x.threadId === r.value_plan.gmail_thread) || recipients(x).some((a) => mine.includes(a) || theirs.includes(a.split("@")[1] ?? ""))))
        .sort((a, b) => a.at.localeCompare(b.at))[0];
      if (!m) continue;
      const other = recipients(m).filter((a) => !mine.includes(a));
      await db.from("messages").insert({
        contact_id: r.id, channel: "email", direction: "outbound", status: "sent", source: "system", subject: m.subject || null, occurred_at: m.at,
        body: `${other.length ? `To ${other.join(", ")}\n\n` : ""}${m.snippet ?? ""}`.trim() || "(sent from Gmail)",
      });
      await markAnswered(r.id, m.at);
      out.answered.push(r.full_name);
    }
  }
  return out;
}

// ── the other mailboxes (23 Nov 2026) ────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * From 9 to 23 Nov 2026 the email follow-ups left from you@yourbrand.example (Zoho, lib/value-send) while the first email left from his
 * Gmail, and nothing read that mailbox after 4 Nov (its reader ran inside the old daily autopilot, lib/outreach-day). In those weeks Patrik
 * Grant Lundgren asked "Vad är det du säljer?" and waited five days, Arvid Vik wrote "Unsubscribe" and got nine more days of mail, Bill
 * Cates' polite no was followed by three more follow-ups, and Company 029C' COO asked for it at another address. Adam, 23 Nov: "It doesn't
 * feel like you're sending follow ups properly, or answers to replies".
 *
 * Every mailbox named on the Send step is read on the five-minute tick. A mail from an address (or the company domain) of a Dream 100 card goes
 * through the same reading as a Gmail reply: a bounce closes the address, a machine's reply is a note, a no in so many words takes them off
 * and blocks the address, an explicit yes goes to the Looms tab, anything else is "they wrote back" with an answer drafted on the card.
 * The envelopes are read first; a mail's body only when it is from someone on a card or looks like a bounce, and only once.
 */
const FREE_MAIL = /^(gmail|googlemail|hotmail|outlook|live|msn|yahoo|icloud|me|mac|proton|protonmail|pm|aol|gmx|telia|comhem|bredband|spray|home)\./i;
const NOTICE_FROM = /mailer-daemon|postmaster@|mail delivery (subsystem|system)/i;
const NOTICE_SUBJECT = /delivery status notification|undeliverable|undelivered|delivery (has )?failed|delivery failure|failure notice|returned mail|olevererbar|kunde inte levereras/i;
const OPEN_STATUSES = ["ready", "approved", "sent", "page_live", "yes", "loom_owed", "booked"];
const otherLooked = new Set<string>();
let otherBusy = false;

export async function syncOtherMailboxes(opts: { dry?: boolean } = {}): Promise<{ off?: boolean; replied: string[]; no: string[]; bounced: string[]; notes: string[]; errors: string[] }> {
  const out = { replied: [] as string[], no: [] as string[], bounced: [] as string[], notes: [] as string[], errors: [] as string[] };
  if (otherBusy) return out;
  otherBusy = true;
  try {
    const send = await getStep("send");
    const named = (send.numbers?.mailboxes ?? []).map((m: string) => m.toLowerCase());
    if (!named.length) return { off: true, ...out };
    const { data: boxes, error } = await db.from("email_mailboxes").select("*").in("email", named);
    if (error) throw new Error(error.message);
    // every address on a Dream 100 card, and each company domain that belongs to one card only
    const owner = new Map<string, string>(), byDomain = new Map<string, Set<string>>();
    for (let at = 0; ; at += 1000) {
      const { data, error: e } = await db.from("contacts").select("id,email,emails").eq("dream100", true).range(at, at + 999);
      if (e) throw new Error(e.message);
      for (const c of (data ?? []) as { id: string; email: string | null; emails: string[] | null }[]) {
        for (const a of [c.email, ...(c.emails ?? [])].filter((x): x is string => !!x).map((x) => x.trim().toLowerCase())) {
          owner.set(a, c.id);
          const d = a.split("@")[1] ?? "";
          if (d && !FREE_MAIL.test(d)) byDomain.set(d, (byDomain.get(d) ?? new Set()).add(c.id));
        }
      }
      if ((data ?? []).length < 1000) break;
    }
    const ownerOf = (a: string): string | null => owner.get(a) ?? (() => { const set = byDomain.get(a.split("@")[1] ?? ""); return set?.size === 1 ? [...set][0] : null; })();
    const looked = new Set<string>();

    for (const box of (boxes ?? []) as (EmailMailbox & { last_synced_at?: string | null })[]) {
      const pass = process.env[mailboxSecretEnv(box)];
      if (!pass) { out.errors.push(`${box.email}: no password on this Mac (${mailboxSecretEnv(box)})`); continue; }
      const last = box.last_synced_at ? Date.parse(box.last_synced_at) : 0;
      // IMAP's "since" is by the day: two days of overlap, and at most three weeks back for a mailbox that was not read
      const since = new Date(Math.max(Date.now() - 21 * 86_400_000, last - 36 * 3_600_000));
      const found: { key: string; cardId: string; from: string; subject: string; at: string; body: string; auto: boolean }[] = [];
      const client = new ImapFlow({ host: box.imap_host ?? "imappro.zoho.com", port: box.imap_port ?? 993, secure: true, auth: { user: box.email, pass }, logger: false, connectionTimeout: 20_000, greetingTimeout: 10_000, socketTimeout: 60_000 });
      // a dropped socket is emitted as an "error" event; without a listener it became an uncaughtException in the hub (30 Nov 2026,
      // /tmp/outreach-dashboard-error.log: read ETIMEDOUT, "Server logging out"), while the await below already gets the failure
      client.on("error", () => { /* surfaced by the awaited call */ });
      try {
        await client.connect();
        const lock = await client.getMailboxLock("INBOX");
        try {
          const want: { uid: number; key: string; fromAddr: string; name: string; subject: string; at: string; notice: boolean }[] = [];
          for await (const msg of client.fetch({ since }, { envelope: true, internalDate: true, uid: true })) {
            const env = msg.envelope, fromAddr = String(env?.from?.[0]?.address ?? "").toLowerCase(), subject = String(env?.subject ?? "");
            const key = `imap:${env?.messageId ?? `${box.email}:${msg.uid}`}`;
            if (otherLooked.has(key) || OURS.test(fromAddr)) continue;
            const notice = NOTICE_FROM.test(`${env?.from?.[0]?.name ?? ""} ${fromAddr}`) || NOTICE_SUBJECT.test(subject);
            if (!notice && !ownerOf(fromAddr)) { otherLooked.add(key); continue; }
            const when = msg.internalDate ? new Date(msg.internalDate as unknown as string) : env?.date ?? new Date();
            want.push({ uid: msg.uid, key, fromAddr, name: String(env?.from?.[0]?.name ?? ""), subject, at: new Date(when).toISOString(), notice });
          }
          for (const w of want) {
            const one = await client.fetchOne(String(w.uid), { source: true }, { uid: true });
            const parsed = one && one.source ? await simpleParser(one.source as Buffer) : null;
            const text = String(parsed?.text ?? "").replace(/\r\n?/g, "\n");
            const head = (k: string) => String(parsed?.headers.get(k) ?? "").toLowerCase();
            const auto = (!!head("auto-submitted") && head("auto-submitted") !== "no") || !!head("x-autoreply") || !!head("x-autorespond") || /auto_reply/.test(head("precedence"));
            // a bounce is about them, not from them: the card is the one whose address the notice names
            const cardId = w.notice ? [...new Set((text.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? []).map((a) => a.toLowerCase()))].map((a) => owner.get(a)).find(Boolean) ?? null : ownerOf(w.fromAddr);
            if (!cardId) { otherLooked.add(w.key); continue; }
            found.push({ key: w.key, cardId, from: w.name ? `${w.name} <${w.fromAddr}>` : w.fromAddr, subject: w.subject, at: w.at, body: w.notice ? text : theirWords(text), auto });
          }
        } finally { lock.release(); }
        await client.logout();
      } catch (e) {
        try { await client.logout(); } catch { /* already closed */ }
        out.errors.push(`${box.email}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200));
        continue;
      }

      for (const f of found.sort((a, b) => a.at.localeCompare(b.at))) {
        const { data: card, error: ce } = await db.from("contacts").select("id,full_name,company,email,emails,whatsapp,market,country,tags,value_plan").eq("id", f.cardId).maybeSingle();
        if (ce || !card) { out.errors.push(`${f.from}: the card could not be read`); continue; }
        const r = card as unknown as Row & { tags?: string[] | null };
        const m: InboundMail = { id: f.key, from: f.from, subject: f.subject, at: f.at, body: f.body, auto: f.auto };
        if (isSeen(r, m.id, looked)) { otherLooked.add(f.key); continue; }
        const from = fromAddr(m.from), late = Date.now() - Date.parse(m.at) > 24 * 3_600_000;
        const said = m.body.replace(/\s+/g, " ").trim().slice(0, 140);
        if (opts.dry) {
          const what = deliveryNotice(m) ? `a ${deliveryNotice(m)} notice` : m.auto || AUTO_SUBJECT.test(m.subject) ? "a machine's reply" : isExplicitNo(m.body) ? "a no in so many words: off the board, address blocked" : "read by the model: a yes, or 'they wrote back' with an answer drafted";
          out.notes.push(`${m.at.slice(0, 16)} ${r.full_name} [${r.value_plan.status}${(r.tags ?? []).includes("rejected") ? ", already off" : ""}] ${from}: ${what} · "${said}"`);
          continue;
        }
        otherLooked.add(f.key);
        if (await notAnAnswer(r, m, looked, out.bounced)) continue;
        // already off the board, or not started: remembered, nothing else
        if (!OPEN_STATUSES.includes(String(r.value_plan.status ?? "")) || (r.tags ?? []).includes("rejected")) { await remember(r, m.id, looked); continue; }
        const read = await readReply({ full_name: r.full_name }, m.body, { lastOurs: await lastSentOn(r.id, "email", m.at).catch(() => null) });
        if (read.intent === "auto_reply") { await addNote(r.id, `Auto-reply by email to ${box.email}, not an answer (${read.reason}): "${said}". The follow-ups go on.`); await remember(r, m.id, looked); continue; }
        const words = theirWords(m.body);
        const by = writtenBy({ full_name: r.full_name, company: r.company, emails: addr(r), followups_to: r.value_plan.followups_to }, m.from);
        const text = saidBy(by, from, words);
        if (late) await addNote(r.id, `Their email of ${m.at.slice(0, 10)} went to ${box.email}, the address the follow-ups left from until 23 Nov, and was read late.`);
        if (isExplicitNo(m.body)) {
          await record(r, m, text, looked, false, words, by);
          await takeOffBoard(r.id, `Said no by email: ${words.slice(0, 200)}`);
          await db.from("email_suppression").upsert(addr(r).map((email) => ({ email, reason: "replied no" })), { onConflict: "email" });
          await remember(r, m.id, looked);
          out.no.push(r.full_name);
          continue;
        }
        const yes = read.intent === "interested" && (r.value_plan.status === "sent" || (read.reason === SELLS_REASON && loomAnswers(r.value_plan.status, r.value_plan.page_sent_at)));
        await record(r, m, text, looked, !yes, words, by);
        if (yes) await markReplied(r.id, { channel: "email", at: m.at, snippet: text.slice(0, 600), ...(by ? { from: by } : {}) });
        await numberFromReply(r, m.body);
        await remember(r, m.id, looked);
        out.replied.push(r.full_name);
      }
      if (!opts.dry) await db.from("email_mailboxes").update({ last_synced_at: new Date().toISOString() }).eq("id", box.id);
    }
  } finally { otherBusy = false; }
  return out;
}
