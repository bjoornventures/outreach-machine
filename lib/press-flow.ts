// The button on their video page (4 Nov 2026). Adam: "then I can just see where they opened from and pressed … send the value page on the same
// platform … and then basically never stop sending follow-up messages to them once I have created the Loom and value page so that they book a call,
// and then I can have only one follow-up platform as well, the one they used to press the link and the button." Pure, so the page, the API and
// tests/press-flow.test.ts agree.
import type { Ch } from "@/lib/cadence";
import { laterStep } from "@/lib/crm";

export type Lang = "sv" | "en";
export type Via = "ig" | "li" | "fb" | "wa" | "x" | "em" | "co";
export type PressButton = "breakdown" | "how";

/** One link per platform: /c/<slug>/<via>. The end of the link is how we know where they opened it. */
export const VIA_OF: Record<Ch, Via> = { instagram: "ig", linkedin: "li", facebook: "fb", whatsapp: "wa", x: "x", email: "em", other: "co" };
export const CH_OF: Record<Via, Ch> = { ig: "instagram", li: "linkedin", fb: "facebook", wa: "whatsapp", x: "x", em: "email", co: "other" };
export const isVia = (v: unknown): v is Via => typeof v === "string" && Object.prototype.hasOwnProperty.call(CH_OF, v);
export const linkFor = (link: string, ch: Ch): string => `${link}/${VIA_OF[ch]}`;

export const BUTTON_LABEL: Record<Lang, Record<PressButton, string>> = {
  sv: { breakdown: "Ja, skicka genomgången", how: "Visa hur jag gör samma sak" },
  en: { breakdown: "Yes, send me the breakdown", how: "Show me how to do the same" },
};

/** What an answer in a chat said its platform was ("Instagram", "email", "dm"…), as a channel. */
export function chOfReply(on: string | null | undefined): Ch | null {
  const s = String(on ?? "").toLowerCase();
  if (/insta|^ig\b/.test(s)) return "instagram";
  if (/linked/.test(s)) return "linkedin";
  if (/face|messenger|^fb\b/.test(s)) return "facebook";
  if (/whats/.test(s)) return "whatsapp";
  if (/mail/.test(s)) return "email";
  if (/^x$|twitter/.test(s)) return "x";
  return null;
}

/** Their words, without the thread their email program pastes under them (Tage Ekström's reply on Looms was his two lines, then Adam's whole first email). */
export function replyOnly(text: string): string {
  const cut = text.search(/^\s*(_{5,}|-{5,}|>|(Från|From):\s|(Den|On)\s.{5,120}(skrev|wrote))/im);
  return (cut > 0 ? text.slice(0, cut) : text).trim();
}

/** Their words without the "X (x@y.se) wrote in their email thread:" line the email reader puts first when someone else wrote (lib/value-mail saidBy): a card names the writer itself. */
export const replyWords = (text: string | null | undefined): string => String(text ?? "").replace(/^(?:[^\n]{1,100} \([^()\s]+@[^()\s]+\)|[^\s@]+@[^\s@]+) wrote (?:in their email thread|by email):\s*/, "").trim();

/** The platforms someone can write back on, in the order the box shows them. */
export const REPLY_CHS: Ch[] = ["linkedin", "instagram", "facebook", "whatsapp", "email", "x"];

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/ø/gi, "o").replace(/æ/gi, "ae").toLowerCase();
/** A name the way he types it: "ohgren" finds Marsh, "clientc pet" finds Simon Hart. */
export function nameMatches(typed: string, ...hay: (string | null | undefined)[]): boolean {
  const words = plain(typed).split(/\s+/).filter(Boolean);
  const h = plain(hay.filter(Boolean).join(" "));
  return !!words.length && words.every((w) => h.includes(w));
}

/**
 * The app a phone opened the link inside. Those browsers can't save a file: the Download button does nothing (4 Nov 2026, Simon Hart, iPhone, LinkedIn app,
 * seven tries in two minutes, and he wrote back that it wouldn't download; on a Mac it works fine, so Adam couldn't see it). Null in a normal browser.
 */
export function inAppBrowser(ua: string): string | null {
  if (/LinkedInApp/i.test(ua)) return "LinkedIn";
  if (/Instagram/i.test(ua)) return "Instagram";
  if (/Messenger/i.test(ua)) return "Messenger";
  if (/FBAN|FBAV|FB_IAB|FBIOS/.test(ua)) return "Facebook";
  if (/TwitterAndroid|Twitter for/i.test(ua)) return "X";
  if (/WhatsApp/i.test(ua)) return "WhatsApp";
  return null;
}

/**
 * Where the Loom and the follow-ups go: the one platform they used, and WhatsApp as well if we happen to have the number. Someone who got an old link
 * has no platform on it, so they get every platform they were sent on and Adam picks.
 */
export function homeChannels(p: { pressedVia?: Via | null; replyOn?: string | null; sentOn?: string[]; hasWhatsapp?: boolean }): Ch[] {
  const one = p.pressedVia ? CH_OF[p.pressedVia] : chOfReply(p.replyOn);
  const list: Ch[] = one ? [one] : (p.sentOn ?? []).filter((c) => c !== "linkedin" || p.sentOn!.length === 1) as Ch[];
  if (p.hasWhatsapp && !list.includes("whatsapp")) list.push("whatsapp");
  return list;
}

/** Where someone past their yes stands, in words (the CRM's Looms section). */
export function loomStep(v: { loom_id?: string | null; page_sent_at?: string | null; page_fu_n?: number | null; checkin_at?: string | null; answered_at?: string | null; steps_status?: string | null; reply?: { at: string } | null; followups_off?: { why: string; until?: string | null } | null; later?: { until: string; gifts?: { what: string; sent_at?: string | null }[] } | null }, now = new Date(), days: number[] = PAGE_FOLLOWUP_DAYS): string {
  if (!v.loom_id) return "Record the Loom";
  if (!v.page_sent_at) return v.steps_status === "writing" ? "The page is being written" : "Send the page";
  if (v.reply?.at && v.reply.at > v.page_sent_at) return "They wrote back: answer them";
  if (v.later) return laterStep(v.later, now.getTime());
  // an off-switch always ends (12 Nov 2026): the row says when
  if (v.followups_off) return `No follow-ups${v.followups_off.until ? ` until ${new Date(`${v.followups_off.until}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : ""}${v.followups_off.why ? `: ${v.followups_off.why}` : ""}`;
  const n = v.page_fu_n ?? 0;
  const at = nextFollowupAt(v.page_sent_at, n, v.checkin_at, days, v.answered_at);
  if (at.getTime() <= now.getTime()) return `Follow-up ${n + 1}: send today`;
  return `Follow-up ${n + 1} on ${at.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Makassar" })}`;
}

/** Days after the page went out, then every week until they book or say no. */
// the first one two days after the page, not the next morning (6 Nov 2026, Adam on Tage: "it's been only 20 hours since I sent the Loom")
export const PAGE_FOLLOWUP_DAYS = [2, 3, 6, 10];
const DAY = 86_400_000;
const WEEK = 7 * DAY;
// sent at 20:00, the next one shows up the next morning, not at 20:00 the next day
const EARLY = 12 * 3_600_000;
/** He answered what they wrote: the next follow-up, before or after the Loom, waits this many days after his answer (12 Nov 2026). */
export const ANSWER_GAP_DAYS = 2;

/**
 * When follow-up n+1 is due. The days count from the page; a follow-up he sent late pushes the next one by the same gap, so a late one
 * never stacks the rest on top of it (7 Nov 2026: follow-up 1 sent on day 5 made follow-up 2, day 3, due that same evening).
 * `answeredAt`: he answered them. The count stays where it was and the next one comes two days after his answer, never sooner (12 Nov 2026,
 * Adam: the follow-ups are for when they don't reply; once he has answered and they go quiet, they carry on).
 */
export function nextFollowupAt(pageSentAt: string, n: number, lastAt?: string | null, days: number[] = PAGE_FOLLOWUP_DAYS, answeredAt?: string | null): Date {
  const sent = new Date(pageSentAt).getTime();
  const last = lastAt ? new Date(lastAt).getTime() : NaN;
  const answered = answeredAt ? new Date(answeredAt).getTime() + ANSWER_GAP_DAYS * DAY : NaN;
  const floor = Number.isFinite(answered) ? answered : -Infinity;
  if (n < days.length) {
    const onPlan = sent + days[n] * DAY;
    const afterLast = n > 0 && Number.isFinite(last) ? last + Math.max(0, days[n] - days[n - 1]) * DAY : -Infinity;
    return new Date(Math.max(onPlan, afterLast, floor) - EARLY);
  }
  // a weekly check-in counts its week from whatever he sent them last, his own answer or gift included, not two days after it
  // (24 Nov 2026: the story gifts to Axel Moss, Hugo Nash and Rhys Pryce on 21 Nov made "hur går det?" due on the 23rd;
  // the conversation check held it three times as crowding a gift they had not used yet)
  const answeredWeek = answeredAt ? new Date(answeredAt).getTime() + WEEK : -Infinity;
  return new Date(Math.max((Number.isFinite(last) ? last : sent) + WEEK, answeredWeek) - EARLY);
}
/**
 * When they last wrote to him after the breakdown went out, or null. Their words on the card: the reply waiting, or the ones he has answered.
 */
export function wroteSincePage(v: { page_sent_at?: string | null; reply?: { at?: string | null } | null; reply_history?: ({ at?: string | null } | null)[] | null }): string | null {
  if (!v.page_sent_at) return null;
  const sent = Date.parse(v.page_sent_at);
  return [v.reply, ...(v.reply_history ?? [])].map((h) => h?.at).filter((a): a is string => !!a && Date.parse(a) > sent).sort().pop() ?? null;
}
/**
 * The automatic weekly check-in (everything past the plan's own steps) does not go to someone who has written to him since the breakdown.
 * His answer on 17 Nov 2026 to "Stop the automatic weekly check-in for people who have written back after the Loom?": stop. It was asked
 * after "Hej Robin, hur går det? Har dina sociala medier växt något?" went to Robin Sandberg a week after he had said how well they
 * convert. The plan's own steps still carry on after his answer (his rule of 12 Nov); once those are done and they have written, what goes
 * next is one follow-up written from what they said, on Today for one press (lib/moves followMoves).
 */
export const checkinStopped = (v: Parameters<typeof wroteSincePage>[0] & { page_fu_n?: number | null }, days: number[] = PAGE_FOLLOWUP_DAYS): boolean =>
  (v.page_fu_n ?? 0) >= days.length && !!wroteSincePage(v);

export const followupDue = (pageSentAt: string, n: number, lastAt: string | null | undefined, now = new Date(), days: number[] = PAGE_FOLLOWUP_DAYS, answeredAt?: string | null): boolean =>
  nextFollowupAt(pageSentAt, n, lastAt, days, answeredAt).getTime() <= now.getTime();

/** The words, from the Follow-ups page when he has set them. {name} and {url} are filled here; past the list come the weekly lines, taking turns. */
export function followupWords(n: number, lang: Lang, list: string[], checkIn: string | string[], v: { name: string; url: string; bring?: string }): string {
  const weekly = Array.isArray(checkIn) ? checkIn : [checkIn];
  return fillWords(list[n] ?? weekly[Math.max(0, n - list.length) % weekly.length], { name: v.name, url: v.url, bring: v.bring ?? "" });
}

/** His calendar (14 Nov 2026, Adam: "easier to just send the Calendly link so they can book right away instead of going in there again and scroll down"). */
export const CAL_LINK = "https://cal.com/your-handle/20-min-intro";
/** {name} {url} {bring} {cal} filled, and the spaces an empty one leaves behind taken out. */
export const fillWords = (tpl: string, v: { name: string; url: string; bring: string }): string =>
  tpl.replace(/\{name\}/g, v.name).replace(/\{bring\}/g, v.bring.trim()).replace(/\{url\}/g, v.url).replace(/\{cal\}/g, CAL_LINK)
    .replace(/[ \t]{2,}/g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n[ \t]+/g, "\n").trim();

/** "Jag skickade den {where}": where the page went, in the intro on a platform he hasn't written on. */
const WHERE: Record<Lang, Partial<Record<Ch, string>>> = {
  sv: { email: "på mejlen", instagram: "på Instagram", linkedin: "på LinkedIn", facebook: "på Facebook", whatsapp: "på WhatsApp", x: "på X" },
  en: { email: "by email", instagram: "on Instagram", linkedin: "on LinkedIn", facebook: "on Facebook", whatsapp: "on WhatsApp", x: "on X" },
};
type Seen = {
  sent_on?: Record<string, string> | null; pressed?: { via?: string | null } | null; reply?: { channel?: string | null } | null;
  cadence?: { done?: Record<string, { at?: string; skipped?: boolean; closed?: boolean }> } | null;
};

/** The P: keys: where the page link went. The first one is where the page itself went; a later one is a follow-up that carried the link to another platform. */
const pageKeys = (v: Seen) => Object.entries(v.cadence?.done ?? {}).filter(([k, d]) => k.startsWith("P:") && !d.skipped).sort((a, b) => String(a[1].at ?? "").localeCompare(String(b[1].at ?? "")));

/** Where the page went: the platform he sent it on (P:email, kept since 6 Nov 2026), before that the one they pressed or wrote back on. */
export function pageWentOn(v: Seen): Ch | null {
  const p = pageKeys(v)[0];
  if (p) return p[0].slice(2) as Ch;
  const via = v.pressed?.via;
  return (isVia(via) ? CH_OF[via] : null) ?? chOfReply(v.reply?.channel);
}

/**
 * Every platform the page link has been on. `now` is a follow-up's own key (L2:whatsapp): the link that follow-up carried is recorded at the same moment (P:whatsapp),
 * and for the rest of the day the card still shows the words that went out, so that one doesn't count here.
 */
export function pageChannels(v: Seen, now?: string): Ch[] {
  const nowAt = now ? v.cadence?.done?.[now]?.at : undefined;
  const ps = pageKeys(v).filter(([, d]) => !(nowAt && d.at === nowAt)).map(([k]) => k.slice(2) as Ch);
  if (ps.length) return [...new Set(ps)];
  const w = pageWentOn(v);
  return w ? [w] : [];
}

/**
 * He has never written to them on this platform: no first message there, the page went somewhere else, no earlier follow-up there, and they never wrote
 * to him there (6 Nov 2026, Axel Moss on WhatsApp: "it's weird to send and ask if they have seen the breakdown without anything in it"). `now` is this
 * follow-up's own key (L2:whatsapp): pressing it keeps the intro on the card for the rest of the day.
 */
export function firstTimeOn(ch: Ch, v: Seen, now: string): boolean {
  if (ch !== "linkedin" && v.sent_on?.[ch]) return false;
  if (pageChannels(v, now).includes(ch) || chOfReply(v.reply?.channel) === ch) return false;
  const nowAt = v.cadence?.done?.[now]?.at;
  return !Object.entries(v.cadence?.done ?? {}).some(([k, d]) => k !== now && !(nowAt && k.startsWith("P:") && d.at === nowAt)
    && k.endsWith(`:${ch}`) && !d.skipped && !d.closed && /^(\d+|L\d+|P)$/.test(k.split(":")[0]));
}

/**
 * The page link never went on this platform, though he has written to them there (9 Nov 2026: Arvid Nash asked for the breakdown by email, his first message had
 * also gone on WhatsApp, and Send today offered "Hunnit kolla på genomgången?" on WhatsApp, where he never had the link). Not known where the page went: no.
 */
export function pageMissingOn(ch: Ch, v: Seen, now: string): boolean {
  const on = pageChannels(v, now);
  return !!on.length && !on.includes(ch);
}

/** "Genomgången ligger i din mejl": where the page is, on a platform where it never went. */
const WHERE_IN: Record<Lang, Partial<Record<Ch, string>>> = {
  sv: { email: "i din mejl", instagram: "i dina meddelanden på Instagram", linkedin: "i dina meddelanden på LinkedIn", facebook: "i Messenger", whatsapp: "på WhatsApp", x: "i dina meddelanden på X" },
  en: { email: "in your email", instagram: "in your Instagram messages", linkedin: "in your LinkedIn messages", facebook: "in Messenger", whatsapp: "on WhatsApp", x: "in your X messages" },
};
/** The link again on a platform where the page never went (9 Nov 2026). {name} {where} {url}; `elsewhere` when it isn't known where it went. */
export const LINK_AGAIN: Record<Lang, { known: string; elsewhere: string }> = {
  sv: { known: "Hej {name}! Genomgången ligger {where}, och här är den också: {url}", elsewhere: "Hej {name}! Jag skickar genomgången hit också: {url}" },
  en: { known: "Hey {name}! The breakdown is {where}, and here it is too: {url}", elsewhere: "Hey {name}! Sending the breakdown here too: {url}" },
};
export const linkAgainWords = (lang: Lang, v: { name: string; url: string; where: Ch | null }): string => {
  const where = v.where ? WHERE_IN[lang][v.where] : undefined;
  return (where ? LINK_AGAIN[lang].known.replace("{where}", where) : LINK_AGAIN[lang].elsewhere).replace("{name}", v.name).replace("{url}", v.url);
};

type Booking = Seen & { page_fu_n?: number | null; book_line?: { text: string; fu?: number; sent_fu?: number } | null; followups_off?: unknown; carousel_loom_fu?: number; times_fu?: number };
/**
 * Which follow-up after the Loom is the booking one ("Boka 20 minuter längst ner på sidan…", follow-up 1's words with their sentence). Follow-up 1 for everyone,
 * and the Mac's sentence is written for follow-up 1. Adam's own sentences for the Looms with the old ending go in whatever follow-up is next, once (9 Nov 2026:
 * several were past follow-up 1), and stay on the one they went out in.
 */
export function bookingFu(v: Booking): number | null {
  if (v.followups_off) return null;
  const b = v.book_line;
  if (b?.fu) return b.fu;
  if (b) return b.sent_fu ?? (v.page_fu_n ?? 0) + 1;
  return 1;
}

/**
 * T44 (2 Dec 2026): the follow-up after the Loom that offers two real free times from his calendar instead of the link again: an easy yes
 * (17 Swedes got the Loom, 11 played it, 10 had the calendar on screen, 3 booked). Once: the first follow-up after the booking one that is not
 * the carousel's, or `times_fu` when it was set for someone already past that point.
 */
export function timesFu(v: Booking): number | null {
  if (v.followups_off) return null;
  if (typeof v.times_fu === "number") return v.times_fu;
  const b = bookingFu(v);
  if (!b) return null;
  let fu = b + 1;
  if (fu === v.carousel_loom_fu) fu++;
  return fu;
}
/** His two-times ask: plain, one line, they answer with a word. {name} {a} {b} */
export const TIMES_WORDS: Record<Lang, string> = {
  sv: "Hej {name}! Passar {a} eller {b} för 20 minuter? Säg vilken så skickar jag en inbjudan.",
  en: "Hey {name}! Would {a} or {b} work for 20 minutes? Tell me which and I'll send an invite.",
};

/**
 * The words on one platform's button for follow-up `fu` after the Loom. In order: a platform he never wrote on gets the intro (`intro`, NEW_PLATFORM); a platform
 * where the page never went gets the link and where the page is, and on the booking follow-up the booking words after it, as one message (no second link); everywhere
 * else the follow-up of the day, follow-up 1's words with their sentence on the booking one. `plan.list[0]` is the booking words.
 */
export function afterLoomWords(o: { ch: Ch; fu: number; v: Booking; lang: Lang; plan: { list: string[]; weekly: string[] }; name: string; url: string; intro: string; carousel?: { link: string; tpl: string } | null; times?: [string, string] | null }): string {
  const { ch, fu, v, lang, plan, name, url } = o;
  const key = `L${fu}:${ch}`;
  if (firstTimeOn(ch, v, key)) return introWords(o.intro, lang, { name, url, where: pageWentOn(v) });
  const booking = fu === bookingFu(v);
  const bring = booking ? v.book_line?.text ?? "" : "";
  const words = (link: string) => (booking && plan.list[0] ? fillWords(plan.list[0], { name, url: link, bring }) : followupWords(fu - 1, lang, plan.list, plan.weekly, { name, url: link }));
  if (pageMissingOn(ch, v, key)) {
    const again = linkAgainWords(lang, { name, url, where: pageWentOn(v) });
    return booking ? `${again}\n\n${words("")}` : again;
  }
  // T5 (2 Dec 2026): something new after the Loom, a gift: his carousel from their own posts, once, in his own first-message words
  // ("jag har gjort en karusell åt dig / länk / Använd den gärna!"); never on the booking follow-up
  if (o.carousel && !booking && v.carousel_loom_fu === fu) return carouselGiftWords(o.carousel.tpl, name, o.carousel.link);
  // T44: two real free times, once; no times from Cal.com → the follow-up of the day as before
  if (o.times && !booking && fu === timesFu(v)) return TIMES_WORDS[lang].replace("{name}", name).replace("{a}", o.times[0]).replace("{b}", o.times[1]);
  return words(url);
}

/** The gift lines of his first message, said about the carousel (`tpl` = FIRST_CAROUSEL[lang]; the part before the breakdown offer), with the carousel link. */
export const carouselGiftWords = (tpl: string, name: string, link: string): string =>
  tpl.split(/\n\s*\n/)[0].replace(/\{name\}/g, name).replace(/\{link\}/g, link).replace(/[ \t]+\n/g, "\n").trim();

/** The intro: who he is, the breakdown they asked for, where it went, the link. {name} {where} {url}. */
export const introWords = (tpl: string, lang: Lang, v: { name: string; url: string; where: Ch | null }): string =>
  tpl.replace(/\{name\}/g, v.name).replace(/\{url\}/g, v.url).replace(/\{where\}/g, (v.where && WHERE[lang][v.where]) || (lang === "sv" ? "tidigare" : "earlier"));

/** On Send today a follow-up after the Loom has step 100 + its number, so it sits with the other follow-ups and never meets a round of the first message. */
export const LOOM_STEP = 100;
