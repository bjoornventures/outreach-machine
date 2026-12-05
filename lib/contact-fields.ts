// Every way to reach a person, in Adam's order: WhatsApp first, LinkedIn never first.
//
// Pure helpers shared by the add form, the person page and the API routes, so a pasted
// "https://www.instagram.com/clientb_asim/" becomes the handle `clientb_asim` wherever it is typed,
// and the same chip row renders on a prospect and a client.

import { messageableFacebook, platformHandle } from "./cadence";

export interface ContactFields {
  whatsapp?: string | null;
  email?: string | null;
  instagram_handle?: string | null;
  linkedin_url?: string | null;
  facebook_url?: string | null;
  youtube_handle?: string | null;
  tiktok_handle?: string | null;
  website?: string | null;
  phone?: string | null;
  telegram_channel?: string | null;
}

export type ContactKey = keyof ContactFields;

/** Display order everywhere. */
export const CONTACT_ORDER: { key: ContactKey; label: string; placeholder: string; hint?: string }[] = [
  { key: "whatsapp",         label: "WhatsApp",  placeholder: "+46 70 123 45 67" },
  { key: "email",            label: "Email",     placeholder: "name@example.com" },
  { key: "instagram_handle", label: "Instagram", placeholder: "@handle or the profile link" },
  { key: "linkedin_url",     label: "LinkedIn",  placeholder: "linkedin.com/in/…" },
  { key: "facebook_url",     label: "Facebook",  placeholder: "facebook.com/…" },
  { key: "youtube_handle",   label: "YouTube",   placeholder: "@channel or the channel link" },
  { key: "tiktok_handle",    label: "TikTok",    placeholder: "@handle" },
  { key: "website",          label: "Website",   placeholder: "example.com" },
  { key: "phone",            label: "Phone",     placeholder: "if different from WhatsApp" },
  { key: "telegram_channel", label: "Telegram",  placeholder: "@username" },
];

const trimSlash = (s: string) => s.replace(/\/+$/, "");
const stripQuery = (s: string) => s.split(/[?#]/)[0];

function handleFrom(url: string, host: RegExp): string | null {
  try {
    const u = new URL(url.startsWith("http") ? url : `https://${url}`);
    if (!host.test(u.hostname)) return null;
    const seg = trimSlash(u.pathname).split("/").filter(Boolean)[0] ?? "";
    return seg ? seg.replace(/^@/, "") : null;
  } catch { return null; }
}

export function normalizeInstagram(v: string): string {
  const s = v.trim();
  if (!s) return "";
  if (/instagram\.com/i.test(s)) return (handleFrom(s, /instagram\.com$/i) ?? s).replace(/^@/, "");
  return s.replace(/^@/, "").replace(/\/+$/, "");
}

export function normalizeTikTok(v: string): string {
  const s = v.trim();
  if (!s) return "";
  if (/tiktok\.com/i.test(s)) return (handleFrom(s, /tiktok\.com$/i) ?? s).replace(/^@/, "");
  return s.replace(/^@/, "");
}

/** X (Twitter): the handle without @, from a handle or an x.com / twitter.com link. */
export function normalizeX(v: string): string {
  const s = v.trim();
  if (!s) return "";
  if (/(x|twitter)\.com/i.test(s)) return (handleFrom(s, /(^|\.)(x|twitter)\.com$/i) ?? s).replace(/^@/, "");
  return s.replace(/^@/, "");
}

/** Stored as `@handle` when a handle is known, otherwise the full channel URL. */
export function normalizeYouTube(v: string): string {
  const s = v.trim();
  if (!s) return "";
  if (/youtube\.com|youtu\.be/i.test(s)) {
    try {
      const u = new URL(s.startsWith("http") ? s : `https://${s}`);
      const parts = trimSlash(u.pathname).split("/").filter(Boolean);
      if (parts[0]?.startsWith("@")) return parts[0];
      return stripQuery(u.toString());
    } catch { return s; }
  }
  return s.startsWith("@") ? s : `@${s}`;
}

export function normalizeWhatsApp(v: string): string {
  let s = v.trim().replace(/^https?:\/\/(wa\.me|api\.whatsapp\.com\/send\?phone=)\/?/i, "").replace(/[\s().\-\u202a\u202c]/g, "");
  if (!s) return s;
  if (s.startsWith("00")) s = `+${s.slice(2)}`;
  // A number in Swedish local form (070-123 45 67, 08-…) gets +46: wa.me needs the country code, and "0701234567"
  // opened an invalid-number page while Send today ticked the touch as sent (31 Oct 2026). "4670…" lacks only the +.
  else if (/^0\d{6,}$/.test(s)) s = `+46${s.slice(1)}`;
  else if (/^46\d{8,}$/.test(s)) s = `+${s}`;
  return s.replace(/^\+460/, "+46");   // "+46 (0)70 …", common on LinkedIn
}

export function normalizePhone(v: string): string { return normalizeWhatsApp(v); }

const DIAL: Record<string, string> = { "united states": "1", usa: "1", us: "1", canada: "1", "united kingdom": "44", uk: "44", england: "44", scotland: "44", wales: "44", ireland: "353", australia: "61", "new zealand": "64" };

/**
 * A number on someone's card, with its country code. normalizeWhatsApp reads every local number as Swedish, right for the Swedish
 * list and wrong for "07700 900123" in Leeds, so the English market goes by their country: a leading 0 is that country's
 * (the UK's when unknown), ten digits without one are North American.
 */
const NATIONAL: Record<string, number> = { "1": 10, "44": 10, "61": 9, "64": 9, "353": 9 };
/** Two numbers on one line lose the gap between them in the cleaning (Neil Pryce: +46700001472422966035), and a number can arrive with no country code. Keep the first, at its country's length. */
function firstNumber(s: string, country?: string | null): string {
  const digits = s.replace(/\D/g, "");
  const code = ["353", "44", "61", "64", "1"].find((c) => digits.startsWith(c) && digits.length >= c.length + NATIONAL[c]);
  if (code) return `+${code}${digits.slice(code.length, code.length + NATIONAL[code])}`;
  const home = DIAL[(country ?? "").trim().toLowerCase()];
  return home && NATIONAL[home] && digits.length >= NATIONAL[home] ? `+${home}${digits.slice(0, NATIONAL[home])}` : `+${digits}`;
}

export function numberFor(v: string, p: { market?: string | null; country?: string | null }): string {
  if (p.market !== "en") return normalizeWhatsApp(v);
  const s = v.trim().replace(/^https?:\/\/(wa\.me|api\.whatsapp\.com\/send\?phone=)\/?/i, "").replace(/[\s().\-\u202a\u202c]/g, "");
  if (s.startsWith("+")) return firstNumber(s.replace(/^\+(44|61|353|64)0/, "+$1"), p.country);
  if (s.startsWith("00")) return firstNumber(`+${s.slice(2)}`.replace(/^\+(44|61|353|64)0/, "+$1"), p.country);
  if (/^0\d{6,}$/.test(s)) return firstNumber(`+${DIAL[(p.country ?? "").trim().toLowerCase()] ?? "44"}${s.slice(1)}`, p.country);
  return /^\d{10}$/.test(s) ? `+1${s}` : firstNumber(`+${s}`, p.country);
}

export function normalizeLinkedIn(v: string): string {
  const s = v.trim();
  if (!s) return "";
  if (/^[\w-]+$/.test(s)) return `https://www.linkedin.com/in/${s}`;
  return stripQuery(s.startsWith("http") ? s : `https://${s}`);
}

export function normalizeFacebook(v: string): string {
  const s = v.trim();
  if (!s) return "";
  if (/^[\w.-]+$/.test(s)) return `https://www.facebook.com/${s}`;
  // profile.php?id=… IS the address: without the id it opens Adam's own profile (4 Nov 2026, Hugh Vance)
  const id = s.match(/profile\.php\?(?:.*&)?id=(\d+)/i)?.[1];
  if (id) return `https://www.facebook.com/profile.php?id=${id}`;
  return stripQuery(s.startsWith("http") ? s : `https://${s}`);
}

export function normalizeWebsite(v: string): string {
  const s = v.trim();
  if (!s) return "";
  return s.replace(/\/+$/, "");
}

export function normalizeEmail(v: string): string { return v.trim().toLowerCase(); }

export function normalizeTelegram(v: string): string {
  const s = v.trim();
  if (!s) return "";
  if (/t\.me\//i.test(s)) return (handleFrom(s, /t\.me$/i) ?? s).replace(/^@/, "");
  return s.replace(/^@/, "");
}

export function normalizeContact(key: ContactKey, value: string): string {
  switch (key) {
    case "whatsapp": return normalizeWhatsApp(value);
    case "phone": return normalizePhone(value);
    case "email": return normalizeEmail(value);
    case "instagram_handle": return normalizeInstagram(value);
    case "linkedin_url": return normalizeLinkedIn(value);
    case "facebook_url": return normalizeFacebook(value);
    case "youtube_handle": return normalizeYouTube(value);
    case "tiktok_handle": return normalizeTikTok(value);
    case "website": return normalizeWebsite(value);
    case "telegram_channel": return normalizeTelegram(value);
  }
}

/** Apply normalization to whichever contact keys a request body carries. Server-side guard. */
export function normalizeContactPatch<T extends Record<string, unknown>>(body: T): T {
  const out: Record<string, unknown> = { ...body };
  for (const { key } of CONTACT_ORDER) {
    if (typeof out[key] === "string") {
      const v = normalizeContact(key, out[key] as string);
      out[key] = v || null;
    }
  }
  return out as T;
}

export interface ContactLink { key: ContactKey; label: string; href: string; display: string }

/** The ordered, clickable set for a header chip row. Only the channels that are filled in. */
export function contactLinks(a: ContactFields): ContactLink[] {
  const out: ContactLink[] = [];
  const push = (key: ContactKey, label: string, href: string, display: string) => out.push({ key, label, href, display });
  if (a.whatsapp) push("whatsapp", "WhatsApp", `https://wa.me/${a.whatsapp.replace(/[^\d]/g, "")}`, a.whatsapp);
  if (a.email) push("email", "Email", `mailto:${a.email}`, a.email);
  if (a.instagram_handle) push("instagram_handle", "Instagram", `https://www.instagram.com/${a.instagram_handle}/`, `@${a.instagram_handle}`);
  if (a.linkedin_url) push("linkedin_url", "LinkedIn", a.linkedin_url.startsWith("http") ? a.linkedin_url : `https://${a.linkedin_url}`, "LinkedIn");
  if (a.facebook_url) push("facebook_url", "Facebook", a.facebook_url.startsWith("http") ? a.facebook_url : `https://${a.facebook_url}`, "Facebook");
  if (a.youtube_handle) push("youtube_handle", "YouTube", a.youtube_handle.startsWith("http") ? a.youtube_handle : `https://www.youtube.com/${a.youtube_handle}`, a.youtube_handle.startsWith("http") ? "YouTube" : a.youtube_handle);
  if (a.tiktok_handle) push("tiktok_handle", "TikTok", `https://www.tiktok.com/@${a.tiktok_handle}`, `@${a.tiktok_handle}`);
  if (a.website) push("website", "Website", a.website.startsWith("http") ? a.website : `https://${a.website}`, a.website.replace(/^https?:\/\//, ""));
  if (a.phone && a.phone !== a.whatsapp) push("phone", "Phone", `tel:${a.phone}`, a.phone);
  if (a.telegram_channel) push("telegram_channel", "Telegram", `https://t.me/${a.telegram_channel}`, `@${a.telegram_channel}`);
  return out;
}

/**
 * A link pasted under "Other links" that is really a profile (instagram.com/x, linkedin.com/in/x,
 * facebook.com/x, youtube.com/@x, tiktok.com/@x) belongs in its own field. Returns only the
 * fields that are empty on the account and recognisable from the links.
 */
export function channelsFromLinks(links: { url: string }[], current: ContactFields): Partial<ContactFields> {
  const out: Partial<ContactFields> = {};
  for (const l of links) {
    const u = (l.url || "").trim();
    if (!u) continue;
    if (/instagram\.com\//i.test(u) && !current.instagram_handle && !out.instagram_handle) { const h = normalizeInstagram(u); if (h && !/\//.test(h) && !platformHandle(h)) out.instagram_handle = h; }
    else if (/linkedin\.com\/in\//i.test(u) && !current.linkedin_url && !out.linkedin_url) out.linkedin_url = normalizeLinkedIn(u);
    // a group, event or shared post is not a Facebook he can message: it stays a link on the card
    else if (messageableFacebook(u) && !current.facebook_url && !out.facebook_url) out.facebook_url = normalizeFacebook(u);
    else if (/youtube\.com\/|youtu\.be\//i.test(u) && !current.youtube_handle && !out.youtube_handle) out.youtube_handle = normalizeYouTube(u);
    else if (/tiktok\.com\//i.test(u) && !current.tiktok_handle && !out.tiktok_handle) { const h = normalizeTikTok(u); if (h) out.tiktok_handle = h; }
  }
  return out;
}

// ── more than one of a kind (0054, 29 Oct 2026) ─────────────────────────────────────────────────
// Adam: "one personal to him, but also his support … send to both", and "Skool, a community,
// something like that, which I might be able to message them on".

/** A link with no field of its own: Skool, a community, a Calendly, a second channel. */
export interface OtherLink { label: string; url: string }

const KNOWN_LINKS: [RegExp, string][] = [
  [/skool\.com/i, "Skool"], [/discord\.(gg|com)/i, "Discord"], [/circle\.so/i, "Circle"], [/calendly\.com|cal\.com/i, "Booking"],
  [/twitter\.com|x\.com/i, "X"], [/threads\.net/i, "Threads"], [/patreon\.com/i, "Patreon"], [/substack\.com/i, "Substack"],
  [/linktr\.ee|beacons\.ai|stan\.store/i, "Link in bio"], [/t\.me\//i, "Telegram"], [/spotify\.com|podcasts\.apple\.com/i, "Podcast"],
  [/facebook\.com\/groups/i, "Facebook group"], [/whop\.com/i, "Whop"], [/kajabi|mykajabi/i, "Kajabi"],
];

/** "skool.com/xyz" → "Skool"; otherwise the bare host ("community.example.com"). */
export function linkLabel(url: string): string {
  const hit = KNOWN_LINKS.find(([re]) => re.test(url));
  if (hit) return hit[1];
  try { return new URL(url.startsWith("http") ? url : `https://${url}`).hostname.replace(/^www\./, ""); } catch { return "Link"; }
}

/** Trimmed, lower-cased, de-duplicated, only things that look like an address. */
export function cleanEmails(v: unknown, except?: string | null): string[] {
  const list = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,;\s]+/) : [];
  const skip = (except ?? "").trim().toLowerCase();
  return [...new Set(list.map((x) => normalizeEmail(String(x))).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x) && x !== skip))].slice(0, 10);
}

/** [{label, url}] with an https URL each and a label (guessed from the URL when left empty). */
export function cleanLinks(v: unknown): OtherLink[] {
  if (!Array.isArray(v)) return [];
  const out: OtherLink[] = [];
  for (const x of v) {
    const o = (x && typeof x === "object" ? x : { url: x }) as Record<string, unknown>;
    let url = typeof o.url === "string" ? o.url.trim() : "";
    if (!url) continue;
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
    if (out.some((l) => l.url === url)) continue;
    const label = typeof o.label === "string" && o.label.trim() ? o.label.trim().slice(0, 40) : linkLabel(url);
    out.push({ label, url: url.slice(0, 500) });
  }
  return out.slice(0, 20);
}

/** Every address for the "email both" link: the main one first. */
export const allEmails = (p: { email?: string | null; emails?: string[] | null }): string[] =>
  [...new Set([p.email, ...(p.emails ?? [])].filter((x): x is string => !!x))];

// ── anything Adam pastes (Send today's contact list and LinkedIn box) ───────────────────────────
// What counts as a link or a number in pasted text (31 Oct 2026 review): "Org.nr 556123-4567" became a website and a
// WhatsApp number, "t.ex." a website, and a pasted email turned into https://jane.doe plus a gmail.com link.
const EMAIL_RE = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const URL_RE = /(https?:\/\/[^\s,<>"]+)|(www\.[^\s,<>"]+)|\b(?:[\w-]+\.)+(?:se|com|nu|io|net|org|me|co|app|ai|eu|dk|no|fi|de|uk|biz|info|online|store|shop|link|ly|so|xyz|tv|fm|page|site|academy|coach|club)\b(?:\/[^\s,<>"]*)?/gi;
const NUMBER_RE = /(?:\+|00)\d[\d ().-]{6,}\d|\b46[\d ().-]{7,}\d|\b0[1-9][\d ().-]{5,}\d/g;
const NUMBER_RE_EN = /(?:\+|00)\d[\d ().-]{6,}\d|\b0[1-9][\d ().-]{6,}\d|\(?\b[2-9]\d{2}\)?[ .-]?\d{3}[ .-]?\d{4}\b/g;
const TEAM_MAIL = /^(info|hello|hi|hej|contact|kontakt|support|team|office|admin|mail|post|sales|booking)@/;

const bareUrl = (u: string) => u.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, "");

function urlsIn(text: string): string[] {
  const rest = text.replace(EMAIL_RE, " ");
  return [...new Set((rest.match(URL_RE) ?? []).map((u) => u.replace(/[).,;]+$/, "")).map((u) => (/^https?:/i.test(u) ? u : `https://${u}`)))];
}

/** Every number in the text: +46 70 123 45 67, 070-123 45 67, 46701234567 … (not an org number or a date). */
export function phonesIn(text: string, market?: string | null): string[] {
  const rest = text.replace(EMAIL_RE, " ").replace(URL_RE, " ");
  const out = new Set<string>();
  for (const line of rest.split(/[\r\n,;]+/)) {
    for (const m of line.match(market === "en" ? NUMBER_RE_EN : NUMBER_RE) ?? []) {
      // two numbers side by side read as one long run: split it where the next one starts
      for (const part of m.replace(/\D/g, "").length > 15 ? m.split(/\s+(?=\+|0)/) : [m]) {
        const t = part.trim();
        if (/^\d{6}-\d{4}$/.test(t) || /^\d{4}-\d{2}-\d{2}$/.test(t) || /^\d{2}-\d{2}-\d{4}$/.test(t)) continue;
        const digits = t.replace(/\D/g, "");
        if (digits.length >= 8 && digits.length <= 15) out.add(t);
      }
    }
  }
  return [...out];
}

export const pasteHasAnything = (text: string, market?: string | null): boolean => !!text.match(EMAIL_RE) || !!urlsIn(text).length || !!phonesIn(text, market).length;

export interface PasteTarget extends Pick<ContactFields, "email" | "whatsapp" | "phone" | "website" | "instagram_handle" | "linkedin_url" | "facebook_url" | "tiktok_handle"> {
  emails?: string[] | null; links?: { label?: string; url: string }[] | null; x_handle?: string | null; youtube_url?: string | null;
  market?: string | null; country?: string | null;
}

/** Sorted into the person's fields: fills gaps, never overwrites. Two numbers = WhatsApp, then phone. */
export function parseContact(text: string, p: PasteTarget): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const known = new Set([p.email, ...(p.emails ?? [])].filter(Boolean).map((e) => String(e).toLowerCase()));
  const mails = [...new Set((text.match(EMAIL_RE) ?? []).map((m) => m.toLowerCase()))].filter((m) => !known.has(m));
  if (mails.length) {
    // a personal address takes the main slot from a team inbox
    const personal = mails.find((m) => !TEAM_MAIL.test(m));
    if (!p.email) { patch.email = personal ?? mails[0]; patch.emails = [...(p.emails ?? []), ...mails.filter((m) => m !== patch.email)]; }
    else if (personal && TEAM_MAIL.test(p.email)) { patch.email = personal; patch.emails = [...(p.emails ?? []), p.email, ...mails.filter((m) => m !== personal)]; }
    else patch.emails = [...(p.emails ?? []), ...mails];
  }
  const links = [...(p.links ?? [])];
  // clienta.com is the same place as https://www.clienta.com/
  const seen = new Set([p.website, ...links.map((l) => l.url)].filter((u): u is string => !!u).map((u) => bareUrl(u).toLowerCase()));
  for (const u of urlsIn(text)) {
    if (/instagram\.com\//i.test(u)) { const ig = normalizeInstagram(u); if (ig && !platformHandle(ig) && ig !== p.instagram_handle) patch.instagram_handle = ig; }
    else if (/linkedin\.com\/in\//i.test(u)) { if (!p.linkedin_url) patch.linkedin_url = normalizeLinkedIn(u); }
    // what he pastes beats what a machine found (3 Nov 2026, Hugh: the card had Kajabi's page, from his website's footer)
    else if (messageableFacebook(u)) { const fb = normalizeFacebook(u); if (fb !== p.facebook_url) patch.facebook_url = fb; }
    else if (/(\/\/|\.)(x|twitter)\.com\//i.test(u)) { const xh = normalizeX(u); if (!p.x_handle && xh && !platformHandle(xh)) patch.x_handle = xh; }
    else if (/tiktok\.com\//i.test(u)) { if (!p.tiktok_handle) patch.tiktok_handle = normalizeTikTok(u); }
    else if (/wa\.me\/\d/i.test(u)) { if (!p.whatsapp) patch.whatsapp = numberFor(u.replace(/.*wa\.me\//i, ""), p); }
    else if (/youtube\.com\/(@|channel|c\/|user)/i.test(u)) { if (!p.youtube_url) patch.youtube_url = u.split("?")[0]; }
    else if (/google\./i.test(u) || seen.has(bareUrl(u).toLowerCase())) continue;
    else {
      seen.add(bareUrl(u).toLowerCase());
      if (!p.website && !patch.website && !/linkedin/i.test(u)) patch.website = u;
      else links.push({ label: linkLabel(u), url: u });
    }
  }
  if (links.length !== (p.links ?? []).length) patch.links = links;
  for (const n of new Set(phonesIn(text, p.market).map((t) => numberFor(t, p)))) {
    if (n === p.whatsapp || n === p.phone || n === patch.whatsapp) continue;
    if (!p.whatsapp && !patch.whatsapp) patch.whatsapp = n;
    else if (!p.phone && !patch.phone) patch.phone = n;
  }
  return patch;
}

/** What a parseContact patch added, in plain words for the "saved" line. */
export function savedFromPaste(patch: Record<string, unknown>, p: PasteTarget): string[] {
  const had = new Set([p.email, ...(p.emails ?? [])]);
  const mails = [patch.email, ...((patch.emails as string[] | undefined) ?? [])].filter((m): m is string => typeof m === "string" && !had.has(m));
  const fields = ["whatsapp", "phone", "website", "instagram_handle", "linkedin_url", "facebook_url", "x_handle", "tiktok_handle", "youtube_url"].map((k) => patch[k]).filter((v): v is string => typeof v === "string");
  const links = ((patch.links as { url: string }[] | undefined) ?? []).map((l) => l.url).filter((u) => !(p.links ?? []).some((o) => o.url === u));
  return [...mails, ...fields, ...links].map(bareUrl);
}
