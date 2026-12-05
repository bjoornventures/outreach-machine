// What contact info a Dream 100 person is missing (30 Oct 2026). Adam: "we basically need to gather all of their contact
// information before we create videos for them … their email is probably the most important one: email, LinkedIn,
// Instagram … if we can find their number as well, that's so good … if you're insecure about anything, flag that."
//
//   hold  the clip waits for Adam: no personal email, or an account found by a name search he has not confirmed
//   flag  shown to him, the clip still gets made: no LinkedIn, no Instagram
// 31 Oct 2026, Adam: WhatsApp / phone "is just an extra if we are able to get that" (it is never asked for), and their own
// Skool community "would be enough to create the video … School is probably the best one": a community they run is a
// direct line, so it stands in for the personal email (the email is still flagged: the goal is to get all of them).
// 2 Nov 2026, Adam, on Ludvig Ahl (newest video 2020, a website, no Instagram, no LinkedIn, and Send today asked him to hunt
// for the email): "I shouldn't even spend my time on this". noWayToReach + goneQuiet take such a person off the board first.
// 2 Nov 2026, the first English batch: 8 of 10 had no email the finder could confirm and so no video. Adam wants to see the videos
// and scale to 30 a day. They can be messaged on Instagram, so the clip gets made and the email is flagged. "Is this them?" is
// a question for his list, not a reason to wait.
// Pure: the worker (prepareValue's gate), the sourcer and Send today share it.

import { communityOf } from "@/lib/cadence";

export interface Reach {
  email?: string | null; emails?: string[] | null; linkedin_url?: string | null; instagram_handle?: string | null; facebook_url?: string | null;
  tiktok_handle?: string | null; whatsapp?: string | null; phone?: string | null; links?: { label?: string; url: string }[] | null;
}

/** support@, info@, hello@… reach a team, not the person */
export const GENERIC_LOCAL = /^(info|hello|hi|hej|contact|kontakt|support|team|office|admin|mail|post|sales|press|media|enquiries|inquiries|booking|bookings|bokning|partnerships|collab|hey|business|kundtjanst|kundservice|order|store|shop|noreply|no-reply|faktura|ekonomi)$/i;
export const isPersonal = (e: string) => !GENERIC_LOCAL.test(e.split("@")[0] ?? "");

const PROFILE_AT: Partial<Record<string, (handle: string) => string>> = {
  x: (h) => `https://x.com/${h}`, instagram: (h) => `https://www.instagram.com/${h}/`, tiktok: (h) => `https://www.tiktok.com/@${h}`,
  youtube: (h) => `https://www.youtube.com/@${h}`, facebook: (h) => `https://www.facebook.com/${h}`, linkedin: (h) => `https://www.linkedin.com/in/${h}`,
};
/**
 * A link to an "is this them?" account. The finder writes what it saw: a full link, x.com/name, a handle, or only a description ("a Facebook
 * page under his name"). 4 Nov 2026, Adam: "The link to x doesn't work": a bare handle opened as a page on the hub. Null = nothing to open.
 */
export function unsureLink(channel: string, value: string): string | null {
  const v = value.trim();
  if (/^https?:\/\/\S+$/i.test(v)) return v;
  if (/^[\w-]+(\.[\w-]+)*\.[a-z]{2,}\/\S*$/i.test(v)) return `https://${v}`;
  const at = PROFILE_AT[channel];
  return at && /^@?[\w.-]+$/.test(v) ? at(v.replace(/^@/, "")) : null;
}
/** Worth asking about: an address to say yes to, or an account he can open. A description with no link is neither. */
export const canAsk = (u: { channel: string; value: string }) => u.channel === "email" || !!unsureLink(u.channel, u.value);

export function contactGaps(p: Reach, unsure: { channel: string; value: string }[] = []): { hold: string[]; flag: string[] } {
  const mails = [p.email, ...(p.emails ?? [])].filter((e): e is string => !!e);
  const hold: string[] = [], flag: string[] = [];
  const noMail = !mails.length ? "email" : !mails.some(isPersonal) ? `personal email (only ${mails[0]})` : null;
  if (noMail) (communityOf(p.links) || p.instagram_handle ? flag : hold).push(noMail);
  for (const u of unsure) if (canAsk(u)) flag.push(`is this them? ${u.channel} ${u.value}`);
  if (!p.linkedin_url) flag.push("LinkedIn");
  if (!p.instagram_handle) flag.push("Instagram");
  return { hold, flag };
}

/** After the channel finder: nothing at all to message them on. WhatsApp / phone is an extra, it does not count on its own. */
export const noWayToReach = (p: Reach): boolean =>
  !p.email && !p.emails?.length && !p.instagram_handle && !p.linkedin_url && !p.facebook_url && !communityOf(p.links);

export const QUIET_MONTHS = 12;
export function isQuiet(date: string, now = new Date()): boolean {
  const line = new Date(now);
  line.setMonth(line.getMonth() - QUIET_MONTHS);
  return new Date(date) < line;
}

interface Posted { instagram?: { latest?: { date?: string | null }[] } | null; youtube?: { latest?: { date?: string | null } | null } | null }

/**
 * The date of their last post when they have gone quiet, else null. Only what we can read counts: a channel we cannot read
 * (an age-restricted Instagram: Troy; LinkedIn, Facebook and TikTok are never scraped) may be alive, so they stay.
 */
export function goneQuiet(p: Reach, pres: Posted | null, now = new Date(), lastOnCamera?: string | null): string | null {
  const igPosts = pres?.instagram?.latest ?? [];
  if ((p.instagram_handle && !igPosts.length) || p.linkedin_url || p.facebook_url || p.tiktok_handle) return null;
  // a recent podcast counts as much as a post (Adam, 2 Nov 2026: "have been in a podcast or posting recently")
  const last = [...igPosts.map((x) => x.date), pres?.youtube?.latest?.date, lastOnCamera].filter((d): d is string => !!d).sort().at(-1);
  return last && isQuiet(last, now) ? last.slice(0, 10) : null;
}

/**
 * Who a cold mail actually goes to, at most 3. Their own address or addresses, plus one team inbox (Adam: "send to both"). A card can
 * hold more: five addresses in the To line reads like a blast, and maria@ is somebody else (Daniel Nash, 2 Nov 2026).
 */
export function sendAddresses(all: string[], fullName?: string | null, max = 3): string[] {
  const plain = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const names = plain((fullName ?? "").replace(/\(.*?\)/g, " ")).split(/\s+/).filter((n) => n.length > 2);
  const theirs = all.filter((e) => names.some((n) => plain(e.split("@")[0] ?? "").includes(n)));
  const team = all.filter((e) => !isPersonal(e));
  const lead = theirs.length ? theirs : all.slice(0, 1);
  return [...new Set([...lead, ...team.slice(0, 1)])].slice(0, max);
}
