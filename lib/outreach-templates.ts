// The Dream 100 messages in Adam's own words (30 Oct 2026). Adam: "the opener should be that I created a video for
// them, that they are free to use, then a link and ask about the breakdown. Literally look at my three messages I had
// for the LinkedIn outreach and basically replicate them. Maybe not follow-up one, but follow-up two we should
// replicate." So these mirror lib/message-template.ts (the LinkedIn banner campaign) with the clip in the banner's place.
//
// Defaults only: the live words are the templates on the Process page (playbook.templates / sequence[i].sv|en).
// Placeholders: {name} first name · {video} the title of their video · {link} the clip link (its line disappears on
// channels where the video file goes with the message) · {cta} the ask.

import type { Ch, CadenceStep } from "@/lib/cadence";
import { PAGE_FOLLOWUP_DAYS, linkFor } from "./press-flow";

export type Lang = "sv" | "en";

/**
 * One language per person, everywhere: the words, the video page, the value page, the Looms tab, the follow-ups. The list decides (4 Nov 2026, Adam: "for
 * people in the Swedish outreach system, both of the pages are in Swedish, of course"), unless he picked the language by hand (lang_locked).
 */
export function langOf(p: { market?: string | null; language?: string | null; lang_locked?: boolean | null }): Lang {
  if (p.lang_locked) return p.language === "en" ? "en" : "sv";
  if (p.market === "en" || p.market === "sv") return p.market;
  return p.language === "en" ? "en" : "sv";
}

export const FIRST_TEMPLATE: Record<Lang, string> = {
  sv: `Hej {name}, jag har gjort en video åt dig från din video "{video}"
{link}
Använd den gärna!

Jag har också gjort en genomgång av var ditt innehåll tappar köpare och hur du tar nästa steg

{cta}`,
  en: `Hey {name}, I just made a video for you from your video "{video}"
{link}
Feel free to use it!

I also made you a breakdown of where your content is leaking buyers and what to do next to scale

{cta}`,
};

// 5 Nov 2026: tried "I can also record…" and "Say yes and I'll record…", then back to these words. Adam: "it doesn't really make sense to go from the video and saying it's yours …
// and then directly just say yes if you want a breakdown. It has to be like a reason." They got 3 yeses from the first 11. It says done: the findings are on the card, the Loom follows a yes.
/** No clip could be made (no usable video): the breakdown is the gift. */
export const FIRST_NO_CLIP: Record<Lang, string> = {
  sv: `Hej {name}, jag har gjort en genomgång av var ditt innehåll tappar köpare och hur du tar nästa steg

{cta}`,
  en: `Hey {name}, I made you a breakdown of where your content is leaking buyers and what to do next to scale

{cta}`,
};

/** Follow-up 1 has no template (Adam: "maybe not follow up one"): Claude writes ONE line in its style. */
export const FU1_PURPOSE = `ONE or two short sentences, no question and no ask, in the style of Adam's LinkedIn follow-up 1 ("Det svåra är inte att se bra ut när någon hittar dig. Det svåra är att tillräckligt många gör det."): the most telling leak from their breakdown, said as an insight about their buyers, specific to them. No greeting, no sign-off.`;

export const FU2_TEMPLATE: Record<Lang, string> = {
  sv: `Sista meddelandet från mig.

En genomgång av var ditt innehåll tappar köpare och vad du kan göra för att fler ska hitta dig och höra av sig. Du kommer inte bli besviken.

{cta_short}

Och så avslutar jag med Henry Fords ord:
"Check every offer because it could be the offer of your life."`,
  en: `Last message from me.

A breakdown of where your content is leaking buyers and what you can do so more people find you and get in touch. You won't be disappointed.

{cta_short}

And I'll close with Henry Ford's words:
"Check every offer because it could be the offer of your life."`,
};

/**
 * The ask, the same on every channel. Adam, 2 Nov 2026: "Why would I ask for their WhatsApp? The first message is just sending
 * the video over and then asking if I should send the value page."
 */
const CTA: Record<Lang, { cta: string; short: string }> = {
  sv: { cta: "Vill du att jag skickar över den?", short: "Säg till så skickar jag över den." },
  en: { cta: "Want me to send it over?", short: "Say the word and I'll send it over." },
};

// Adam, 30 Oct: "for the email, it's very similar to the first message … we just need a subject line. I created a video for you."
export const SUBJECT: Record<Lang, string> = { sv: "Din nästa video är klar att posta", en: "Your next video is ready to post" };

// ── no video could be made ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// The first message then offers the breakdown alone (FIRST_NO_CLIP). Everything after it was still written for the video: on 16 Nov 2026 the
// seven Swedes held without a video (Patrik Vik, Wade Boyd, …) had the email subject "Din nästa video är klar att posta", follow-up 1
// "Har du hunnit se videon?" and follow-up 2 "Vill du ha videon som fil istället?". Nobody had been sent them yet (a no-video card only goes
// out on his say). Nothing in a no-video sequence may speak of a video: the subject is the breakdown's, the first follow-up that asks about the
// video becomes a plain reminder, and any other one that speaks of the video is left out.
// THESE WORDS ARE NOT ADAM'S YET: they are shown to him on Today (decision "sv-no-video") and go to nobody before he says yes to them.
export const SUBJECT_NO_CLIP: Record<Lang, string> = { sv: "Din genomgång är klar", en: "Your breakdown is ready" };
export const FU_NO_CLIP: Record<Lang, string> = { sv: "Har du hunnit se mitt meddelande?", en: "Have you had a chance to see my message?" };
const SPEAKS_OF_VIDEO = /\bvideo(n|r|rna|s)?\b|\bklipp(et|en)?\b|\bclips?\b|\breel(en|s)?\b/i;
/** The follow-ups for someone with no video: the same list, without a word about a video. */
export function noClipFollowups<T extends { sv?: string | null; en?: string | null }>(fus: T[], lang: Lang): T[] {
  let reminded = false;
  const out: T[] = [];
  for (const f of fus) {
    const t = f[lang];
    if (!t || !SPEAKS_OF_VIDEO.test(t)) { out.push(f); continue; }
    if (!reminded) { out.push({ ...f, [lang]: FU_NO_CLIP[lang] }); reminded = true; }
  }
  return out;
}

// ── the carousel gift ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// No video to cut from, but good photos of him and words of his own: the carousel is the gift (27 Nov 2026, Adam: "we can use this to hammer outreach").
// The messages are his video words with the carousel in the video's place, the same 4 Nov shape: what I made, post it, the link, the breakdown, the ask.
// Never a word about a video. The Process page's words stay the source: a change there carries over here.
const CAROUSEL_SWAP: Record<Lang, [RegExp, string][]> = {
  sv: [
    [/\bDin nästa video\b/g, "Din karusell"], [/\bvideon som fil\b/g, "bilderna som filer"], [/lägga upp den direkt/g, "lägga upp dem direkt"],
    [/\ben video\b/g, "en karusell"], [/\bse videon\b/g, "se karusellen"], [/\bvideon\b/g, "karusellen"], [/\bvideo\b/g, "karusell"], [/\bklippet\b/g, "karusellen"],
  ],
  en: [
    [/\bYour next video\b/g, "Your carousel"], [/\bthe video as a file\b/g, "the slides as files"], [/post it straight away/g, "post them straight away"],
    [/\ba video\b/g, "a carousel"], [/\bwatch the video\b/g, "see the carousel"], [/\bthe video\b/g, "the carousel"], [/\bvideo\b/g, "carousel"], [/\bthe clip\b/g, "the carousel"],
  ],
};
/** His video words, said about the carousel. */
// " från din video "{video}"" names the video it was cut from: a carousel has none, so the phrase goes before the swap (30 Nov 2026: the swap
// turned it into "från din karusell "{karusell}"", a placeholder nothing fills)
export const asCarousel = (text: string, lang: Lang): string =>
  CAROUSEL_SWAP[lang].reduce((t, [re, to]) => t.replace(re, to), text.replace(/ (från|from) (ditt klipp|din video|your clip|your video) "\{video\}"/g, "").replace(/\{video\}/g, ""));
export const FIRST_CAROUSEL: Record<Lang, string> = { sv: asCarousel(FIRST_TEMPLATE.sv, "sv"), en: asCarousel(FIRST_TEMPLATE.en, "en") };
/** The follow-ups for a carousel: the same list, every video word turned into the carousel. */
export function carouselFollowups<T extends { sv?: string | null; en?: string | null }>(fus: T[], lang: Lang): T[] {
  return fus.map((f) => (f[lang] ? { ...f, [lang]: asCarousel(f[lang] as string, lang) } : f));
}

/**
 * Where the clip goes as a FILE (the text then says "this one" and carries no link) and where it has to be a link.
 * Instagram stays a link: a stranger's first DM lands in message requests, where a video often cannot go.
 */
// 4 Nov 2026: a link on every platform. With a file they never reach the page with the button, and the link says which platform they came from.
export const VIDEO_FILE: Record<Ch, boolean> = { whatsapp: false, facebook: false, linkedin: false, instagram: false, email: false, x: false, other: false };

export function render(tpl: string, lang: Lang, ch: Ch, v: { name: string; video: string | null; link: string | null }): string {
  const ask = CTA[lang];
  let t = tpl;
  // the {link} line: gone where the file travels (or no link exists), its own line elsewhere
  // the end of the link says which platform they opened it on (lib/press-flow)
  const link = v.link && !VIDEO_FILE[ch] ? linkFor(v.link, ch) : "";
  t = t.replace(/^[ \t]*\{link\}[ \t]*\n?/m, link ? `${link}\n` : "").replace(/\{link\}/g, link);
  t = t.replace(/\{name\}/g, v.name).replace(/\{cta_short\}/g, ask.short).replace(/\{cta\}/g, ask.cta);
  t = v.video ? t.replace(/\{video\}/g, v.video) : t.replace(/ (från|from) (ditt klipp|din video|your clip|your video) "\{video\}"/g, "").replace(/\{video\}/g, "");
  return t.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * The moment they say yes, on the platform they said it on. Adam, 2 Nov 2026: "a quick yes in the platform that we're messaging on.
 * And then once they have said yes, I ask for their WhatsApp so I can send the value page there." Alessandro's "shoot over your
 * WhatsApp, and I'll send it" (6 Sep), one step later. The Loom is only for people who give the number.
 */
export const AFTER_YES: Record<Lang, string> = {
  sv: "Perfekt. Vad är ditt WhatsApp-nummer? Jag skickar den dit i dag.",
  en: "Perfect. What's your WhatsApp? I'll send it there today.",
};

/** The page, on WhatsApp, once the Loom is on it. */
// his words, 7 Nov 2026: "Change the message to be like this for all of them"; 11 Nov: "Perfect, here's the breakdown" ("that's how I would write it"), never their name
export const PAGE_READY: Record<Lang, string> = {
  sv: "Underbart, här är genomgången: {url}",
  en: "Perfect, here's the breakdown: {url}",
};

/**
 * Every week on WhatsApp after that (Adam, 2 Nov 2026: "a follow-up system there with WhatsApp"). Alessandro, 6 Sep: "If you have 20 or 30
 * people on WhatsApp, just by following up on a weekly basis and saying 'hey, how is it going, have you been growing?' it's going to land you a client."
 */
export const CHECK_IN: Record<Lang, string> = {
  sv: "Hej {name}, hur går det? Har det växt något?",
  en: "Hey {name}, how's it going? Have you been growing?",
};

/**
 * After the Loom, the first message on a platform he has never written to them on (WhatsApp from a number on the card, 6 Nov 2026, Axel Moss): who he is,
 * the breakdown they asked for in the first message's words, where it went, the link again. Editable on the Follow-ups page (step reply, templates sv/en).
 */
export const NEW_PLATFORM: Record<Lang, string> = {
  sv: "Hej {name}! Adam här, jag som gjorde videon åt dig.\nDu bad om genomgången av var du tappar köpare och hur du kan fixa det. Jag skickade den {where} och skickar länken här också:\n{url}",
  en: "Hey {name}! Adam here, the one who made the video for you.\nYou asked for the breakdown of where you're losing buyers and how to fix it. I sent it {where} and I'm sending the link here too:\n{url}",
};

/** Follow-up 1 to the first message, the same for everyone like his LinkedIn follow-up 1 (6 Nov 2026: the line written per person "is just not good"). */
export const FU1_TEMPLATE: Record<Lang, string> = {
  sv: "Det svåra är inte att se bra ut när någon hittar dig. Det svåra är att tillräckligt många gör det.",
  en: "Looking good when someone finds you is the easy part. Getting enough people there is the hard one.",
};

/** Every email ends with a way out (Adam, 2 Nov 2026: no address in the emails, "but an opt-out we should definitely do"). Any reply stops the rounds. */
export const OPT_OUT: Record<Lang, string> = {
  sv: "Vill du aldrig se mina mejl igen, säg bara nej.",
  en: "If you never want to see my emails again, just say no.",
};
const OLD_OPT_OUT = ["Vill du inte att jag hör av mig igen räcker det att du säger till.", "If you'd rather I don't write again, just say so.", "Vill du aldrig se mina mejl igen räcker det att du säger nej."];
/** Stored words written before 4 Nov carry the old line. */
export const withCurrentOptOut = (body: string, lang: Lang): string => OLD_OPT_OUT.reduce((b, o) => b.replace(o, OPT_OUT[lang]), body);

/**
 * After the page went out, on the one platform they used, until they book or say no (4 Nov 2026, Adam: "basically never stop sending follow-up messages … so
 * that they book a call"). Days in lib/press-flow; past these it is CHECK_IN every week. His own lines where he has them: the landing check, and "Boka, eller
 * säg åt mig att sluta. Båda funkar. Tystnad gör det inte." Editable on the Process page, step Pressed → Loom.
 */
// Follow-up 1 tells them to book, and says one thing he'll bring to the call, about them (9 Nov 2026, Adam's mentor: "don't ask, tell them … book your call below,
// we'll chat this week"). {bring} is that sentence, per person (value_plan.book_line).
export const BOOK_CALL: Record<Lang, string> = {
  // 14 Nov 2026: his calendar link, not "längst ner på sidan", and his own sentence: the call is for understanding them, what he makes comes after
  sv: "Hej {name}! Boka 20 minuter här, så hörs vi den här veckan: {cal}\n\nJag vill förstå hur ni konverterar kunder idag, så att jag kan skapa något anpassat åt er som ni verkligen behöver.",
  en: "Hey {name}! Book 20 minutes here and we'll talk this week: {cal}\n\nI want to understand how you convert clients today, so I can build something tailored to you that you actually need.",
};
export const AFTER_PAGE: Record<Lang, string[]> = {
  sv: [
    BOOK_CALL.sv,
    "{name}, allt under videon på sidan är ditt. Använd det även om vi aldrig pratar.",
    "{name}, 20 minuter. Jag vill förstå din verksamhet först, så att det jag bygger är något du faktiskt behöver och inte en gissning. Välj en tid här: {cal}",
    "{name}, boka en tid eller säg åt mig att sluta. Båda funkar. Tystnad gör det inte. {url}",
  ],
  en: [
    BOOK_CALL.en,
    "{name}, everything under the video on the page is yours. Use it even if we never talk.",
    "{name}, 20 minutes. I want to understand your business first, so what I build is something you actually need and not a guess. Pick a time here: {cal}",
    "{name}, book a time or tell me to stop. Both work. Silence doesn't. {url}",
  ],
};
/** The follow-ups after the Loom as he keeps them on the Follow-ups page, these defaults until he has saved his own. A row marked weekly repeats, in turn, after the numbered ones. */
export function afterLoomPlan(seq: { day?: number; what?: string; sv?: string; en?: string }[] | null | undefined, lang: Lang): { days: number[]; list: string[]; weekly: string[] } {
  const rows = seq ?? [];
  const steps = rows.filter((s) => s.what !== "weekly");
  const weekly = rows.filter((s) => s.what === "weekly").map((s) => s[lang] || s.sv || s.en || "").filter(Boolean);
  return {
    days: steps.length ? steps.map((s) => Math.max(0, Number(s.day) || 0)) : PAGE_FOLLOWUP_DAYS,
    list: steps.length ? steps.map((s) => s[lang] || s.sv || s.en || "") : AFTER_PAGE[lang],
    weekly: weekly.length ? weekly : [CHECK_IN[lang]],
  };
}
export const emailBody = (text: string, lang: Lang): string => `${text}\n\n${OPT_OUT[lang]}`;

/**
 * The signature instead of an "Adam" line (Adam, 4 Nov 2026: "the signature is much more professional"). Every email the machine sends gets it
 * in sendEmail. The ones he sends by hand get the same lines from his Gmail signature, so the stored words carry none, or he would have two.
 */
export const EMAIL_SIGNATURE = "Adam Bjöörn founder | Bjoorn Ventures\n\nEmail: you@yourbrand.example\nWebsite: yourbrand.example";
/** Takes out a line that is only his name, as words written before 4 Nov have. */
export const withoutSignOff = (body: string): string => body.replace(/\n\n\/?Adam(?=\n\n|\s*$)/g, "");
export const signed = (body: string): string => (body.includes(EMAIL_SIGNATURE) ? body : `${withoutSignOff(body).trimEnd()}\n\n--\n${EMAIL_SIGNATURE}`);

const DM_CHANNELS: Ch[] = ["whatsapp", "facebook", "instagram", "linkedin", "x", "other"];

/** One message from a template: its own words per channel (the ask, the link or the file) and the email. */
export function templateStep(tpl: string, lang: Lang, v: { name: string; video: string | null; link: string | null }, purpose: string, subject: string | null): CadenceStep {
  const by: Partial<Record<Ch, string>> = {};
  for (const ch of DM_CHANNELS) by[ch] = render(tpl, lang, ch, v);
  return { purpose, dm: by.instagram ?? null, by, email: { subject, body: emailBody(render(tpl, lang, "email", v), lang) } };
}
