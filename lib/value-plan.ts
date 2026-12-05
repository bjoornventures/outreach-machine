import { dayOf, type Cadence } from "@/lib/cadence";
import { ANSWER_GAP_DAYS, isVia, type PressButton, type Via } from "./press-flow";
import type { PageAccount, PageSteps } from "./page-steps";
import { videoAuditOf, type VideoAudit } from "./video-audit";
// The value plan — what we are building for one Dream 100 person, where it is, what happens next.
//
// Adam, 26 Oct 2026: "I just want to wake up and know exactly what five people I need to create
// value for or send Looms to, and then the page I'm gonna send to them." The loop that this file
// keeps honest, six days a week:
//
//   evening   Adam says yes/no to candidates; the pointers are the scan (face / buyer / money)
//   overnight the worker prepares the value: a clip cut from their own YouTube, a Loom outline,
//             the first message — status queued → ready
//   morning   Adam reviews the clip (one line of feedback), approves the message → approved
//   evening   he sends the ask → sent. A yes → loom_owed. The Loom id → page_live (the page
//             carries the clip, the Loom and the booker). A booked call → booked.
//
// TWO RULES FROM HIS OWN KB THAT THE STATUSES ENCODE. The clip is cheap and made BEFORE the ask
// (it is what makes the ask specific); the Loom and the page are expensive and come AFTER a yes
// (17 Aug 2026: thirty Looms queued and never sent). And nothing with a link goes in a first DM.

export type ValueKind = "clip" | "reel" | "site" | "loom";
export type ValueStatus =
  | "queued"      // on the list, nothing made yet
  | "preparing"   // the worker is on it
  | "ready"       // value made; Adam reviews it in the morning
  | "approved"    // Adam approved the value and the message; send tonight
  | "sent"        // the ask went out
  | "yes"         // they want it → record the Loom
  | "loom_owed"   // same as yes, kept explicit for the morning list
  | "page_live"   // Loom pasted, page built, link sent or ready to send
  | "booked"      // call in the calendar
  | "no"          // they passed
  | "skipped"     // Adam skipped them (a pointer failed, or not now)
  | "failed";     // the worker could not prepare the value; see error

export const VALUE_STATUSES: ValueStatus[] = [
  "queued", "preparing", "ready", "approved", "sent", "yes", "loom_owed", "page_live", "booked", "no", "skipped", "failed",
];

export const VALUE_KIND_LABEL: Record<ValueKind, string> = {
  clip: "Video from their YouTube", reel: "Reel rewrite", site: "Site mockup", loom: "Loom only",
};

export const VALUE_STATUS_LABEL: Record<ValueStatus, string> = {
  queued: "Queued", preparing: "Preparing", ready: "Review", approved: "Send tonight", sent: "Sent",
  yes: "Said yes", loom_owed: "Loom owed", page_live: "Page live", booked: "Booked", no: "No", skipped: "Skipped", failed: "Failed",
};

export interface ValueMessage { channel: string; subject?: string | null; body: string }

/** One leak: what Adam saw (with the number), and the fix they can make this week. */
export interface ValueLeak { title: string; saw: string; fix: string }
/** What they can apply straight away: the actual words to paste, or the short steps to take. */
export interface ValueReady { label: string; text?: string; steps?: string[] }

export interface ValueAudit {
  leaks: ValueLeak[];
  /** The fix for the leaks, ready to use. The leaks are explained in the Loom; this goes on the page (2 Nov 2026). */
  ready?: ValueReady[];
  /** One line on what already works, with its number. Opens the Loom on something true and kind. */
  works?: string | null;
  /** Who buys from them and what that buyer wants (English, for Adam; feeds the bio prompt's ICP slot). */
  buyer?: string | null;
  /** The measured facts, one short line each, for the card (followers, last post, pixels…). */
  facts?: string[];
  scraped_at?: string;
}

/**
 * The edit brief: the moment Claude picked from their own video, for Adam to cut in Resolve (or his
 * own editor). Since 27 Oct 2026 nothing is rendered automatically: the auto-captioned clips were
 * not good enough to send. The brief is the head start; the edit is his.
 */
export interface EditBrief { source_url: string; title: string; start: number; end: number; text: string; why?: string | null }

export interface Carousel {
  slides: string[]; zip?: string | null; word: string; give: string; link: string | null; link_title?: string | null;
  lang: "sv" | "en"; lines: { text: string; src: string }[]; made_at: string;
  /** may go out: Adam said yes to the first two (Today decision "carousel-gift"), after that every new one is stamped when made */
  ok_at?: string | null;
}
/** A carousel that may go out as the gift. */
export const carouselReady = (v: { carousel?: Carousel | null }): boolean => !!v.carousel?.slides?.length && !!v.carousel?.ok_at;
/** Something made for them that the first message can lead with: the clip, or a carousel he has cleared. */
// T35 (1 Dec 2026): gift_first "carousel" = the carousel leads even when a clip exists; the card waits until the carousel is cleared
// T38 (1 Dec 2026): gift_first "breakdown" = his own no-clip words (the breakdown is the gift), nothing to wait for
export const hasGift = (v: { asset_url?: string | null; carousel?: Carousel | null; gift_first?: "carousel" | "breakdown" | null }): boolean => v.gift_first === "breakdown" ? true : v.gift_first === "carousel" ? carouselReady(v) : !!v.asset_url || carouselReady(v);
const carouselOf = (v: unknown): Carousel | null => {
  const c = obj(v);
  if (!c || !Array.isArray(c.slides) || !c.slides.length || !str(c.word)) return null;
  return {
    slides: (c.slides as unknown[]).filter((x): x is string => typeof x === "string").slice(0, 12), zip: str(c.zip) ? (c.zip as string) : null,
    word: c.word as string, give: str(c.give) ? (c.give as string) : "", link: str(c.link) ? (c.link as string) : null, link_title: str(c.link_title) ? (c.link_title as string) : null,
    lang: c.lang === "en" ? "en" : "sv", made_at: str(c.made_at) ? (c.made_at as string) : new Date(0).toISOString(), ok_at: str(c.ok_at) ? (c.ok_at as string) : null,
    lines: Array.isArray(c.lines) ? (c.lines as unknown[]).map(obj).filter((l): l is Record<string, unknown> => !!l && !!str(l.text)).map((l) => ({ text: l.text as string, src: str(l.src) ? (l.src as string) : "" })).slice(0, 20) : [],
  };
};

export interface ValuePlan {
  status: ValueStatus;
  kind: ValueKind;
  /** The video or reel the value was cut from. */
  source_url?: string | null;
  source_title?: string | null;
  /** The short line at the top of their page. Empty = "{Name}, det här är till dig." */
  headline?: string | null;
  /**
   * Their Instagram name field, bio and link, rewritten, shown on the page with copy buttons.
   * Written with Adam's own profile-optimization prompt (08 Instagram Profile) since 28 Oct 2026:
   * `short` is the two-line variation, `variations` the prompt's full output for Adam to pick from.
   */
  profile_copy?: { name?: string | null; bio?: string | null; link?: string | null; short?: string | null; variations?: string | null } | null;
  /**
   * THE LEAK AUDIT (28 Oct 2026): their Instagram, bio link, site and YouTube scraped, the path from
   * follower to booked call traced, the three leaks closest to money written up with the evidence.
   * It is what makes the first message specific and what the Loom walks through.
   */
  audit?: ValueAudit | null;
  /** Their "What I do" pinned reel, ready to record (Adam's 12 Pinned Post prompt). */
  pinned?: { title: string; script: string } | null;
  /** The moment to cut, from their own video. */
  brief?: EditBrief | null;
  /** The video Adam made for them (an upload in Storage, or a Drive / YouTube link). */
  asset_id?: string | null;
  asset_url?: string | null;
  poster_url?: string | null;
  /** One line: what the clip is about, in the prospect's language. */
  hook?: string | null;
  /** What to say in the Loom, three to five bullets, plus the reason to book. */
  loom_outline?: string[];
  /** every account of theirs, read at the yes: the tabs he opens on the Loom card */
  loom_accounts?: { platform: string; label: string; url: string; followers: number | null }[];
  loom_id?: string | null;
  page_slug?: string | null;
  /** The first message (the ask). Also saved as a draft on the timeline. */
  message?: ValueMessage | null;
  message_id?: string | null;
  /** The second message, sent after a yes: where to deliver, and the WhatsApp ask. */
  after_yes?: ValueMessage | null;
  queued_at?: string; prepared_at?: string; approved_at?: string; sent_at?: string; yes_at?: string; page_at?: string; booked_at?: string;
  /**
   * Where the opener went out, channel → when (29 Oct 2026, Adam: "track which people we have created
   * value for and on what platforms we have sent that value"). Keys: SENT_CHANNELS, or `link:<url>`
   * for one of their other links (a Skool, a community).
   */
  sent_on?: Record<string, string>;
  /**
   * What the channel finder filled in when the card went to Create value (29 Oct 2026, Adam: "once I've
   * put them in the pipeline, then you fill out all the information with the platforms"). `added` names
   * each field it wrote; `guessed` are email patterns nobody published, never written to the row.
   */
  channels?: {
    at: string; added: string[]; sells?: string | null; guessed?: string[]; note?: string | null;
    /** accounts found by a name search, not linked from anything of theirs: Adam confirms before they are used */
    unsure?: { channel: string; value: string; why?: string }[];
    /** what the mail server said about the guessed addresses (catch-all, Microsoft won't answer…) */
    smtp?: string | null;
    /** where the email hunt looked, for the "try it by hand" row */
    tried?: string[];
  } | null;
  /** held before the clip: what contact info is missing (Adam, 30 Oct: "gather all of their contact information before we create videos") */
  contact_needed?: { missing: string[]; at: string } | null;
  /** Adam filled the gaps or said go anyway: the clip may be made */
  contact_ok_at?: string;
  /** "Nothing more to find" on Send today (31 Oct 2026): off the contact list for good, whatever is still missing */
  contact_done_at?: string;
  /** the contact finder looked them up (scripts/dream100/find_contacts.mts); it comes back after 14 days */
  contact_find_at?: string;
  /** The opener as an email (subject + body with the short clip link). LinkedIn gets no note: Adam connects without one. */
  channel_copy?: { email?: { subject: string; body: string } | null } | null;
  /** Their first reply, when the hub saw it (Gmail today). */
  /** from: who wrote it, when it is not the person on the card: the one they handed him to, a colleague (lib/value-mail writtenBy). 23 Nov 2026:
   *  Viktor Hedlund's yes stood on Daniel Nash's card as his own, the day after his "skickar vidare", and Adam read the card as a wrong yes. */
  reply?: { channel: string; at: string; snippet: string; from?: string | null } | null;
  /** Replies he answered (or Later ended), moved off `reply` so they no longer stop the follow-ups: newest last, ten at most (12 Nov 2026). */
  reply_history?: { channel: string; at: string; snippet: string; answered_at: string | null }[];
  /**
   * the send rotation: the first message and every follow-up, per person (lib/cadence.ts). `resume_at`: he answered what they wrote before the Loom, so
   * no follow-up round is due before this time's Bali day (markAnswered: two days after his answer, 12 Nov 2026)
   */
  cadence?: (Cadence & { resume_at?: string | null }) | null;
  /** they accepted the LinkedIn connect: from then on LinkedIn is a channel in the rotation */
  li_accepted_at?: string;
  /** the LinkedIn connect went out (no note). Not a message: the card does not move to Sent for it */
  li_invited_at?: string;
  /** their LinkedIn contact info was read (by Adam, after they accepted): email and site onto the card */
  li_contact_at?: string;
  /** a warning for Adam's review of the clip (a guest clip nobody could check against a photo) */
  clip_note?: string;
  /** why no clip could be made, in plain words: Send today's No video tab (2 Nov 2026) */
  no_clip_why?: string | null;
  /** Adam said: send them the words without a video */
  no_video_ok_at?: string;
  /** test T35 (1 Dec 2026, English replies read the clip as a video-editor pitch): the carousel is the first gift even when a clip exists */
  gift_first?: "carousel" | "breakdown" | null;
  /** No video to cut from: the carousel gift instead (27 Nov 2026, Adam's locked template "M"). Slides are his own photos, every line from his own posts with its source,
   *  the comment word sends people to one of his own videos/episodes (link). scripts/carousel + lib/worker/carousel-jobs.ts */
  carousel?: Carousel | null;
  /** why no carousel could be made either (fewer than 5 good photos of him, no posts to take words from …) */
  carousel_why?: string | null;
  /** T5 (2 Dec 2026): the follow-up after the Loom that carries his carousel (set once when the carousel for someone past the Loom is made) */
  carousel_loom_fu?: number;
  /** T44 (2 Dec 2026): the follow-up after the Loom that offers two real free times (lib/press-flow timesFu); set for people already past the default one */
  times_fu?: number;
  /** Adam chose the language by hand: the check of their brand's language no longer overrides it */
  lang_locked?: boolean;
  /** two more reels, cut once they said yes (2 Nov 2026: "three reels that they could post") */
  more_clips?: { url: string; poster?: string | null; title?: string | null }[];
  /** whatever Adam pasted about them (their funnel, a DM, page text): the leaks, the Loom and the steps read it */
  extra_context?: string | null;
  /** Gemini watched their latest short videos: a score and six plain sentences each, and the one fix to make today (lib/worker/video-audit.ts, 9 Nov 2026) */
  video_audit?: VideoAudit | null;
  /** the steps on the page, per account, written from the Loom's transcript once its link is pasted (lib/worker/steps-jobs.ts) */
  page_steps?: PageSteps | null;
  steps_status?: "writing" | "ready" | "failed" | null;
  steps_error?: string | null;
  /** from Loom itself: what he said, its length (the page says how long it takes at the speed it plays at) and its title */
  loom_transcript?: string | null;
  loom_seconds?: number | null;
  loom_title?: string | null;
  /**
   * The open question the Loom ends on, as the page says it in its "Nästa steg" box above the bottom calendar (9 Nov 2026, Dominik's "Was ich in fünf Minuten
   * nicht zeigen konnte"): `text` finishes "Det jag inte hann visa på fem minuter: …". From what he said once the Loom's transcript is in, from the → line in his
   * notes before that. `source` is what it was written from (the notes' line, or loom:<id>), so it is written again only when that changes. Null = no box.
   */
  open_question?: { text: string; from: "transcript" | "notes"; source: string; at: string } | null;
  /**
   * The booking follow-up after the Loom (9 Nov 2026, Adam's mentor: don't ask, tell them to book, and say one thing you'll bring to the call). `text` is that one
   * sentence about them; it fills {bring} in follow-up 1's words ("Boka 20 minuter längst ner på sidan, så hörs vi den här veckan. {bring} {url}"). Written by the
   * Mac from the end of the Loom (lib/worker/book-lines.ts, `fu: 1`), or Adam's own (the Looms with the old ending: no `fu`, so it rides on whatever follow-up
   * is next, once; `sent_fu` is the one it went out in). `to`: who it really goes to, said on the card. Empty text = the Mac found nothing to say.
   */
  book_line?: { text: string; at: string; from: "adam" | "transcript" | "notes"; fu?: number; sent_fu?: number; to?: string } | null;
  /**
   * No more follow-ups after the Loom, and why (9 Nov 2026, Simon Hart handed Adam to his agency): not a no, the card stays as it is. `until` (YYYY-MM-DD, a Bali
   * day) is when they come back on (wakeLater); it is never missing: one set without it gets 30 days from `at` (12 Nov 2026: nothing may silently die).
   */
  followups_off?: { at: string; why: string; until?: string } | null;
  /** Follow-ups after the Loom only by Adam's hand: the sender never sends them, his Loom follow-up page still shows them (19 Nov 2026, Anders Lowe). */
  fu_by_hand?: { at: string; why: string } | null;
  /** The Instagram first message went without the page link, the video as a file in the chat instead (decision ig-no-link-words, 20 Nov 2026):
   *  "no_link_file". `shown`: the video was seen in the chat after Send (null = not looked at). scripts/sender/funnel.mts compares the yes rate. */
  ig_variant?: { kind: "no_link_file"; at: string; shown: boolean | null } | null;
  /**
   * Interested, later (11 Nov 2026, Anders Sandberg: "intresserad av ett samarbete på Nyåret … håll bollen"). Adam: "When someone has said that they are interested,
   * but not right now, we have room to deliver even more value." `until` (YYYY-MM-DD) is when he gets back in touch; until then no follow-ups (followups_off says so)
   * and the CRM keeps them in Later. `gifts` is the value he gives them meanwhile (a story for their event, a clip), `sent_at` once it went out.
   */
  later?: { at: string; until: string; said?: string | null; gifts?: { at: string; what: string; sent_at?: string | null }[] } | null;
  /**
   * Every follow-up after the Loom goes to someone else, by email only (9 Nov 2026: Axel Moss told Adam to write to Folke at Fundco). `email` the address, `name` fills
   * {name}, `who` is said on the card, `thread` the Gmail thread to reply in (else a new email with `subject`).
   */
  followups_to?: { email: string; name: string; who: string; thread?: string; subject?: string } | null;
  /** the finished page went to them on WhatsApp, and the last weekly check-in there */
  page_sent_at?: string;
  checkin_at?: string;
  /** He answered what they wrote after the page (Gmail, Answered, I sent it): an older email of theirs is never a new reply again (6 Nov 2026). */
  answered_at?: string;
  /** When they said no (takeOffBoard): "Said no today" reads this, not updated_at, which any later touch moves (7 Nov 2026). */
  no_at?: string;
  /** platforms closed for messages to this person ("Couldn't send" on Send today): off their channels for good */
  closed_channels?: string[];
  mail_seen?: string[]; // Gmail ids of auto-replies/bounces lib/value-mail already handled, last 50
  /** their community (Skool, Discord…): he asked to join, they let him in, or it costs money so there is no way in (4 Nov 2026) */
  co_joined_at?: string;
  co_accepted_at?: string;
  co_paid?: boolean;
  /** it has a free trial (5 Nov 2026): it comes up on Send today, he joins when he sends · when he pressed send there · when he left, before it charges */
  co_trial?: boolean;
  co_trial_at?: string;
  co_left_at?: string;
  /** the Email button was pressed and the mail is in his Gmail's Sent (lib/value-mail), or it isn't ten minutes later */
  gmail_seen_at?: string;
  /** the Gmail thread of the first email: everything after it goes out as a reply in there (lib/value-mail) */
  gmail_thread?: string;
  email_unseen?: boolean;
  /** they opened their video page: the first time from each platform ("ig", "em"…, "unknown" for a link without a platform) */
  page_opens?: Record<string, string>;
  /** the name their chat shows on a platform ("instagram": "Sefer Grant Holmgren"), read by the sender when it opened their chat by its link. The inbox
   *  list shows only this name, never a handle, so the readers match replies by it (14 Nov 2026: Brandco's Instagram name is not on his card, and a reply
   *  from a name the reader can't place is skipped). */
  chat_names?: Record<string, string>;
  /** they pressed a button on it: a yes (lib/press.ts) */
  pressed?: { at: string; via: Via | null; button: PressButton } | null;
  /** Adam got the email about the press */
  press_alert_at?: string;
  /** how many follow-ups have gone out since the page; checkin_at is the last one */
  page_fu_n?: number;
  /**
   * THE LOOM FLOW, STEP BY STEP (9 Nov 2026, split testing the Loom's ending). Recorded by their value page (/v/<slug>, lib/press.ts recordValueEvent), only
   * after the page was sent and only on a real touch, like the video page: the scanners that load every link never count.
   * value_opens: the first time they opened it from each platform ("li", "em"…, "unknown" for a link without one) · loom_played_at: Loom's own player said
   * "play" · loom_watched: how far they got, 25/50/75/100 · cal_seen_at: the calendar was on their screen while they used the page · booked_fu_n: how many
   * follow-ups had gone out when they booked · loom_version: the Loom script it was recorded with (lib/loom-version.ts).
   */
  value_opens?: Record<string, string>;
  loom_played_at?: string;
  loom_watched?: number;
  cal_seen_at?: string;
  booked_fu_n?: number;
  loom_version?: string;
  /** they talked before on Adam's old Instagram account: send from there, no message request (2 Nov 2026) */
  ig_old?: boolean;
  feedback?: string | null;
  error?: string | null;
}

export type Answer3 = "yes" | "no" | null;
export interface Pointers { face?: Answer3; buyer?: Answer3; money?: Answer3; note?: string | null; scanned_by?: string; scanned_at?: string }

/** The three-pointer scan — Adam's cut of Alessandro's list for "I need a client now" (26 Oct 2026). */
export const POINTERS: { key: keyof Pick<Pointers, "face" | "buyer" | "money">; label: string; hint: string }[] = [
  { key: "face",  label: "Shows their face",      hint: "There is video of them talking in the last ten posts. No face, no deal." },
  { key: "buyer", label: "Buyer is a person",     hint: "Their customer decides alone, from trust, after watching content. Not recruiting, industrial, consultancies, agencies." },
  { key: "money", label: "One sign of money",     hint: "3 to 5 MSEK, already pays a freelancer or agency, runs any ads, a team. One is enough." },
];

export function sanitizePointers(input: unknown): Pointers {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const a = (v: unknown): Answer3 => (v === "yes" || v === "no" ? v : null);
  return {
    face: a(o.face), buyer: a(o.buyer), money: a(o.money),
    note: typeof o.note === "string" ? o.note.slice(0, 2000) : null,
    scanned_by: typeof o.scanned_by === "string" ? o.scanned_by : undefined,
    scanned_at: typeof o.scanned_at === "string" ? o.scanned_at : undefined,
  };
}

/** A "no" on any pointer is a skip, whatever else looks exciting. */
export function pointersFailed(p: Pointers | null | undefined): boolean {
  return !!p && (p.face === "no" || p.buyer === "no" || p.money === "no");
}
export function pointersPassed(p: Pointers | null | undefined): boolean {
  return !!p && p.face === "yes" && p.buyer === "yes" && p.money === "yes";
}

function profileOf(v: unknown): ValuePlan["profile_copy"] {
  const b = (v && typeof v === "object" ? v : null) as Record<string, unknown> | null;
  if (!b) return null;
  const t = (k: string, max = 600) => (typeof b[k] === "string" && (b[k] as string).trim() ? (b[k] as string).slice(0, max) : null);
  const out = { name: t("name"), bio: t("bio"), link: t("link"), short: t("short"), variations: t("variations", 12_000) };
  return out.name || out.bio || out.link ? out : null;
}

function auditOf(v: unknown): ValueAudit | null {
  const b = (v && typeof v === "object" ? v : null) as Record<string, unknown> | null;
  if (!b || !Array.isArray(b.leaks)) return null;
  const str = (x: unknown, max = 700) => (typeof x === "string" ? x.trim().slice(0, max) : "");
  const leaks = (b.leaks as unknown[]).map((l) => {
    const o = (l && typeof l === "object" ? l : {}) as Record<string, unknown>;
    return { title: str(o.title, 160), saw: str(o.saw), fix: str(o.fix) };
  }).filter((l) => l.title && l.saw).slice(0, 5);
  if (!leaks.length) return null;
  return {
    leaks, works: str(b.works) || null, buyer: str(b.buyer, 400) || null,
    ready: Array.isArray(b.ready) ? (b.ready as unknown[]).map((x) => {
      const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
      const steps = Array.isArray(o.steps) ? (o.steps as unknown[]).filter((y): y is string => typeof y === "string" && !!y.trim()).map((y) => y.trim().slice(0, 300)).slice(0, 5) : [];
      return { label: str(o.label, 80), ...(str(o.text, 1500) ? { text: str(o.text, 1500) } : {}), ...(steps.length ? { steps } : {}) };
    }).filter((x) => x.label && (x.text || x.steps)).slice(0, 6) : [],
    facts: Array.isArray(b.facts) ? (b.facts as unknown[]).filter((x): x is string => typeof x === "string").slice(0, 20) : [],
    scraped_at: typeof b.scraped_at === "string" ? b.scraped_at : undefined,
  };
}

function pageStepsOf(v: unknown): PageSteps | null {
  const b = (v && typeof v === "object" ? v : null) as Record<string, unknown> | null;
  if (!b || !Array.isArray(b.accounts)) return null;
  const str = (x: unknown, max = 1500) => (typeof x === "string" ? x.trim().slice(0, max) : "");
  const accounts = (b.accounts as Record<string, unknown>[]).map((a) => ({
    platform: str(a?.platform, 20) as PageAccount["platform"], label: str(a?.label, 120), url: str(a?.url, 400), followers: typeof a?.followers === "number" ? a.followers : null,
    ...(str(a?.title, 60) ? { title: str(a?.title, 60) } : {}),
    steps: (Array.isArray(a?.steps) ? (a.steps as Record<string, unknown>[]) : []).map((s) => ({ do: str(s?.do), ...(str(s?.paste) ? { paste: str(s?.paste) } : {}) })).filter((s) => s.do).slice(0, 4),
  })).filter((a) => a.platform && a.label && a.steps.length).slice(0, 8);
  if (!accounts.length) return null;
  return { at: str(b.at, 40), loom_id: str(b.loom_id, 80), link: str(b.link, 400) || null, link_why: str(b.link_why, 400) || null, accounts };
}

function pinnedOf(v: unknown): ValuePlan["pinned"] {
  const b = (v && typeof v === "object" ? v : null) as Record<string, unknown> | null;
  if (!b || typeof b.script !== "string" || !b.script.trim()) return null;
  return { title: typeof b.title === "string" ? b.title.slice(0, 120) : "", script: b.script.slice(0, 4000) };
}

function briefOf(v: unknown): EditBrief | null {
  const b = (v && typeof v === "object" ? v : null) as Record<string, unknown> | null;
  if (!b || typeof b.source_url !== "string" || typeof b.start !== "number" || typeof b.end !== "number") return null;
  return { source_url: b.source_url, title: typeof b.title === "string" ? b.title : "", start: b.start, end: b.end, text: typeof b.text === "string" ? b.text : "", why: typeof b.why === "string" ? b.why : null };
}

const strs = (v: unknown, n = 20) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, n) : []);
const obj = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : null);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);

function channelsOf(v: unknown): ValuePlan["channels"] {
  const o = obj(v);
  if (!o || typeof o.at !== "string") return null;
  const unsure = Array.isArray(o.unsure) ? (o.unsure as unknown[]).map(obj).filter((u): u is Record<string, unknown> => !!u && !!str(u.channel) && !!str(u.value))
    .map((u) => ({ channel: u.channel as string, value: u.value as string, ...(str(u.why) ? { why: u.why as string } : {}) })).slice(0, 10) : [];
  return { at: o.at, added: strs(o.added), sells: str(o.sells), guessed: strs(o.guessed, 5), note: str(o.note), ...(unsure.length ? { unsure } : {}), smtp: str(o.smtp), tried: strs(o.tried, 8) };
}
function channelCopyOf(v: unknown): ValuePlan["channel_copy"] {
  const o = obj(v), e = obj(o?.email);
  if (!o) return null;
  return { email: e && str(e.subject) && str(e.body) ? { subject: e.subject as string, body: e.body as string } : null };
}
function cadenceOf(v: unknown): ValuePlan["cadence"] {
  const o = obj(v);
  if (!o || !Array.isArray(o.steps)) return null;
  const steps = (o.steps as unknown[]).map((x) => {
    const st = obj(x) ?? {}, e = obj(st.email);
    const by: Partial<Record<string, string>> = {};
    for (const [k, w] of Object.entries(obj(st.by) ?? {})) if (str(w)) by[k] = w as string;
    return { purpose: str(st.purpose) ? (st.purpose as string) : undefined, email: e && str(e.body) ? { subject: str(e.subject) ? (e.subject as string) : null, body: e.body as string } : null, dm: str(st.dm) ? (st.dm as string) : null, ...(Object.keys(by).length ? { by } : {}), ...(st.gift === "carousel" ? { gift: "carousel" as const } : {}) };
  }).slice(0, 12);
  const done: Cadence["done"] = {};
  for (const [k, d] of Object.entries(obj(o.done) ?? {})) { const dd = obj(d); if (dd && str(dd.at)) done[k] = { at: dd.at as string, ...(dd.skipped ? { skipped: true } : {}), ...(dd.closed ? { closed: true } : {}), ...(str(dd.v) ? { v: dd.v as string } : {}), ...(str(dd.by) ? { by: dd.by as string } : {}) }; }
  const resume = str(o.resume_at) && !Number.isNaN(Date.parse(o.resume_at as string)) ? (o.resume_at as string) : null;
  return { written_at: str(o.written_at) ? (o.written_at as string) : new Date(0).toISOString(), steps, done, ...(resume ? { resume_at: resume } : {}) };
}
function replyHistoryOf(v: unknown): ValuePlan["reply_history"] {
  if (!Array.isArray(v)) return undefined;
  const out = v.map(obj).filter((h): h is Record<string, unknown> => !!h && !!str(h.channel) && !!str(h.at))
    .map((h) => ({ channel: h.channel as string, at: h.at as string, snippet: typeof h.snippet === "string" ? h.snippet.slice(0, 600) : "", answered_at: str(h.answered_at) ? (h.answered_at as string) : null }));
  return out.length ? out.slice(-10) : undefined;
}
function laterOf(v: unknown): ValuePlan["later"] {
  const l = obj(v);
  if (!l || !str(l.at) || typeof l.until !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(l.until)) return null;
  const gifts = (Array.isArray(l.gifts) ? l.gifts : []).map(obj).filter((g): g is Record<string, unknown> => !!g && !!str(g.what) && !!str(g.at))
    .slice(0, 30).map((g) => ({ at: g.at as string, what: (g.what as string).slice(0, 300), sent_at: str(g.sent_at) ? (g.sent_at as string) : null }));
  return { at: l.at as string, until: l.until, said: str(l.said) ? (l.said as string).slice(0, 500) : null, gifts };
}

function bookLineOf(v: unknown): ValuePlan["book_line"] {
  const o = obj(v);
  if (!o || typeof o.text !== "string" || !str(o.at)) return null;
  const n = (x: unknown) => (typeof x === "number" && x >= 1 ? Math.round(x) : undefined);
  return {
    text: o.text.trim().slice(0, 400), at: o.at as string, from: o.from === "transcript" || o.from === "notes" ? o.from : "adam",
    ...(n(o.fu) ? { fu: n(o.fu) } : {}), ...(n(o.sent_fu) ? { sent_fu: n(o.sent_fu) } : {}), ...(str(o.to) ? { to: (o.to as string).slice(0, 120) } : {}),
  };
}
function openQuestionOf(v: unknown): ValuePlan["open_question"] {
  const o = obj(v);
  if (!o || !str(o.text)) return null;
  return { text: (o.text as string).trim().slice(0, 400), from: o.from === "transcript" ? "transcript" : "notes", source: typeof o.source === "string" ? o.source.slice(0, 400) : "", at: str(o.at) ? (o.at as string) : new Date(0).toISOString() };
}
function replyOf(v: unknown): ValuePlan["reply"] {
  const o = obj(v);
  return o && str(o.channel) && str(o.at) ? { channel: o.channel as string, at: o.at as string, snippet: typeof o.snippet === "string" ? o.snippet.slice(0, 600) : "", ...(str(o.from) ? { from: (o.from as string).trim().slice(0, 80) } : {}) } : null;
}

export function sanitizePlan(input: unknown): ValuePlan {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const status = VALUE_STATUSES.includes(o.status as ValueStatus) ? (o.status as ValueStatus) : "queued";
  const kind = (["clip", "reel", "site", "loom"] as ValueKind[]).includes(o.kind as ValueKind) ? (o.kind as ValueKind) : "loom";
  const s = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : null);
  const msg = (v: unknown): ValueMessage | null => {
    const m = (v && typeof v === "object" ? v : null) as Record<string, unknown> | null;
    return m && typeof m.body === "string" && m.body.trim() ? { channel: typeof m.channel === "string" ? m.channel : "instagram_dm", subject: typeof m.subject === "string" ? m.subject : null, body: m.body } : null;
  };
  return {
    status, kind,
    source_url: s("source_url"), source_title: s("source_title"),
    asset_id: s("asset_id"), asset_url: s("asset_url"), poster_url: s("poster_url"), hook: s("hook"),
    headline: s("headline"), brief: briefOf(o.brief), profile_copy: profileOf(o.profile_copy),
    audit: auditOf(o.audit), pinned: pinnedOf(o.pinned),
    video_audit: videoAuditOf(o.video_audit),
    loom_outline: Array.isArray(o.loom_outline) ? (o.loom_outline as unknown[]).filter((x): x is string => typeof x === "string").slice(0, 40) : [],
    loom_accounts: Array.isArray(o.loom_accounts) ? (o.loom_accounts as Record<string, unknown>[]).filter((a) => a && str(a.url) && str(a.label)).map((a) => ({ platform: String(a.platform ?? ""), label: a.label as string, url: a.url as string, followers: typeof a.followers === "number" ? a.followers : null })).slice(0, 12) : undefined,
    loom_id: s("loom_id"), page_slug: s("page_slug"),
    message: msg(o.message), message_id: s("message_id"), after_yes: msg(o.after_yes),
    queued_at: s("queued_at") ?? undefined, prepared_at: s("prepared_at") ?? undefined, approved_at: s("approved_at") ?? undefined,
    contact_needed: (() => { const c = obj(o.contact_needed); return c && str(c.at) ? { missing: strs(c.missing), at: c.at as string } : null; })(),
    contact_ok_at: s("contact_ok_at") ?? undefined, contact_done_at: s("contact_done_at") ?? undefined, contact_find_at: s("contact_find_at") ?? undefined,
    sent_at: s("sent_at") ?? undefined, li_accepted_at: s("li_accepted_at") ?? undefined, li_invited_at: s("li_invited_at") ?? undefined, li_contact_at: s("li_contact_at") ?? undefined, clip_note: s("clip_note") ?? undefined, no_clip_why: s("no_clip_why"), no_video_ok_at: s("no_video_ok_at") ?? undefined, carousel: carouselOf(o.carousel), carousel_why: s("carousel_why"), carousel_loom_fu: typeof o.carousel_loom_fu === "number" ? o.carousel_loom_fu : undefined, times_fu: typeof o.times_fu === "number" ? o.times_fu : undefined, gift_first: o.gift_first === "carousel" || o.gift_first === "breakdown" ? o.gift_first : undefined, lang_locked: o.lang_locked === true ? true : undefined, ig_old: o.ig_old === true ? true : undefined, more_clips: Array.isArray(o.more_clips) ? (o.more_clips as unknown[]).map(obj).filter((c): c is Record<string, unknown> => !!c && !!str(c.url)).map((c) => ({ url: c.url as string, poster: str(c.poster), title: str(c.title) })).slice(0, 4) : undefined, extra_context: s("extra_context"), page_steps: pageStepsOf(o.page_steps), steps_status: o.steps_status === "writing" || o.steps_status === "ready" || o.steps_status === "failed" ? o.steps_status : null, steps_error: s("steps_error"), loom_transcript: s("loom_transcript"), open_question: openQuestionOf(o.open_question), loom_seconds: typeof o.loom_seconds === "number" ? o.loom_seconds : null, loom_title: s("loom_title"), page_sent_at: s("page_sent_at") ?? undefined, checkin_at: s("checkin_at") ?? undefined, answered_at: s("answered_at") ?? undefined, no_at: s("no_at") ?? undefined, yes_at: s("yes_at") ?? undefined, page_at: s("page_at") ?? undefined, booked_at: s("booked_at") ?? undefined,
    page_opens: (() => { const m = obj(o.page_opens); return m ? Object.fromEntries(Object.entries(m).filter(([, at]) => str(at))) as Record<string, string> : undefined; })(),
    chat_names: (() => { const m = obj(o.chat_names); const e = m ? Object.entries(m).filter(([, n]) => str(n)).map(([k, n]) => [k, String(n).slice(0, 80)]) : []; return e.length ? Object.fromEntries(e) as Record<string, string> : undefined; })(),
    pressed: (() => { const m = obj(o.pressed); return m && str(m.at) ? { at: m.at as string, via: isVia(m.via) ? m.via : null, button: m.button === "how" ? "how" as const : "breakdown" as const } : null; })(),
    closed_channels: (() => { const c = strs(o.closed_channels); return c.length ? c : undefined; })(),
    mail_seen: (() => { const c = strs(o.mail_seen, 50); return c.length ? c : undefined; })(),
    co_joined_at: s("co_joined_at") ?? undefined, co_accepted_at: s("co_accepted_at") ?? undefined, co_paid: o.co_paid === true ? true : undefined,
    co_trial: o.co_trial === true ? true : undefined, co_trial_at: s("co_trial_at") ?? undefined, co_left_at: s("co_left_at") ?? undefined,
    gmail_seen_at: s("gmail_seen_at") ?? undefined, gmail_thread: s("gmail_thread") ?? undefined, email_unseen: o.email_unseen === true ? true : undefined,
    press_alert_at: s("press_alert_at") ?? undefined, page_fu_n: typeof o.page_fu_n === "number" ? o.page_fu_n : undefined,
    value_opens: (() => { const m = obj(o.value_opens); return m ? Object.fromEntries(Object.entries(m).filter(([, at]) => str(at))) as Record<string, string> : undefined; })(),
    loom_played_at: s("loom_played_at") ?? undefined, loom_watched: typeof o.loom_watched === "number" ? o.loom_watched : undefined, cal_seen_at: s("cal_seen_at") ?? undefined,
    booked_fu_n: typeof o.booked_fu_n === "number" ? o.booked_fu_n : undefined, loom_version: s("loom_version") ?? undefined,
    followups_to: (() => { const f = obj(o.followups_to); return f && str(f.email) && /@/.test(f.email as string) ? { email: (f.email as string).trim().toLowerCase(), name: str(f.name) ? (f.name as string) : "", who: str(f.who) ? (f.who as string).slice(0, 120) : (f.email as string), ...(str(f.thread) ? { thread: f.thread as string } : {}), ...(str(f.subject) ? { subject: (f.subject as string).slice(0, 200) } : {}) } : null; })(),
    later: laterOf(o.later),
    ig_variant: (() => { const f = obj(o.ig_variant); return f && f.kind === "no_link_file" && str(f.at) ? { kind: "no_link_file" as const, at: f.at as string, shown: typeof f.shown === "boolean" ? f.shown : null } : null; })(),
    book_line: bookLineOf(o.book_line), fu_by_hand: (() => { const f = obj(o.fu_by_hand); return f && str(f.at) ? { at: f.at as string, why: typeof f.why === "string" ? f.why : "" } : null; })(), followups_off: (() => { const f = obj(o.followups_off); return f && str(f.at) ? { at: f.at as string, why: typeof f.why === "string" ? f.why.slice(0, 400) : "", until: offUntil({ at: f.at as string, until: typeof f.until === "string" ? f.until : null }) } : null; })(),
    feedback: s("feedback"), error: s("error"),
    sent_on: sentOnOf(o.sent_on),
    channels: channelsOf(o.channels), channel_copy: channelCopyOf(o.channel_copy), reply: replyOf(o.reply), reply_history: replyHistoryOf(o.reply_history), cadence: cadenceOf(o.cadence),
  };
}

/** The channels an opener can go out on, in Adam's order (lib/contact-fields CONTACT_ORDER). */
export const SENT_CHANNELS = [
  { key: "whatsapp", label: "WhatsApp" }, { key: "email", label: "Email" }, { key: "instagram", label: "Instagram" },
  { key: "linkedin", label: "LinkedIn" }, { key: "facebook", label: "Facebook" }, { key: "youtube", label: "YouTube" },
  { key: "tiktok", label: "TikTok" },
] as const;
export const isSentKey = (k: string) => SENT_CHANNELS.some((c) => c.key === k) || /^link:https?:\/\//.test(k);

function sentOnOf(v: unknown): Record<string, string> {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(o).filter((e): e is [string, string] => isSentKey(e[0]) && typeof e[1] === "string"));
}

/** The one line under a person's name: what Adam does next with them. */
export function nextStep(plan: ValuePlan, p?: Pointers | null): string {
  if (pointersFailed(p)) return "A pointer is a no. Skip.";
  switch (plan.status) {
    case "queued":    return plan.kind === "clip" ? "Nothing prepared yet. Prepare value finds the moment and writes the message." : "Nothing prepared yet. Prepare value writes the Loom outline and the message.";
    case "preparing": return "The worker is preparing the value.";
    case "ready":     return plan.audit ? "Check what you found and the new bio, approve the message. The video is an extra." : plan.kind === "clip" && !plan.asset_url ? "Cut the moment in the brief, add your video, approve the message." : "Read the message, approve it.";
    case "approved":  return "Send the ask tonight. Mark sent.";
    case "sent":      return "Wait for the reply. Paste it on the timeline when it lands.";
    case "yes":
    case "loom_owed": return "Record the Loom, paste the link on their page. Then send the page.";
    case "page_live": return "Send them the page link. Then book the 20 minutes.";
    case "booked":    return "Call booked. The discovery sheet is on their card, under Call prep.";
    case "no":        return "They passed. Nothing owed.";
    case "skipped":   return "Skipped.";
    case "failed":    return `The worker failed: ${plan.error ?? "unknown"}. Run Prepare value again.`;
  }
}

/**
 * The morning order. What needs Adam's hands first:
 *   Looms owed (a yes is waiting) → value to review → page links to send → approved asks to send
 *   → queued people the worker still has to prepare. Failed pointers and closed people sink.
 */
const ORDER: Record<ValueStatus, number> = {
  loom_owed: 0, yes: 0, ready: 1, page_live: 2, approved: 3, failed: 4, preparing: 5, queued: 6, sent: 7, booked: 8, no: 9, skipped: 9,
};
export function morningRank(plan: ValuePlan, p?: Pointers | null): number {
  const base = ORDER[plan.status] ?? 9;
  const pen = pointersFailed(p) ? 100 : 0;
  // People who already have a clip beat people who only get a Loom: the ask is more specific.
  const kindBonus = plan.kind === "clip" ? -0.5 : 0;
  return base + pen + kindBonus;
}

/** True when this person is something Adam has to touch this morning or this evening. */
export function isMorningWork(plan: ValuePlan, p?: Pointers | null): boolean {
  if (pointersFailed(p)) return false;
  return ["loom_owed", "yes", "ready", "page_live", "approved", "failed"].includes(plan.status);
}

// ── Answered, Later, off-switches (12 Nov 2026) ─────────────────────────────────────────────────────────────────────────────
// Adam: the follow-ups are for when they DON'T reply. A reply stops them and has to be answered; once he has answered and they go quiet again,
// the follow-ups carry on. Nothing may silently die. Pure, so the hub (lib/value-actions, lib/talk) and tests/answered-flow.test.ts agree.

const DAY_MS = 86_400_000;
/** An off-switch set without an end date ends this many days after it was set. */
export const OFF_DAYS = 30;
const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN);

/** The Bali day an off-switch ends: its own `until`, else 30 days after it was set. */
export function offUntil(f: { at: string; until?: string | null }): string {
  if (f.until && /^\d{4}-\d{2}-\d{2}$/.test(f.until)) return f.until;
  const t = ms(f.at);
  return dayOf(new Date((Number.isFinite(t) ? t : Date.now()) + OFF_DAYS * DAY_MS));
}

/** The off-switch Later sets (lib/talk setLater): it ends with Later. */
const isLaterOff = (f: { why: string } | null | undefined) => !!f?.why.startsWith("interested later");

/**
 * A no after the breakdown is final for the machine: off the board ("no", or taken off by hand) AND the breakdown has gone out. From there only
 * Adam puts them back. 17 Nov 2026, Robin Sandberg (400k followers): he watched the Loom and said no on 10 Nov, Adam thanked him and took him
 * off; on 13 Nov he opened the first video link from Facebook and pressed "Ja, skicka genomgången"; the press counted as a yes "whatever the card
 * said before", the follow-ups after the Loom started again, and on 17 Nov he got "hur går det? Har dina sociala medier växt något?".
 */
export const closedAfterLoom = (v: { status?: string | null; page_sent_at?: string | null }): boolean => (v.status === "no" || v.status === "skipped") && !!v.page_sent_at;

/**
 * Does a press on their video page's button start a yes? "Yes, send me the breakdown" is one for anybody who has not had the breakdown, off the
 * board or not (7 Nov 2026: they asked for it). The other button is one only for someone still in the rounds. A yes already under way stays as
 * it is, and someone who said no AFTER the breakdown is never put back by a button (closedAfterLoom): they have it already.
 */
export function pressIsYes(v: { status?: string | null; page_sent_at?: string | null }, button: "breakdown" | "how"): boolean {
  if (["yes", "loom_owed", "page_live", "booked"].includes(v.status ?? "")) return false;
  if (closedAfterLoom(v)) return false;
  return button === "breakdown" || ["ready", "approved", "sent"].includes(v.status ?? "");
}

/**
 * Was the press made by a person? (24 Nov 2026) Instagram, Facebook and LinkedIn send a robot with a real browser to every link. LinkedIn's pressed
 * "Yes, send me the breakdown" for Cole Lowe (12 Nov) and Ross Ahl (19 Nov) one minute after the message went, and Adam recorded a Loom for each.
 * A robot presses from a script: no finger, mouse or key touched the page, so the click is not a trusted one and no open is on record either. The page
 * says whether the click was a person's (`human`); a page loaded before it could say so (null) counts only with an open on record. Every real press
 * so far had one, 58 seconds or more before the press.
 */
export const pressIsPerson = (human: boolean | null, pageOpens: Record<string, string> | null | undefined): boolean =>
  human === true || (human === null && Object.keys(pageOpens ?? {}).length > 0);

/** Their reply is their yes until the page is out (homeChannels reads where the Loom and the page go from it), so it stays. After the page, one from before it is that yes. */
export function replyIsTheirYes(v: Pick<ValuePlan, "status" | "reply" | "page_sent_at">): boolean {
  if (v.status === "yes" || v.status === "loom_owed") return true;
  return v.status === "page_live" && !(v.page_sent_at && v.reply?.at && ms(v.reply.at) > ms(v.page_sent_at));
}

/** Their reply off the card into the history (newest last, ten at most), so it stops nothing any more. Their yes stays where it is. */
export function replyAside(v: ValuePlan, answeredAt: string | null = null): Partial<ValuePlan> {
  const r = v.reply;
  if (!r || replyIsTheirYes(v)) return {};
  const answered = answeredAt ?? (v.answered_at && ms(v.answered_at) >= ms(r.at) ? v.answered_at : null);
  const past = (v.reply_history ?? []).filter((h) => !(h.at === r.at && h.channel === r.channel));
  return { reply: null, reply_history: [...past, { ...r, answered_at: answered }].slice(-10) };
}

/**
 * What they "wrote" was a machine's reply, found after it was filed (an inbox nobody reads, an out-of-office): it leaves the card, and nothing
 * else moves. It is NOT marked answered and does not go into the history of what they wrote: both mean "a person wrote back" to the rest of
 * the machine, and then their reminders are skipped (17 Nov 2026: Erik Strid's page reply was released as answered, and his three reminders were
 * skipped on every platform, twice: once by answeredPatch, once by the hourly check that reads answered_at). Their yes stays. Null: the card's
 * reply is not that text (something newer, or nothing), so there is nothing to take off.
 */
export function autoReplyPatch(v: ValuePlan, text: string): Partial<ValuePlan> | null {
  const r = v.reply;
  if (!r || replyIsTheirYes(v)) return null;
  const flat = (x: string | null | undefined) => (x ?? "").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 60);
  const a = flat(r.snippet), b = flat(text);
  if (!a || !b || !(a.startsWith(b.slice(0, 40)) || b.startsWith(a.slice(0, 40)))) return null;
  return { reply: null };
}

/** Where the rounds of the first message run: their reply is the one thing that stops them (app/api/send, lib/value-send). */
const ROUNDS: ValueStatus[] = ["ready", "approved", "sent"];
const BEFORE_YES: ValueStatus[] = ["queued", "preparing", ...ROUNDS, "failed"];

/**
 * He answered what they wrote, at `at` (null: nothing to mark). In every status:
 *   after the page   the reply goes aside, the follow-up count stays, the next one comes two days after his answer (press-flow nextFollowupAt)
 *   before the page  their reply is their yes and says where the Loom goes: only the time is kept
 *   before the yes   the reply goes aside so the rounds go on, none due before two days after his answer (cadence.resume_at)
 *   in Later         before the yes the reply stays: it holds the rounds until his date (wakeLater, laterOff)
 * A reply newer than his answer isn't answered by it, and stays.
 */
export function answeredPatch(v: ValuePlan, at: string): Partial<ValuePlan> | null {
  const t = ms(at);
  if (!Number.isFinite(t)) return null;
  const r = v.reply;
  const answered_at = v.answered_at && ms(v.answered_at) > t ? v.answered_at : at;
  // after the page with nothing new from them: still his message to them (a follow-up he wrote himself), so the next canned follow-up waits two days
  // from it instead of landing on top (14 Nov 2026; it used to return null here and the machine's next step ignored what he had just sent)
  if (v.status === "page_live" && v.page_sent_at && !(r?.at && ms(r.at) > ms(v.page_sent_at))) return t > ms(v.page_sent_at) ? { answered_at } : null;
  if (!r || ms(r.at) > t || replyIsTheirYes(v) || (v.later && ROUNDS.includes(v.status))) return { answered_at };
  const resume_at = new Date(t + ANSWER_GAP_DAYS * DAY_MS).toISOString();
  const cad = BEFORE_YES.includes(v.status) && v.cadence?.steps.length && !(ms(v.cadence.resume_at) >= ms(resume_at)) ? v.cadence : null;
  return { ...replyAside(v, at), answered_at, ...(cad ? { cadence: { ...cad, resume_at, done: skipSeenAsk(cad, at) } } : {}) };
}

/** The "have you had a chance to watch the video?" reminder, in any language a sequence was written in. */
// 13 Nov 2026: the file offer and "is someone else handling your content?" too. Once they have written back themselves they have the video and
// they are the one handling it; only the close ("Sista meddelandet från mig …") still fits if they go quiet (Reid Pike's FU2 file offer was
// due by email the day after his "Tack Adam" and Adam's answer)
const SEEN_ASK = /hunnit (se|kolla|titta)|chance to (watch|see|look)|videon som fil|video as a file|någon annan som sköter|someone else handling/i;
/**
 * They wrote back, so they have seen the video: when the follow-ups carry on after Adam's answer, the reminder is skipped on every
 * platform it has not gone out on (12 Nov 2026: Reid Pike said "Tack Adam", Adam answered, and two days later Instagram asked
 * him "Har du hunnit se videon?").
 */
export function skipSeenAsk(cad: Cadence, at: string): Cadence["done"] {
  const done = { ...(cad.done ?? {}) };
  const started = Object.keys(done).filter((k) => k.startsWith("0:") && !done[k]?.skipped).map((k) => k.slice(2));
  cad.steps.forEach((s, i) => {
    if (i === 0 || !SEEN_ASK.test([s.dm, s.email?.body, ...Object.values(s.by ?? {})].filter(Boolean).join("\n"))) return;
    for (const ch of started) if (!done[`${i}:${ch}`]) done[`${i}:${ch}`] = { at, skipped: true };
  });
  return done;
}

/** Back from Later, by hand or on the day: Later and its off-switch go, their reply goes aside, the follow-ups carry on from where they were. */
export function laterOffPatch(v: ValuePlan): Partial<ValuePlan> {
  return { later: null, ...(isLaterOff(v.followups_off) ? { followups_off: null } : {}), ...replyAside(v) };
}

/** What the 5-minute tick turns back on (lib/value-actions wakeLater): Later on or after its day (Bali), an off-switch past its end. Null: nothing yet. */
export function wakePatch(v: ValuePlan, now = new Date()): { patch: Partial<ValuePlan>; later: boolean; why: string } | null {
  const today = dayOf(now);
  const off = v.followups_off;
  const offOver = !!off && offUntil(off) <= today;
  if (v.later) return v.later.until <= today ? { patch: { ...laterOffPatch(v), ...(offOver ? { followups_off: null } : {}) }, later: true, why: v.later.said ?? "" } : null;
  return offOver ? { patch: { followups_off: null }, later: false, why: off!.why } : null;
}
