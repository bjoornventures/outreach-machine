// Reading inbound replies: classify intent, act on it, and keep the "no" list honest.
//
// A reply already stops the sequence. What it did NOT do is tell them apart — an enthusiastic
// "ja, skicka!" and a flat "nej tack, ta bort mig" both landed as `replied` and both sat in the
// same list. This module splits them so the Loom queue only contains people who actually want one,
// and so a no is never contacted again by any future campaign.

import { supabaseAdmin } from "./supabase";
import { runClaude, extractJson, JSON_CONTRACT } from "./claude";
import { stopEmailLoomSequence } from "./email-loom";
import { replyOnly } from "./press-flow";
import { countOnly } from "./talk-shared";
import type { EmailProspect } from "./email-types";

const db = supabaseAdmin;

export type ReplyIntent = "interested" | "not_now" | "no" | "auto_reply" | "unclear";

export interface ReplyRead { intent: ReplyIntent; reason: string }

/** Everything readReply() actually needs about the person. Structural on purpose: an
 *  `email_prospects` row and a `contacts` row both satisfy it, so one classifier serves both
 *  pipelines rather than being duplicated per table. */
export interface ReplyPerson { full_name?: string | null; company?: string | null }

// ── The rules, pure (tests/reply-rules.test.ts) ──────────────────────────────────────────────────

/** Their own words: the thread their mail program pastes under them cut off (it carries Adam's email and its "just say no" line), lowercased, one space. */
// a phone's signature on the same line as the words, as an inbox preview shows it (30 Nov 2026: Rhys Hart's "Stop Sent from my phone." was
// read as a conversation, so his stop sat on Adam's Answer list instead of closing the card)
const PHONE_SIG = /\s*(sent from my (iphone|ipad|phone|android|mobile|samsung[^\n.]*|galaxy[^\n.]*)|skickat från min (iphone|ipad|mobil|telefon)|get outlook for (ios|android))\.?\s*$/gimu;
function wordsOf(text: string): string {
  return replyOnly(text ?? "").replace(PHONE_SIG, "").normalize("NFC").toLowerCase().replace(/[’‘´`]/g, "'").replace(/[^\S\n]+/g, " ").replace(/ ?\n\s*/g, "\n").trim();
}
/** Whole words, Swedish too (`\b` only knows a-z, so "än" would match inside "känner"). A space in a phrase is any run of spaces or line breaks. */
const anyOf = (...alts: string[]) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${alts.join("|").replace(/ /g, "\\s+")})(?![\\p{L}\\p{N}])`, "u");

/** A no in so many words: a decline, or take me off. */
const OPT_OUT = anyOf(
  "not (really |at all |that )?interested", "no interest", "no,? thank(s| you|you)", "(inte|ej) (alls |så |riktigt )?intresserade?", "inget intresse", "nej,? tack",
  "(remove|delete) (me|us|my (e-?mail|address|details|name))", "take (me|us) off", "unsubscribe (me|us)", "please unsubscribe", "(want|like|wish) to (unsubscribe|be removed)",
  "(do not|don't|never) (contact|e-?mail|mail|message|write to) (me|us)(?! (by|via|on|over) )", "stop (e-?mailing|mailing|messaging|contacting|sending|writing|spamming|reaching out)",
  "ta bort (mig|oss|min (e-?post|mejl|mail|adress))", "sluta (skicka|maila|mejla|kontakta|skriva|höra av|spamma)", "avregistrera (mig|oss)",
  // a way not to be reached is not a no (19 Nov 2026, Anders Lowe: "Skicka gärna men jag vill inte bli kontaktad per mobil")
  "(kontakta|maila|mejla) (mig|oss) inte(?! (per|via|på|över) )", "vill inte (bli kontaktade?(?! (per|via|på|över) )|ha (fler|mer|några) (mejl|mail|e-?post))",
);
/** A reply that is only the word: "STOP", "Unsubscribe", "Avregistrera", and a bare "Nej" / "No" (Adam, 12 Nov 2026, Arvid Strid's "Nej":
 *  "this is the most clear no ever"). "No, not yet" stays a not-now: the time words below decide that. */
const OPT_OUT_LINE = /^(please )?(stop|stopp|unsubscribe|avregistrera|nej|no|nope|nä|näe|nää)( please| tack| thanks)?[.!]*$/u;
/** A time, a maybe, or a reason that passes. Next to a no it makes a not-now. */
const SOFT = anyOf(
  "right now", "just now", "at (the|this) (moment|time|point|stage)", "for (now|the moment|the time being)", "currently", "at present", "this (year|month|quarter|season|week|time)",
  "yet", "maybe", "perhaps", "possibly", "later", "in the future", "another time", "next (year|month|week|quarter|season|spring|summer|autumn|fall|winter)", "new year('s)?",
  "(after|over) (the )?(holidays?|summer|christmas)", "busy", "swamped", "no time", "not sure", "not ready", "(in|after|until|from) (january|february|march|april|may|june|july|august|september|october|november|december|q[1-4])",
  "just nu", "för tillfället", "för närvarande", "i nuläget", "i dagsläget", "för stunden", "i år", "inte än", "ännu", "än så länge", "kanske", "eventuellt", "möjligen", "senare", "längre fram",
  "framöver", "i framtiden", "en annan gång", "nästa (år|månad|vecka|kvartal|termin|vår|sommar|höst|vinter)", "nyår(et)?", "efter (jul(en)?|helgerna|sommaren|semestern)",
  "upptagen", "upptagna", "fullt upp", "ingen tid", "inte tid", "hinner inte", "inte säker", "inte redo", "(i|efter|till|från|tills) (januari|februari|mars|april|maj|juni|juli|augusti|september|oktober|november|december)",
);
/** A later in itself, no "no" needed: "not yet", "maybe next year", "hör av dig efter nyår", "håll bollen". */
const LATER = anyOf(
  "not (yet|now|right now|at the moment|at this (time|point|stage)|today|this (year|month|time))", "(maybe|perhaps) (later|next|in|after|another)", "later (on|this year|next year)",
  "in the future", "another time", "some other time", "next (year|month|quarter|spring|summer|autumn|fall|winter)", "(after|over) (the )?(new year('s)?|holidays?|summer|christmas)", "in the new year",
  "(reach|get|circle|check|come) back (to (me|us|you) )?(later|in|after|next)", "(follow up|touch base|reconnect) (later|in|after|next)", "(get|be) in touch (again )?(later|in|after|next)",
  "inte (än|ännu|nu|just nu|i år|för tillfället)", "kanske (senare|längre fram|nästa|efter|i framtiden|till|framöver)", "längre fram", "framöver", "i framtiden", "en annan gång",
  "nästa (år|månad|kvartal|termin|vår|sommar|höst|vinter)", "(efter|på|till|vid|över|kring|runt) nyår(et)?", "efter (jul(en)?|helgerna|sommaren|semestern)",
  "(hör|höra) av (dig|er) (igen )?(senare|längre fram|nästa|efter|i|om|till|framöver)", "återkom(mer|ma)? (senare|längre fram|nästa|efter|i|om|till|framöver)", "håll bollen",
);
/** A no-word or a reason not to: beside a time or a maybe it is a not-now ("har inte tid just nu", "too busy at the moment"). */
const HOLD = anyOf("not", "nej", "inte", "ej", "never", "aldrig", "don't", "doesn't", "can't", "cannot", "won't", "isn't", "aren't", "haven't", "ingen", "inget", "inga", "busy", "swamped", "no time", "upptagen", "upptagna", "fullt upp", "hinner inte");
/** Somebody else's no, or somewhere else to go: an assistant answering for them, a colleague, "instead". A conversation, never their no (10 Nov 2026: a gatekeeper's no is not the person's). */
const NOT_THEIRS = anyOf(
  "instead", "istället", "i stället", "colleague", "kollega(n|or)?", "cc", "assistant", "assistent(en)?", "on behalf of", "på uppdrag av", "för (hans|hennes|deras) räkning",
  "(he|she) (is|isn't|was|doesn't|does not|has)", "(he|she)'s", "(han|hon) (är|vill|har)", "(send|forward) (it|this|that) to", "skicka (den|det) (hellre )?till",
  "(contact|talk to|speak to|reach) (my|our|him|her)", "(kontakta|prata med) (hellre )?(min|mitt|vår|vårt|hans|hennes)",
);
/** What may follow a "but" in a clear no: thanks, good luck, or the no itself ("cool idea, but no thanks"). */
const KIND = /^[\s,;:!-]*(thanks|thank you|thx|tack|lycka till|good luck|best of luck|all the best|appreciate|i appreciate|uppskattar|jag uppskattar|cheers|have a (great|good|nice)|ha (det|en))/u;
const BUT = /(?<![\p{L}\p{N}])(but|men|however|although|though|dock|except|unless|förutom|utom|såvida)(?![\p{L}\p{N}])/gu;

/**
 * A no that may take someone off the board. Adam, 11 Nov 2026: "If we get a no, it has to be explicitly and very clear that it is a no … it's better to send
 * one more message after a maybe or just saying no in a kinder way." So only their own words in so many words ("not interested", "no thanks", "please remove
 * me", "stop", "unsubscribe", "inte intresserad", "nej tack", "sluta skicka", "ta bort mig"), and never with a time or a maybe ("inte intresserad just nu" is a
 * not-now), never someone else's ("he's not interested, ask my colleague"), never with a question or a "but" that says more than thanks.
 */
/**
 * A business decline in polite words (Adam, 18 Nov 2026, on Conscious Breathing's "We are not looking for marketing services right now so there
 * is no need to send the review. If that changes, we will get in touch": "basically a no … you should know how the process works … just send a
 * nice reply"). It carries a "right now", but it is a no: they read the offer and turned it down. A kind closing line and off the board.
 * "Not at the moment I don't think so thank you" (Folke Ward, Facebook, 21 Nov) is the same: no interest, no time named.
 */
const DECLINE = /(?<![\p{L}])(no need to (send|follow up|reach out|get back)|(we are|we're|i am|i'm|we aren't|we are not) (currently )?not looking (for|to)|(we are|we're) not (currently )?looking (for|to)|not in the market for|vi (söker|letar|behöver) inte|ingen anledning att skicka|det behövs inte|du behöver inte skicka|(i )?don't think so[\s,.!]*(thank|thanks|cheers|$)|tror (inte det|det inte)[\s,.!]*(tack|$))/u;
export function isDecline(text: string): boolean {
  const t = wordsOf(text);
  return DECLINE.test(t) && !/\?/.test(t.replace(/https?:\S+/g, ""));
}

export function isExplicitNo(text: string): boolean {
  const t = wordsOf(text);
  if (isDecline(text) && !NOT_THEIRS.test(t)) return true;
  if (!OPT_OUT.test(t) && !OPT_OUT_LINE.test(t.split("\n")[0])) return false;
  if (SOFT.test(t) || LATER.test(t) || NOT_THEIRS.test(t)) return false;
  // a question is a conversation ("not interested in a video, do you do LinkedIn?"); "can you remove me?" is still a no
  if (t.split(/(?<=[.!?,;\n])/).some((s) => s.includes("?") && !OPT_OUT.test(s))) return false;
  // a "but" that says more than thanks or the no itself ("inte intresserad, men skicka gärna videon")
  for (const b of t.matchAll(BUT)) {
    const rest = t.slice((b.index ?? 0) + b[0].length).split(/[.!?\n]/)[0];
    if (rest.trim() && !KIND.test(rest) && !OPT_OUT.test(rest)) return false;
  }
  return true;
}

/**
 * They ask what he sells, does or offers ("Vad är det du säljer?", "So what do you actually do?"). Adam, 24 Nov 2026, on Patrik Pike
 * Lundgren, whose question got a typed pitch with a booking link five days late: "I would explain what I sell in the loom". The question is the
 * Loom's to answer, so it puts them on Record a Loom like a yes. Never with a no beside it (the no rules and the reader decide that), and never
 * a price question (the price is his card) or a question about the video ("did you make this yourself?").
 */
const SELLS = new RegExp(`(?<![\\p{L}])(?:${[
  "vad (är det |exakt |egentligen )*(som )?(du|ni) (egentligen |faktiskt |exakt )*(säljer|erbjuder|gör|jobbar med|håller på med|sysslar med)(?![\\p{L}])(?! (i|på|ikväll|idag|i dag|i helgen|nu|när|då)(?![\\p{L}]))",
  "vad (säljer|erbjuder|gör|jobbar|sysslar) (du|ni)(?![\\p{L}])( med)?(?! (i|på|ikväll|idag|i dag|i helgen|nu|när|då)(?![\\p{L}]))",
  "what (exactly |actually |is it that |is it |are |do |does )*(you|your (company|agency|business|team))( guys)?('re| are)? (actually |exactly |really )*(selling|sell|offering|offer|do)(?![\\p{L}])(?! (with|to|about|if|when|for fun)(?![\\p{L}]))",
  "what('s| is) (the|your) (offer|service|product|business)(?![\\p{L}])",
].join("|").replace(/ /g, "\\s+")})`, "iu");
export function asksWhatHeSells(text: string): boolean {
  const t = wordsOf(text);
  if (!t.includes("?") || OPT_OUT.test(t) || DECLINE.test(t)) return false;
  return SELLS.test(t);
}
/**
 * A question about the breakdown itself, asked after the offer: where/how they lose buyers, what he found. The breakdown (his Loom) is the
 * answer, so it is a yes to it (30 Nov 2026: Folke Ward's "På vilket sätt tappar jag köpare? Var?" was read as "unclear" and a typed
 * answer was drafted where his Loom should go).
 */
const ABOUT_BREAKDOWN = /(tappar|förlorar|missar)\s+(jag|vi|man)\s+(köpare|kunder|bokningar|affärer)|(?<![\p{L}])(var|hur|vart|vilket sätt|på vilket sätt)(?![\p{L}])[^?]{0,40}(tappar|förlorar|missar)|vad (har du|du har) (sett|hittat|kommit fram till)|vad (visar|säger) genomgången|(lose|losing|lost)\s+(buyers|customers|clients|sales|leads)|(where|how|in what way)(?![\p{L}])[^?]{0,40}(lose|losing)|what did you (find|see|notice)|what('s| is) (in )?the breakdown/iu;
export function asksAboutBreakdown(text: string): boolean {
  const t = wordsOf(text);
  if (!t.includes("?") || OPT_OUT.test(t) || DECLINE.test(t)) return false;
  return ABOUT_BREAKDOWN.test(t);
}
/**
 * Where that question is answered. Adam, 24 Nov 2026: "only if it's before I have sent the loom, then I explain it in the loom, otherwise I have
 * to answer the reply if it's after the loom." Before the Loom has gone out (cold, or a Loom owed): the Loom answers it, nothing is typed. Once
 * their page is out, or a call is booked: it is a reply he answers.
 */
export function loomAnswers(status: string | null | undefined, pageSentAt?: string | null): boolean {
  return ["sent", "yes", "loom_owed"].includes(status ?? "") && !pageSentAt;
}

/** A not-now ("inte intresserad just nu", "not interested at the moment", "maybe next year"): open, so it stays a reply for Adam to answer, never a no. */
export function isNotNow(text: string): boolean {
  const t = wordsOf(text);
  if (isDecline(text)) return false;
  return LATER.test(t) || (SOFT.test(t) && (OPT_OUT.test(t) || HOLD.test(t)));
}

// ── A mail server, not a person ──────────────────────────────────────────────────────────────────

/** What a mail server sends back when a mail did not arrive: Gmail's notice (English and Swedish) and Microsoft's. */
const BOUNCE_FROM = /mailer-daemon|postmaster@|mail delivery (subsystem|system)/i;
const BOUNCE_SUBJECT = /delivery status notification|undeliverable|undelivered|delivery (has )?failed|delivery failure|failure notice|returned mail|olevererbar|kunde inte levereras|levererades inte|leveransfel/i;
const BOUNCE_BODY = /\*\*\s*(address not found|adressen hittades inte|message not delivered|meddelandet levererades inte)\s*\*\*|your message (to \S+ )?(wasn[’']t|was not|couldn[’']t be|could not be) delivered|meddelandet levererades inte eftersom|delivery has failed to these recipients|\b[45]\d\d[ -][45]\.\d{1,3}\.\d{1,3}\b|recipient address rejected|recipientnotfound|the email account that you tried to reach (does not exist|is disabled|is inactive|is over quota)|no such user|user unknown/i;
/** Still trying ("Delivery Status Notification (Delay)"): not a bounce yet, and not a person either. */
const DELAY = /\(delay\)|delivery (has been |is )?(delayed|incomplete)|has been delayed|temporary problem delivering|will (retry|keep trying)|hasn[’']t been delivered yet|tillfälligt problem|försöker igen|försenad/i;

export interface MailLike { from?: string | null; subject?: string | null; body?: string | null }

/** A mail server writing about delivery: "bounce" (it failed for good) or "delay" (still trying). Null: a person wrote it, or their autoresponder. */
export function deliveryNotice(m: MailLike): "bounce" | "delay" | null {
  const body = (m.body ?? "").slice(0, 3000);
  if (!BOUNCE_FROM.test(m.from ?? "") && !BOUNCE_SUBJECT.test(m.subject ?? "") && !BOUNCE_BODY.test(body)) return null;
  return DELAY.test(`${m.subject ?? ""}\n${body}`) ? "delay" : "bounce";
}

/** A bounce is never a reply (12 Nov 2026: "Address not found" was saved as Reid Anders'tröm's, Sixten Thorn's and Daniel Ward's answer and stopped every follow-up). */
export const isBounce = (m: MailLike): boolean => deliveryNotice(m) === "bounce";

/**
 * Which of their addresses a bounce is about: the ones it names. It names none and they have one address: that one. It names only someone else (a colleague
 * on the thread): none of theirs. The server's own addresses and Adam's never count.
 */
export function bouncedAddresses(text: string, theirs: (string | null | undefined)[]): string[] {
  const mine = [...new Set(theirs.filter((a): a is string => !!a).map((a) => a.trim().toLowerCase()))];
  const named = new Set(((text ?? "").match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? []).map((a) => a.toLowerCase())
    .filter((a) => !/^(mailer-daemon|postmaster|no-?reply)@|@(google|googlemail|bjoornventures)\.com$/.test(a)));
  const hit = mine.filter((a) => named.has(a));
  return hit.length ? hit : !named.size && mine.length === 1 ? mine : [];
}

/**
 * The addresses and handles a person names in their own words (B0, 30 Nov 2026: Folke Ward wrote "@site-e775.example" on Facebook and it never
 * reached his card). Emails: every address in the text that is not Adam's or a robot's. Handles: "@name" not part of an email, 2-30 characters.
 */
export function namedContacts(text: string): { emails: string[]; handles: string[] } {
  const t = text ?? "";
  const emails = [...new Set((t.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? []).map((a) => a.toLowerCase().replace(/\.$/, ""))
    .filter((a) => !/^(mailer-daemon|postmaster|no-?reply)@|@(bjoornventures\.com|handle-05f87\.)/.test(a)))];
  const handles = [...new Set((t.match(/(?<![\p{L}\p{N}._%+-])@([a-z0-9._]{2,30})(?![\p{L}\p{N}@])/giu) ?? [])
    .map((h) => h.slice(1).toLowerCase().replace(/\.+$/, "")).filter((h) => h.length >= 2 && !/^(adam$|handle-05f87|bjoornventures)/.test(h)))];
  return { emails, handles };
}

/** Opening a mail, reading it and writing back takes a person longer than this. An autoresponder answers in seconds. */
export const TOO_FAST_S = 45;
/**
 * A machine wrote this mail, not a person: its headers say so, or it came back faster than anyone can read and answer. The reason in plain words, or null.
 * 16 Nov 2026: Next State's shared inbox answered Henrik Holmgren's first email in 9 seconds ("Tack för ditt mejl. Är du kund hos Next State? … Mejla Sam
 * Moss"). It was read as an assistant answering for him, and the machine's reply, opening "Hej Sam!", went to Henrik's own addresses.
 */
export function machineWrote(m: { auto?: boolean; at?: string | null }, ourMailAt?: string | null): string | null {
  if (m.auto) return "its headers say a machine sent it";
  const a = Date.parse(m.at ?? ""), b = Date.parse(ourMailAt ?? "");
  if (Number.isFinite(a) && Number.isFinite(b) && a >= b && a - b < TOO_FAST_S * 1000) return `it came ${Math.round((a - b) / 1000)} seconds after our email`;
  return null;
}

/** The first name an answer opens on ("Hej Sam!", "Tack Sam!", "Hi Joe,", "Thanks Joe!"), or null when it greets nobody by name ("Hej!", "Hi there"). */
export function greeted(body: string): string | null {
  const m = (body ?? "").trimStart().match(/^(?:hej|hejsan|hallå|tjena|hi|hello|hey|dear|tack|thanks|thank you)[ ,]+(\p{Lu}[\p{L}'’-]+)/iu);
  // the name has to start with a capital ("Tack så mycket" and "Hi there" greet nobody); the i flag is only for the greeting word
  return m && /^\p{Lu}/u.test(m[1]) ? m[1] : null;
}
const plain = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
/**
 * Who an emailed answer goes to. An answer that greets the person on the card (or nobody) goes to their addresses. One that greets someone else
 * (an assistant, a colleague) goes to that someone's address and to nobody else; with no address for them it is held, with the reason.
 * It never goes to the person: on 16 Nov 2026 "Hej Sam!" landed in Henrik Holmgren's own inbox six minutes after his first message.
 */
export function answerMailTo(body: string, person: { first_name?: string | null; full_name?: string | null; email?: string | null; emails?: (string | null)[] | null }, other?: string | null, lastIn?: string | null): { to: string[]; inThread?: true } | { hold: string } {
  const theirs = [...new Set([person.email, ...(person.emails ?? [])].filter((a): a is string => !!a).map((a) => a.trim().toLowerCase()))];
  const who = greeted(body);
  const names = [person.first_name, ...String(person.full_name ?? "").split(/\s+/)].filter((n): n is string => !!n).map(plain);
  if (!who || names.includes(plain(who))) return { to: theirs };
  const addr = (other ?? "").match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0]?.toLowerCase() ?? null;
  const first = person.first_name ?? String(person.full_name ?? "").split(/\s+/)[0] ?? "the person";
  // the one it greets wrote the last mail on the thread (their name signs it): the answer is a reply in that thread, which goes to the address
  // they wrote from. 25 Nov 2026: "Millie & Teamet på Centreco" wrote from info@ on Daniel Nash's thread; the answer "Hej Millie!"
  // was handed to Adam because nobody named Millie had an address
  const flat = (lastIn ?? "").replace(/<[^>]*>|https?:\/\/\S+/g, " ").replace(/\s+/g, " ").trim();
  const off = [...flat.matchAll(/(?:med )?(?:vänliga|varma|bästa) hälsningar|mvh|hälsningar|best regards|kind regards|warm regards|regards|cheers|best,|thanks,/gi)].pop();
  const signed = off ? flat.slice((off.index ?? 0) + off[0].length).slice(0, 60) : ""; // the signature after their sign-off, not a name they mention
  if (!addr && new RegExp(`(?<!\\p{L})${plain(who).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\p{L})`, "u").test(plain(signed))) return { to: theirs, inThread: true };
  if (!addr) return { hold: `written to ${who}, not to ${first}, and there is no address for ${who}` };
  if (theirs.includes(addr)) return { hold: `written to ${who}, but the only address for ${who} is ${first}'s own` };
  return { to: [addr] };
}

/** A yes somewhere in the reply, English or Swedish ("not sure" is not one; "kör" is left out, "hur kör ni?" is a question). Letters, not \b: \b breaks on å, ä and ö. */
export const YES_WORDS = /(?<!\p{L})(yes|yeah|yep|yup|(?<!not )sure|absolutely|definitely|of course|please do|send (it|me|over|that)|sounds (good|great)|go ahead|happy to|would love|i'd love|ja|japp|jajamen|gärna|absolut|skicka|låter (bra|kul|intressant)|visst|självklart|varsågod|toppen)(?!\p{L})/iu;

/** Why someone who only asked what he sells is on Record a Loom (the alert and the log say it in these words). */
export const SELLS_REASON = "asks what he sells: the Loom answers it";

/** Cheap deterministic pre-read. Catches the obvious cases without spending a model call. */
function quickRead(text: string, lastOurs?: string | null): ReplyRead | null {
  const t = text.toLowerCase();
  // "Yes I watched it" is not a yes: it answers the reminder. Before every yes rule below (17 Nov 2026, Emil Rask, Rhys Ward)
  if (watchedOnly(text, lastOurs)) return { intent: "unclear", reason: "they watched it: an answer to the reminder, not a yes to the breakdown" };
  // the chat list's count of unread messages is not their words: nothing to judge, his to open (16 Nov 2026, Brandco and Ludvig Sharp)
  if (countOnly(text)) return { intent: "unclear", reason: "only the count of new messages, their words are not shown" };
  // a mail server saying it never arrived is not a person's answer (the callers check first; this is the net under them)
  if (deliveryNotice({ body: text })) return { intent: "auto_reply", reason: "delivery notice from a mail server" };
  // Out-of-office is extremely common in August — it is NOT a no, and must not stop the sequence.
  if (/semester|out of (the )?office|autosvar|automatiskt svar|automatic reply|auto-?reply|auto-?response|frånvarande|tillbaka den|är på semester|ooo\b|away from (my desk|the office)|limited access to (my )?e-?mail|checking (these|my|this) (e-?mails?|inbox) (on a |once a )?(week|month|daily|sporadic|infrequent)|i am currently (out|away|travel|on leave)|i'm currently (out|away|travel|on leave)|will (respond|reply|get back)( to you)? (when|upon|on|after) (i|my) return|unmonitored (mailbox|inbox)|no longer (at|with|checking|monitoring)|handed off stewardship/.test(t)) {
    return { intent: "auto_reply", reason: "out-of-office / autoreply" };
  }
  // a page's instant reply on Facebook or Instagram (12 Nov 2026: Mattias Moss's page, "Hej, tack för att du kontaktat oss. Vi har fått ditt meddelande …")
  // 22 Nov 2026, Daniel Nash's page (Centreco): "Varmt tack för ditt meddelande! Om du har frågor är du välkommen att kontakta oss …"
  // was read as "unclear" and sat on Today as his to answer
  if (/we('ve| have) received your message|vi har (fått|tagit emot) ditt meddelande|tack för att du (har )?kontakta(t|r) oss|thanks? (you )?for (contacting|messaging) us|tack för ditt meddelande[!.]?\s+(om du har (några )?frågor|du är (varmt )?välkommen|vi återkommer|välkommen att kontakta oss)|thanks? (you )?(so much )?for your message[!.]?\s+(if you have (any )?questions|we('ll| will) (get back|be in touch|reply)|feel free to (contact|reach|email) us)/i.test(text)) {
    return { intent: "auto_reply", reason: "a page's instant reply" };
  }
  // a page saying nobody reads this inbox (13 Nov 2026, Erik Strid's Facebook page: "this inbox is not currently monitored so please copy your
  // message and send it in at: https://site-7f14.example/contact". It was read as "not now", sat four days on Today as his to answer, and held
  // every follow-up to him meanwhile)
  if (/(inbox|mailbox|account|page|address)\b[^.!?\n]{0,40}\b(is|are)(n.t| not| no longer)\s+(currently |actively |being )*monitored\b|\bunmonitored (inbox|mailbox|account|address)|(inkorg|brevlåd|adress|konto|mejl|mail)\S*[^.!?\n]{0,40}(bevakas|övervakas)\s+(inte|ej)(?![\p{L}])|(inkorg|brevlåd|adress|konto|mejl|mail)\S*[^.!?\n]{0,40}(inte|ej)\s+(bevakas|övervakas)|(inkorg|brevlåd|adress|konto)\S*[^.!?\n]{0,40}är\s+(inte|ej)\s+(längre\s+)?(bevakad|övervakad)/iu.test(text)) {
    return { intent: "auto_reply", reason: "an inbox nobody reads, answering by itself" };
  }
  // a shared inbox answering by itself (16 Nov 2026, Next State: "Tack för ditt mejl. Är du kund hos Next State? Ställ din fråga i din Slackkanal …")
  if (/är du (redan )?kund hos|are you (already )?an? (existing )?(customer|client) of|this is an automat|automatically generated|detta är ett automat|automatiskt genererat|do not reply to this (e-?mail|message)|svara inte på detta (mejl|mail|meddelande)|(we('ve| have) received|vi har (fått|tagit emot|mottagit)) (your|ditt|din) (e-?mail|request|enquiry|inquiry|ticket|mejl|mail|ärende|förfrågan)|ärendenummer|(ticket|case) (number|id|#)/i.test(text)) {
    return { intent: "auto_reply", reason: "a shared inbox answering by itself" };
  }
  // the no and the not-now before the yes: "Ja, men inte just nu" is a not-now, "Ja, ta bort mig" a no (12 Nov 2026)
  if (isExplicitNo(text)) return { intent: "no", reason: "explicit opt-out" };
  if (isNotNow(text)) return { intent: "not_now", reason: "not now: a time or a maybe" };
  // what he sells is what the Loom explains: Record a Loom, never a typed pitch (24 Nov 2026, Patrik Pike Lundgren)
  if (asksWhatHeSells(text)) return { intent: "interested", reason: SELLS_REASON };
  // a question about the breakdown after the offer is a yes to it: the Loom answers it (30 Nov 2026, Folke Ward)
  if (asksAboutBreakdown(text) && (lastOurs === undefined || askedIn(lastOurs) === "offer")) return { intent: "interested", reason: "asks about the breakdown: the Loom answers it" };
  // A yes is a yes TO something: the last thing we asked them there (17 Nov 2026, Adam: "actually see the conversation and not just put them in
  // the loom tab because they said yes, since it can be yes on another question"). Only a yes to the breakdown offer, or their own words asking
  // for it, is one by rule. A yes to another question of ours has its own answer; a yes to anything else is read with the conversation (below).
  // No conversation given at all (the old email flows, where the offer is the only question ever asked): as before.
  if (/^\s*(ja|japp|yes|yep|yeah|yup|absolut|gärna|skicka|kör|tumme upp|👍)(?![\p{L}])/u.test(t) || /^\s*(ja|yes)\s*[!.]?\s*$/.test(t)) {
    const asked: Asked | null = lastOurs === undefined ? "offer" : askedIn(lastOurs);
    const asksForIt = /(?<![\p{L}])(skicka|send|kör|go ahead|please do|shoot it|let'?s do it)(?![\p{L}])/u.test(t);
    if (asked === "file") return bareYes(text) || asksForIt ? { intent: "unclear", reason: "yes to the file offer: they want the video as a file, not the breakdown yet" } : null;
    if (asked === "offer" || asksForIt) return { intent: "interested", reason: "explicit yes" };
    if (asked === "someone_else" && bareYes(text)) return { intent: "unclear", reason: "yes, someone else handles their content: ask who" };
    if (asked === "book" && bareYes(text)) return { intent: "unclear", reason: "yes to booking a call" };
  }
  return null;
}

/**
 * Classify what a reply actually means. Deterministic first, `claude -p` ($0) for the rest.
 * Fails soft to `unclear` — an unread reply in the Inbox is recoverable, a wrongly-suppressed
 * prospect is not.
 */
/**
 * What our last message to them asked: the question a "yes" of theirs answers. Our own lines, so they are known by their words
 * (lib/outreach-templates, lib/answer-templates). "offer" wins when a message holds it, because it is always the last thing asked (the first
 * message, the close, and every answer of the machine end on it). Null: nothing of ours to read.
 */
export type Asked = "offer" | "seen" | "file" | "someone_else" | "book" | "other";
export function askedIn(ours: string | null | undefined): Asked | null {
  const t = (ours ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  if (!t) return null;
  if (/skickar över (den|det|genomgången)|skicka över (den|det|genomgången)|send (it|that|the breakdown) over|send over the breakdown|send you the breakdown|säg till så skickar|say the word and i'll send/.test(t)) return "offer";
  if (SEEN_REMINDER.test(t)) return "seen";
  if (/som fil|as a file/.test(t)) return "file";
  if (/någon annan som sköter|someone else (handling|who handles|taking care of)/.test(t)) return "someone_else";
  if (/(?<![\p{L}])(boka|book) (20|en tid|a time|a call|in )|cal\.com\//u.test(t)) return "book";
  return "other";
}

/** The one sentence of our message that carries its ask ("Want me to send it over?"), for showing next to their answer. */
export function askedLine(ours: string | null | undefined): string | null {
  const parts = (ours ?? "").split(/\n+|(?<=[.!?])\s+/).map((x) => x.trim()).filter((x) => x && !/^https?:\/\//i.test(x) && !/^["“]/.test(x));
  if (!parts.length) return null;
  const hit = [...parts].reverse().find((x) => askedIn(x) !== "other") ?? [...parts].reverse().find((x) => x.endsWith("?")) ?? parts[parts.length - 1];
  return hit.length > 110 ? `${hit.slice(0, 107).trimEnd()}…` : hit;
}

/** A yes and nothing else: "Yes", "Yep 👍", "Ja tack", "Absolut!". */
export function bareYes(text: string): boolean {
  const t = (text ?? "").replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, " ").replace(/\s+/g, " ").trim().toLowerCase();
  return /^(yes|yep|yeah|yup|yea|ya|sure|ok|okay|ja|japp|jajamen|jajamän|jo|jepp|absolut|gärna|visst)[ .!,]*(please|thanks|thank you|thx|tack|gärna)?[ .!]*$/.test(t);
}

/** The reminder "Have you had a chance to watch the video?", in the languages it goes out in. */
const SEEN_REMINDER = /hunnit (se|kolla|titta)|chance to (watch|see|look)/i;
/**
 * They say they watched it and nothing more: "Yes I watched it", "Watched it, thanks", "Ja har sett den"; or a bare yes ("Yep") when the
 * last thing we sent them there was the reminder that asks exactly that. An answer to the reminder, never a yes to the breakdown (17 Nov
 * 2026: Emil Rask's "Yes I watched it" and Rhys Ward's "Yep" both put them on Record a Loom). Anything more in the message ("yes send
 * it", "watched it and loved it", a question) is not this: it is read as before.
 */
export function watchedOnly(text: string, lastOurs?: string | null): boolean {
  const t = (text ?? "").replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, " ").replace(/\s+/g, " ").trim().toLowerCase();
  if (!t || t.length > 80) return false;
  const YES = "(?:yes|yep|yeah|yup|yea|ya|sure|ja|japp|jajamen|jajamän|jo|jepp|absolut)";
  const SAW = "(?:watched|seen|saw|sett|såg|kollat|kollade|tittat|tittade|kikat|kikade)";
  const said = new RegExp(`^(?:${YES}[ ,.!]*)?(?:i |i've |i have |i did |jag |jag har |har |det har jag[ ,.!]*)?(?:just |precis |nu )?(?:have |har )?${SAW}(?: it| the video| the clip| den| på den| videon| klippet)?[ ,.!]*(?:thanks|thank you|thx|tack så mycket|tack)?[ .!]*$`).test(t);
  const bare = new RegExp(`^(?:${YES}|i have|i did|jag har|det har jag|har jag)[ .!,]*(?:thanks|thank you|thx|tack)?[ .!]*$`).test(t);
  return said || (bare && SEEN_REMINDER.test(lastOurs ?? ""));
}

/** What the fixed rules alone say about a text, or null when it takes a reader (the hourly check re-reads what is waiting with today's rules). */
export const quickIntent = (text: string, lastOurs?: string | null): ReplyRead | null => quickRead(text, lastOurs);

/** `ctx.lastOurs`: the last thing we sent them where they wrote (a bare "yes" answers THAT, whatever it was). */
export async function readReply(p: ReplyPerson, body: string, ctx: { lastOurs?: string | null } = {}): Promise<ReplyRead> {
  const text = (body ?? "").trim();
  if (!text) return { intent: "unclear", reason: "empty body" };

  const quick = quickRead(text, ctx.lastOurs);
  if (quick) return quick;

  // the conversation it answers: what we last sent them there, and what that asked. A reply is read against it, never alone
  const ours = (ctx.lastOurs ?? "").trim();
  const asked = ours ? askedIn(ours) : null;
  const ASKED: Record<Asked, string> = { offer: "whether Adam should send the breakdown over", seen: "only whether they have WATCHED the video (not whether they want the breakdown)", file: "only whether they want the video as a FILE (not the breakdown)", someone_else: "whether someone else handles their content", book: "them to book a call", other: "something else (read it)" };
  const prompt =
`Classify this reply to a cold outreach message (email or DM). Adam made the recipient a short video and offered to send a breakdown of where their content loses buyers; the reply below is their answer.
${ours ? `
The last message Adam sent them there (their reply answers THIS):
"""
${ours.slice(0, 900)}
"""
That message asked ${ASKED[asked ?? "other"]}.
` : ""}
Reply (from ${p.full_name ?? "?"}${p.company ? ` at ${p.company}` : ""}):
"""
${text.slice(0, 1500)}
"""

Pick exactly one intent:
- "interested"  — a yes TO THE BREAKDOWN in so many words: they want it sent, or want to talk or book a call ("sure, send it", "sounds good, send it over", "let's talk"). A yes with a question attached is still a yes. A "yes" that answers a DIFFERENT question of Adam's (have you watched it, do you want the file, is someone else handling your content) is NOT this: pick "unclear" and say in the reason what they said yes to. ALSO this, with "asks_what_he_sells": true: they ask what Adam sells, does or offers, or what they would be buying ("what's the business here?", "vad är det för tjänst?"), with no decline beside it. Adam answers that in the breakdown video. NOT the price, NOT how or why he made the video, NOT who he is. ALSO this: after the breakdown offer, a question about the breakdown itself ("where do I lose buyers?", "how?", "what did you find?"): the breakdown is the answer.
- "not_now"     — open in principle but the timing is wrong (busy, back in September, ask me later)
- "no"          — declined, not a fit, or asked not to be contacted
- "auto_reply"  — out-of-office, vacation autoresponder, mailbox notice. Not a human answer.
- "unclear"     — anything else a person wrote: any other question without a yes ("did you do this yourself?", "what does it cost?", "is this automated?"), a comment, a redirect to a colleague. Adam answers these himself.

Be conservative: only pick "no" when the decline is unambiguous, because a "no" permanently suppresses them. If you are torn between "no" and "not_now", choose "not_now".

Return ONLY: {"intent":"...","reason":"<max 12 words>","asks_what_he_sells":false}${JSON_CONTRACT}`;

  try {
    const raw = await runClaude({ prompt, noMcp: true, timeoutMs: 60_000 });
    const parsed = extractJson<{ intent?: string; reason?: string; asks_what_he_sells?: boolean }>(raw);
    const valid: ReplyIntent[] = ["interested", "not_now", "no", "auto_reply", "unclear"];
    const intent = valid.includes(parsed.intent as ReplyIntent) ? (parsed.intent as ReplyIntent) : "unclear";
    const reason = (parsed.reason ?? "").slice(0, 120) || "classified";
    // the model's "no" is a kind or soft no: only their own explicit words (isExplicitNo, above) take anyone off, so this one is a reply for Adam (12 Nov 2026)
    if (intent === "no") return { intent: "unclear", reason: `soft no: ${reason}`.slice(0, 120) };
    // a question without a yes in it is a conversation for Adam to answer, never a Loom (12 Nov 2026: Grant Sharp's "did you reach out for
    // fitness stuff yourself or just doing outreach?" was read as a yes and put on the Looms tab instead of in front of Adam)
    // except the one question the Loom answers: what he sells (24 Nov 2026, in words the rule above did not know)
    if (intent === "interested" && parsed.asks_what_he_sells === true && text.includes("?")) return { intent: "interested", reason: SELLS_REASON };
    if (intent === "interested" && text.includes("?") && !YES_WORDS.test(text)) return { intent: "unclear", reason: `a question, not a yes: ${reason}`.slice(0, 120) };
    return { intent, reason };
  } catch {
    return { intent: "unclear", reason: "classifier unavailable" };
  }
}

/**
 * Persist a read and act on it.
 * - "no"          → suppressed forever + disqualified, so no future campaign can reach them.
 * - "auto_reply"  → the sequence RESUMES. An out-of-office is not an answer, and in August most
 *                   Swedish replies will be exactly this. Treating it as a reply would silently
 *                   kill the majority of the list.
 */
export async function applyReply(p: EmailProspect, body: string, read: ReplyRead): Promise<void> {
  await db.from("email_prospects").update({
    reply_body: body.slice(0, 20_000),
    reply_intent: read.intent,
    reply_intent_reason: read.reason,
  }).eq("id", p.id);

  // An inbound message ends the post-Loom cadence — the next scheduled nudge must never land on top
  // of an answer. A no stops it for good; anything else is a live conversation Adam takes over.
  // Only a no in their own explicit words suppresses (12 Nov 2026).
  const no = read.intent === "no" && isExplicitNo(body);
  if (p.loom_sent_at) await stopEmailLoomSequence(p.id, no ? "stopped" : "replied");

  if (no) {
    await db.from("email_suppression").upsert({ email: p.email, reason: "replied no" }, { onConflict: "email" });
    await db.from("email_prospects").update({ status: "disqualified", sequence_status: "stopped" }).eq("id", p.id);
    return;
  }

  if (read.intent === "auto_reply") {
    await db.from("email_prospects").update({
      status: "contacted",
      sequence_status: "active",
      replied_at: null,
    }).eq("id", p.id);
  }
}

/** Prospects who replied and are still owed a Loom — the "record these" queue. */
export async function loomQueue(): Promise<EmailProspect[]> {
  const { data } = await db
    .from("email_prospects")
    .select("*")
    .eq("status", "replied")
    .in("reply_intent", ["interested", "unclear", "not_now"])
    .is("loom_sent_at", null)
    .order("replied_at", { ascending: true });
  return (data ?? []) as EmailProspect[];
}

/**
 * Counts only, for the always-on Topbar badge. `head: true` means Postgres returns the count and
 * zero rows — no message bodies cross the wire, so this is safe to poll from every page.
 * `replies` deliberately excludes auto-replies and no's: an out-of-office is not something to act on.
 */
export async function inboxCounts(): Promise<{ replies: number; looms: number }> {
  const [replies, looms] = await Promise.all([
    db.from("email_prospects").select("*", { count: "exact", head: true })
      .eq("status", "replied").in("reply_intent", ["interested", "unclear", "not_now"]),
    db.from("email_prospects").select("*", { count: "exact", head: true })
      .eq("status", "replied").in("reply_intent", ["interested", "unclear", "not_now"])
      .is("loom_sent_at", null),
  ]);
  return { replies: replies.count ?? 0, looms: looms.count ?? 0 };
}

/** Everyone who has replied, newest first — the Inbox. */
export async function inbox(limit = 100): Promise<EmailProspect[]> {
  const { data } = await db
    .from("email_prospects")
    .select("*")
    .in("status", ["replied", "booked"])
    .order("replied_at", { ascending: false })
    .limit(limit);
  return (data ?? []) as EmailProspect[];
}
