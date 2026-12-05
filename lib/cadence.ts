// The send rounds (2 Nov 2026, replacing the one-channel-a-day rotation of 30 Oct). Adam: "we can just send on all platforms
// the first day, then wait two days and send on all platforms again with follow-up one, and then wait like three days and
// then send on all platforms again."
//
// For one person: their channels, and the steps (the first message, then the follow-ups). Every channel runs its own clock:
// a step is due ROUND_GAPS days after that channel got the step before, so a channel that opens late (a LinkedIn accept on
// day 3) catches up by itself and never holds the others back.
//
// Pure: no database here, the page and the API share it.

// "other" = their own community (Skool, Discord, Circle, Telegram, Whop), Adam's sixth (30 Oct)
export type Ch = "email" | "instagram" | "linkedin" | "facebook" | "whatsapp" | "x" | "other";
export const ALL_CHANNELS: Ch[] = ["email", "instagram", "linkedin", "facebook", "whatsapp", "x", "other"];
// Adam, 30 Oct: "If I have WhatsApp, then that's first." LinkedIn only once they accepted the connect (see channelsOf).
export const DEFAULT_ORDER: Ch[] = ["whatsapp", "email", "instagram", "facebook", "linkedin", "x", "other"];
/** Which Chrome profile each channel opens in (Profile 11 = "Personal Brand", Profile 8 = yourbrand.example, Default = you@gmail.example, his old Instagram). */
export const DEFAULT_PROFILES: Partial<Record<Ch | "instagram_old", string>> = { instagram: "Profile 11", instagram_old: "Default", facebook: "Profile 11", x: "Profile 11", email: "Profile 8" };
export const CH_LABEL: Record<Ch, string> = { email: "Email", instagram: "Instagram", linkedin: "LinkedIn", facebook: "Facebook", whatsapp: "WhatsApp", x: "X", other: "Community" };
/** Their own community, where they can be messaged: the first such link on the card. */
export const COMMUNITY = /skool\.com|discord\.(gg|com)|circle\.so|t\.me\/|telegram\.me|whop\.com/i;
export const communityOf = (links: { label?: string; url: string }[] | null | undefined) => (links ?? []).find((l) => COMMUNITY.test(l.url)) ?? null;

/**
 * A Facebook link Adam can actually message: a personal profile or a page. A group, an event, a shared post or a video is not a place to send
 * (4 Nov 2026, Gustav Marsh: "a Facebook group which I haven't joined … so I can't send any message … it probably shouldn't be in the outreach").
 */
export const messageableFacebook = (url: string | null | undefined): boolean =>
  !!url && /facebook\.com\//i.test(url) && !/facebook\.com\/(groups|events|hashtag|watch|reels?|photos?|posts|share|marketplace|stories|videos|home|me|login|messages|search)(\/|$|\?)/i.test(url)
  // profile.php without an id is nobody's page (it opens his own)
  && !/profile\.php\/?$/i.test(url);

export interface CadenceStep {
  purpose?: string;
  email?: { subject?: string | null; body: string } | null;
  dm?: string | null;
  /** the words per channel when they differ (the ask, the link or the file): falls back to dm */
  by?: Partial<Record<Ch, string>>;
  /** a gift round added after the sequence ended (30 Nov 2026: the carousel to people who never answered the video); refreshWords keeps it */
  gift?: "carousel";
}
export interface Cadence {
  written_at: string;
  steps: CadenceStep[];
  /** `${step}:${channel}` → when it went out (or was skipped) */
  /** `v` = a short hash of the words that went out, `by` = who pressed send (adam | sender), so every send can be judged by version (10 Nov 2026) */
  done: Record<string, { at: string; skipped?: boolean; closed?: boolean; v?: string; by?: string }>;
  /** after Adam answers a reply before the Loom, the next round waits until this (answer + 2 days), 12 Nov 2026 */
  resume_at?: string | null;
}

export interface Reachable {
  email?: string | null; emails?: string[] | null; instagram_handle?: string | null; linkedin_url?: string | null;
  facebook_url?: string | null; whatsapp?: string | null; x_handle?: string | null;
  links?: { label?: string; url: string }[] | null;
  /** LinkedIn is a channel only after they accepted the connect (Adam, 30 Oct) */
  linkedin_accepted?: boolean;
  /** a community (Skool, Discord…) is a channel only once he asked to join and they let him in (4 Nov 2026) */
  community_accepted?: boolean;
  /** it has a free trial and he hasn't left it: he joins when he sends, even if it costs money afterwards */
  community_trial?: boolean;
  /** platforms where a message could not be sent to this person (DMs closed): never a channel again (4 Nov 2026, Axel Moss on X) */
  closed?: string[] | null;
}

/** A platform's own account, picked up from a website footer, is never the person's (4 Nov 2026, Hugh Vance's X was @kajabi). */
const PLATFORMS = /^(kajabi|wix|squarespace|shopify|wordpress|skool|calendly|hubspot|mailchimp|stripe|gumroad|teachable|thinkific|podia|systeme|systemeio|clickfunnels|gohighlevel|webflow|notion|linktree|linktr_ee|zapier|canva|typeform|vimeo|youtube|instagram|facebook|linkedin|x|twitter|tiktok|apple|google|spotify|patreon|substack|beehiiv|convertkit|kit|medium|meta|whatsapp|telegram|discord|circle|whop|loom|zoom|cal|calcom|acuityscheduling|simplero|kartra|samcart|paypal|klarna|swish|fortnox|visma|wetransfer|dropbox|trustpilot|apify)$/i;
export const platformHandle = (h: string | null | undefined): boolean => !!h && PLATFORMS.test(h.replace(/^@/, "").trim());

/** The short name on a button: the labels from the finder run long ("Pay Per Lead Nation (Skool community, ru…"). */
export function communityName(url: string): string {
  if (/skool\.com/i.test(url)) return "Skool";
  if (/discord\./i.test(url)) return "Discord";
  if (/circle\.so/i.test(url)) return "Circle";
  if (/t\.me\/|telegram\.me/i.test(url)) return "Telegram";
  if (/whop\.com/i.test(url)) return "Whop";
  return "Community";
}

/** A community that costs money: he can't join it, so it is never a place to send (the finder labels them "Skool (paid, $50/month)"). */
export const paidCommunity = (l: { label?: string } | null | undefined) => !!l && /\bpaid\b|\$\s?\d|\d\s?(kr|€|usd)\b|\/\s?(month|mo|mån)\b|betal/i.test(l.label ?? "");

export function channelsOf(r: Reachable, order: Ch[] = DEFAULT_ORDER): Ch[] {
  const has: Record<Ch, boolean> = {
    email: !!r.email || !!r.emails?.length, instagram: !!r.instagram_handle && !platformHandle(r.instagram_handle), linkedin: !!r.linkedin_url && !!r.linkedin_accepted,
    facebook: messageableFacebook(r.facebook_url), whatsapp: !!r.whatsapp, x: !!r.x_handle && !platformHandle(r.x_handle),
    other: !!communityOf(r.links) && (!!r.community_trial || (!paidCommunity(communityOf(r.links)) && !!r.community_accepted)),
  };
  const ranked = [...order.filter((c) => ALL_CHANNELS.includes(c)), ...ALL_CHANNELS.filter((c) => !order.includes(c))];
  return ranked.filter((c) => has[c] && !r.closed?.includes(c));
}

export interface Touch { step: number; ch: Ch }

/** Days between the rounds: first message, 2 days, follow-up 1, 3 days, follow-up 2. */
export const ROUND_GAPS = [2, 3];

/** The gaps from the Process page's follow-ups, whose days count from the first message (2 and 5 give 2, then 3). */
export function roundGaps(sequence: { day: number }[] | null | undefined): number[] {
  const days = (sequence ?? []).map((s) => Number(s.day) || 0);
  if (!days.length || days.some((d, i) => d <= (days[i - 1] ?? 0))) return ROUND_GAPS;
  return days.map((d, i) => d - (days[i - 1] ?? 0));
}

/** Adam lives in Bali: a "day" is a Bali calendar day. */
export const dayOf = (iso: string | Date) => new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Asia/Makassar" });

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00+08:00`);
  d.setDate(d.getDate() + n);
  return dayOf(d);
}

export interface DueTouch extends Touch { dueDay: string }

/**
 * Which touches are due today, whether more come later, and whether the sequence is over. `sentOn` (the drawer's channel ticks)
 * counts as the first message on that channel. A skipped FIRST message closes that channel: no follow-ups where nothing ever
 * arrived (31 Oct 2026 review).
 */
export function dueTouches(c: Cadence | null | undefined, channels: Ch[], sentOn: Record<string, string> = {}, now = new Date(), gaps: number[] = ROUND_GAPS):
  { due: DueTouch[]; later: boolean; finished: boolean } {
  if (!c?.steps?.length || !channels.length) return { due: [], later: false, finished: false };
  const done = { ...c.done };
  // a drawer tick on LinkedIn was the connect, not a message
  for (const ch of channels) if (ch !== "linkedin" && sentOn[ch] && !done[`0:${ch}`]) done[`0:${ch}`] = { at: sentOn[ch] };
  const today = dayOf(now);
  const due: DueTouch[] = [];
  let later = false;
  for (const ch of channels) {
    if (done[`0:${ch}`]?.skipped) continue;
    const step = c.steps.findIndex((_, i) => !done[`${i}:${ch}`]);
    if (step < 0) continue;
    if (step === 0) { due.push({ step, ch, dueDay: today }); continue; }
    const onClock = addDays(dayOf(done[`${step - 1}:${ch}`].at), gaps[step - 1] ?? gaps.at(-1) ?? 1);
    const dueDay = c.resume_at && dayOf(c.resume_at) > onClock ? dayOf(c.resume_at) : onClock;
    if (dueDay <= today) due.push({ step, ch, dueDay });
    else later = true;
  }
  return { due, later, finished: !due.length && !later };
}

/** Every opt-out line we have used, old and new. The first email carries the current one; the follow-ups, in the same thread, none
 *  (Adam, 12 Nov 2026: "The opt-out should only be in the first email. Since we send the follow-ups in the same thread"). */
const OPT_OUT_LINES = [
  "Vill du aldrig se mina mejl igen, säg bara nej.", "Vill du aldrig se mina mejl igen räcker det att du säger nej.", "If you never want to see my emails again, just say no.",
  "Vill du inte att jag hör av mig igen räcker det att du säger till.", "If you'd rather I don't write again, just say so.",
];
export const withoutOptOut = (body: string): string => OPT_OUT_LINES.reduce((b, o) => b.split(o).join(""), body).replace(/\n{3,}/g, "\n\n").trimEnd();
/** The first email's opt-out in today's words: "Vill du aldrig se mina mejl igen, säg bara nej." */
const currentOptOut = (body: string): string => body.replace("Vill du aldrig se mina mejl igen räcker det att du säger nej.", "Vill du aldrig se mina mejl igen, säg bara nej.");

/** What a touch says on its channel. Email follow-ups go as replies in the first email's thread, without the opt-out. */
export function wordsFor(c: Cadence, t: Touch): { subject: string | null; body: string | null } {
  const s = c.steps[t.step];
  if (t.ch === "email") {
    const first = c.steps[0]?.email?.subject ?? "";
    const body = s?.email?.body ?? null;
    return { subject: t.step === 0 ? first : first ? `Re: ${first}` : s?.email?.subject ?? "", body: body === null ? null : t.step === 0 ? currentOptOut(body) : withoutOptOut(body) };
  }
  return { subject: null, body: s?.by?.[t.ch] ?? s?.dm ?? null };
}

export function stepLabel(step: number, steps: number): string {
  return step === 0 ? "First message" : `Follow-up ${step}${step === steps - 1 ? " (last)" : ""}`;
}
