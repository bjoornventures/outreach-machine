// The steps on the value page (4 Nov 2026), the part that needs no network: what a step looks like, which account a link is, and what is refused.
//
// Adam, on Mattias's page: "this is basically just text that he doesn't know where it should go … Pinned posts, he probably doesn't even know what that is. And that's like profile
// optimization we would do after we've generated the brand assets. So we need to have things in there that can be applied to what they already have now and specific for their
// accounts … he can go into the Instagram, their company Instagram, for example, and only have one link in there and telling them what link as well."

export type Platform = "instagram" | "youtube" | "x" | "linkedin" | "facebook" | "tiktok" | "site";

export interface PageStep { do: string; paste?: string | null }
/** title: his own heading instead of the platform's name, "Instagram Bio" (6 Nov 2026, Arvid Nash's page) */
export interface PageAccount { platform: Platform; label: string; url: string; followers?: number | null; steps: PageStep[]; title?: string | null }
export interface PageSteps { at: string; loom_id: string; link?: string | null; link_why?: string | null; accounts: PageAccount[] }

/** One account as the scan found it. `key` is how the writer points at it, so it can never invent an account. */
export interface FoundAccount {
  key: string; platform: Platform; label: string; url: string;
  name?: string | null; bio?: string | null; followers?: number | null;
  links?: { title: string; url: string }[];
  /** anything else true about it: the description under their latest video, "could not be read" */
  note?: string | null;
}

export const PLATFORM_NAME: Record<Platform, { sv: string; en: string }> = {
  instagram: { sv: "Instagram", en: "Instagram" }, youtube: { sv: "YouTube", en: "YouTube" }, x: { sv: "X", en: "X" },
  linkedin: { sv: "LinkedIn", en: "LinkedIn" }, facebook: { sv: "Facebook", en: "Facebook" }, tiktok: { sv: "TikTok", en: "TikTok" }, site: { sv: "Din hemsida", en: "Your website" },
};

export function followersLine(a: Pick<PageAccount, "platform" | "followers">, lang: "sv" | "en"): string | null {
  if (a.followers == null) return null;
  const n = a.followers.toLocaleString(lang === "sv" ? "sv-SE" : "en-US");
  if (a.platform === "youtube") return lang === "sv" ? `${n} prenumeranter` : `${n} subscribers`;
  return lang === "sv" ? `${n} följare` : `${n} followers`;
}

/** Facebook's own pages, never a person's. 20 Nov 2026: the contact finder put facebook.com/settings (Bo Boyd) and
 *  facebook.com/adpreferences (Vilgot Vance, Arvid Vik) on cards, and the sender spent a "no box" run on each, every day. */
export const FB_SYSTEM_PATHS = ["sharer", "sharer.php", "share", "share.php", "groups", "events", "watch", "photo", "photo.php", "photos", "story.php", "permalink.php", "dialog", "plugins", "tr", "login", "settings", "adpreferences", "ads", "ad_center", "help", "policies", "privacy", "legal", "terms", "notifications", "messages", "marketplace", "gaming", "bookmarks", "friends", "reel", "reels", "hashtag", "search", "home.php", "l.php", "business", "careers", "fundraisers", "saved", "memories"];

/** The account behind a social link, or null when it is a share button, a post or anything else. */
export function parseSocial(raw: string): { platform: Platform; slug: string; kind?: "company" | "profile" } | null {
  let u: URL;
  try { u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return null; }
  const host = u.hostname.replace(/^www\./, "").toLowerCase();
  const parts = u.pathname.split("/").filter(Boolean);
  const first = decodeURIComponent(parts[0] ?? "");
  if (host === "instagram.com" || host.endsWith(".instagram.com")) {
    if (!first || ["p", "reel", "reels", "explore", "stories", "tv", "accounts"].includes(first.toLowerCase())) return null;
    return { platform: "instagram", slug: first.replace(/^@/, "") };
  }
  if (host === "x.com" || host === "twitter.com" || host === "mobile.twitter.com") {
    if (!first || ["intent", "share", "home", "search", "i", "hashtag"].includes(first.toLowerCase()) || parts[1] === "status") return null;
    return { platform: "x", slug: first.replace(/^@/, "") };
  }
  if (host.endsWith("linkedin.com")) {
    if (first === "in" && parts[1]) return { platform: "linkedin", slug: decodeURIComponent(parts[1]), kind: "profile" };
    if (first === "company" && parts[1]) return { platform: "linkedin", slug: decodeURIComponent(parts[1]), kind: "company" };
    return null;
  }
  if (host === "facebook.com" || host === "fb.com" || host.endsWith(".facebook.com")) {
    if (!first || FB_SYSTEM_PATHS.includes(first.toLowerCase())) return null;
    // /people/<Name>/<id>/ is a profile without a username: the id is the address (20 Nov 2026, Vilgot Ekström, Isak Ahl)
    if (first === "people") { const id = parts.find((x) => /^\d{6,}$/.test(x)); return id ? { platform: "facebook", slug: `profile.php?id=${id}` } : null; }
    if (first === "profile.php") { const id = u.searchParams.get("id"); return id ? { platform: "facebook", slug: `profile.php?id=${id}` } : null; }
    if (first === "pages" && parts[1]) return { platform: "facebook", slug: parts.slice(1).join("/") };
    return { platform: "facebook", slug: first };
  }
  if (host === "youtube.com" || host === "m.youtube.com") {
    if (first.startsWith("@")) return { platform: "youtube", slug: first };
    if ((first === "channel" || first === "c" || first === "user") && parts[1]) return { platform: "youtube", slug: `${first}/${parts[1]}` };
    return null;
  }
  if (host === "tiktok.com" || host.endsWith(".tiktok.com")) return first.startsWith("@") ? { platform: "tiktok", slug: first } : null;
  return null;
}

/**
 * One account can answer on two addresses: Simon Hart's company page is both /company/clientc-capital-ab and /company/familjen-clientc-invest-ab,
 * same name, same 4,349 followers. He would get the same steps twice. Same platform, name and count = one account, under its shortest address.
 */
export function dedupeAccounts(found: FoundAccount[]): FoundAccount[] {
  const kept = new Map<string, FoundAccount>();
  const out: FoundAccount[] = [];
  for (const a of found) {
    if (a.followers == null || !a.name) { out.push(a); continue; }
    const k = `${a.platform}|${a.name.trim().toLowerCase()}|${a.followers}`;
    const first = kept.get(k);
    if (!first) { kept.set(k, a); out.push(a); continue; }
    if (a.url.length < first.url.length) { kept.set(k, a); out[out.indexOf(first)] = a; }
  }
  return out;
}

export function accountUrl(p: { platform: Platform; slug: string; kind?: "company" | "profile" }): string {
  switch (p.platform) {
    case "instagram": return `https://www.instagram.com/${p.slug}/`;
    case "x": return `https://x.com/${p.slug}`;
    case "linkedin": return `https://www.linkedin.com/${p.kind === "company" ? "company" : "in"}/${p.slug}/`;
    case "facebook": return `https://www.facebook.com/${p.slug}`;
    case "youtube": return `https://www.youtube.com/${p.slug}`;
    case "tiktok": return `https://www.tiktok.com/${p.slug}`;
    default: return p.slug;
  }
}

/** The same address however it was typed: no scheme, no www, no trailing slash, no tracking. */
export function sameUrl(raw: string): string {
  try {
    const u = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
    return `${u.hostname.replace(/^www\./, "").toLowerCase()}${u.pathname.replace(/\/+$/, "")}${u.hash}`;
  } catch { return raw.trim().toLowerCase(); }
}

const URL_RE = /(?:https?:\/\/|www\.)[^\s,;)>"']+/gi;
export const urlsIn = (text: string): string[] => (text.match(URL_RE) ?? []).map((u) => u.replace(/[.!?:]+$/, ""));

// What Adam took off the page. Pinned posts: "he probably doesn't even know what that is". Their next video: "we can remove completely". New assets and a new bio come after the brand work.
const REFUSED: [RegExp, string][] = [
  [/\bfäst(a|er|e|s)?\b|fästa inlägg|\bpinned?\b|\bpinning\b/i, "pinned posts are off the page"],
  [/nästa video|next video|spela in en video|record a video|film a video|filma en video/i, "a video to make is off the page: only what they already have"],
  [/\b(pixel|utm|tag manager|retarget)/i, "too technical for this page"],
];
/**
 * Links are only removed, never added (Adam, 7 Nov 2026: "just remove the link … If it would be anything, it's what I say in the Loom that they should remove which links so that they only
 * have one link in there"). The link we picked was often wrong: Mattias Moss's went to one talk in one city, and not everyone can go there.
 */
const ADD_LINK = /lägg (in|till) (den här (länken|adressen)?|en länk|länken|adressen)\b|lägg till länk|klistra in (länken|adressen)|byt (ut )?länk|ändra länk|titel på länken|länktitel|länkens titel|add (this|a|the) link|add link|paste (this|the) (link|address|url)|(change|replace|swap) the link|link title|title (of|for) the link|url (box|field)/i;
/** Words that send people to the link or promise what is behind it: the link is theirs to pick, so what is behind it is unknown. */
const POINTS_AT_LINK = /i länken|länken (nedan|i bion|här|under)|via länken|klicka på länken|link (below|in (the|my) bio)|click the link|in the link|via the link/i;

/** Only the profile on the page: links, bio, the channel's About. Not each video's description (7 Nov 2026). Checked on the instruction, not on the words to paste. */
const VIDEO_DESCRIPTION = /under (en|varje|dina|alla|din senaste|videon|videorna)\b.*video|videons beskrivning|beskrivningen (under|till|på) (en|varje|dina|alla|videon|videorna)|\b(a|each|every|your|the) videos?'?s? description|description (of|under|on) (a|each|every|your|the) video|under (a|each|every|your|the) videos?\b/i;

/** The two boxes on the page, in this order. */
export const PAGE_PLATFORMS = ["instagram", "youtube"] as const;
export const MAX_ACCOUNTS = PAGE_PLATFORMS.length;

/**
 * The accounts worth asking them to open: at most two boxes, their biggest Instagram and their biggest YouTube channel. Adam, 7 Nov 2026: "we can't have too much actionable steps because then
 * they're not even gonna read it … let's only do for Instagram and YouTube like fixing links and fixing the bio or the about section if it's YouTube … max two boxes". Before that it was up to four
 * accounts of any platform (Axel Moss's eight cards, 5 Nov). Someone with neither gets one box: their biggest account.
 */
export function pickAccounts<T extends { platform: Platform; followers?: number | null }>(accounts: T[]): T[] {
  const biggestFirst = (x: T, y: T) => (y.followers ?? -1) - (x.followers ?? -1);
  const picked = PAGE_PLATFORMS.map((p) => accounts.filter((a) => a.platform === p).sort(biggestFirst)[0]).filter((a): a is T => !!a);
  return picked.length ? picked : [...accounts].sort(biggestFirst).slice(0, 1);
}

export const BIO_MIN_FOLLOWERS = 1000;

/**
 * The bio on the card of the Instagram it was written for, so he knows where it goes. Adam on Simon Hart's page, 4 Nov 2026: keep the bio, and "make sure the shorter bio also says
 * bio (but shorter version)". On Axel Moss's, with 273 followers on that Instagram: "just text that he doesn't know where it should go". So: only on an account with a real audience.
 * The writer's line to add to the bio goes: the whole bio replaces it.
 */
export function withBioSteps(accounts: PageAccount[], handle: string | null | undefined, profile: { name?: string | null; bio?: string | null; short?: string | null } | null | undefined, lang: "sv" | "en"): PageAccount[] {
  const h = (handle ?? "").trim().replace(/^@/, "").toLowerCase();
  if (!h || !profile?.bio?.trim()) return accounts;
  const sv = lang === "sv";
  return accounts.map((a) => {
    if (a.platform !== "instagram" || a.label.replace(/^@/, "").toLowerCase() !== h || (a.followers ?? 0) < BIO_MIN_FOLLOWERS) return a;
    const extra: PageStep[] = [
      ...(profile.name?.trim() ? [{ do: sv ? "Namnfält. Byt namnet i Redigera profil till det här:" : "Name field. In Edit profile, change the name to this:", paste: profile.name.trim() }] : []),
      { do: sv ? "Bio. Byt texten i Presentation mot den här:" : "Bio. Replace the text in your bio with this:", paste: profile.bio!.trim() },
      ...(profile.short?.trim() ? [{ do: sv ? "Bio (kortare version). Samma ställe, om du vill ha den kortare:" : "Bio (shorter version). Same place, if you want it shorter:", paste: profile.short.trim() }] : []),
    ];
    return { ...a, steps: [...a.steps.filter((s) => !/presentation|\bbio\b/i.test(s.do)), ...extra] };
  });
}

const BIO_WORDS = /presentation|\bbio(n)?\b|namnfält|name field|byt (ditt )?namn|change (your|the) name/i;
/** A step on Instagram that writes the bio or the name field. A step that only removes links ("ta bort länkarna i bion") is not one. */
export function isBioStep(s: { do: string; paste?: string | null }): boolean {
  if (!s.paste && /länk|link/i.test(s.do)) return false;
  return BIO_WORDS.test(s.do);
}

/**
 * The page for the 9 Nov Loom (lib/loom-version.ts isV2Page) has the bio, the name field and the link in a box of their own near the top, so their Instagram's box keeps
 * only the other fixes and never a second, different bio.
 */
export function withoutBioSteps<T extends { platform: Platform; steps: PageStep[] }>(accounts: T[]): T[] {
  return accounts.map((a) => (a.platform === "instagram" ? { ...a, steps: a.steps.filter((s) => !isBioStep(s)) } : a));
}

export interface StepAnswer { key?: unknown; steps?: unknown }

/**
 * What the writer gave back, kept only where it holds: a known account, no refused step, no address that does not exist on their accounts or site.
 * Returns what is left plus what was wrong, so the writer gets one more try with the reasons in hand.
 */
export function cleanSteps(raw: StepAnswer[], found: FoundAccount[], knownUrls: string[], opts: { readyBio?: boolean } = {}): { accounts: PageAccount[]; problems: string[] } {
  const known = new Set(knownUrls.map(sameUrl));
  const byKey = new Map(found.map((a) => [a.key, a]));
  const problems: string[] = [];
  const tidy = (s: string) => s.replace(/\s*[—–]\s*/g, ", ").replace(/ ,/g, ",").replace(/!+/g, ".").trim();
  const accounts: PageAccount[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const key = String(r.key ?? "");
    const a = byKey.get(key);
    if (!a) { problems.push(`"${key}" is not an account on the list`); continue; }
    if (seen.has(key)) continue;
    seen.add(key);
    const steps: PageStep[] = [];
    for (const s of (Array.isArray(r.steps) ? r.steps : []) as { do?: unknown; paste?: unknown }[]) {
      const what = tidy(String(s?.do ?? ""));
      const paste = typeof s?.paste === "string" && s.paste.trim() ? s.paste.replace(/\s*[—–]\s*/g, ", ").trim() : null;
      if (!what) continue;
      if (paste && /:\s*$/.test(paste)) { problems.push(`${a.label}: "${paste}" stops on a colon, the words have to be whole`); continue; }
      const whole = `${what}\n${paste ?? ""}`;
      const refused = REFUSED.find(([re]) => re.test(whole));
      if (refused) { problems.push(`${a.label}: "${what.slice(0, 70)}": ${refused[1]}`); continue; }
      if (opts.readyBio && a.platform === "instagram" && isBioStep({ do: what, paste })) { problems.push(`${a.label}: "${what.slice(0, 70)}": the new bio and the name field are already in their own box on the page, the Instagram box only removes links`); continue; }
      if (VIDEO_DESCRIPTION.test(what)) { problems.push(`${a.label}: "${what.slice(0, 70)}": video descriptions are off the page, only the profile's links, bio and About`); continue; }
      // No link from us (Adam, 7 Nov 2026): the one picked was often wrong, Mattias Moss's went to one talk in one city. Links are only removed, as he says in the Loom.
      if (paste && urlsIn(paste).length) { problems.push(`${a.label}: "${paste.slice(0, 70)}": no web address to paste, which link stays is theirs`); continue; }
      if (ADD_LINK.test(what)) { problems.push(`${a.label}: "${what.slice(0, 70)}": adding, swapping or titling a link is off the page, links are only removed`); continue; }
      if (paste && POINTS_AT_LINK.test(paste)) { problems.push(`${a.label}: "${paste.slice(0, 70)}": the words can't send people to the link or say what is behind it`); continue; }
      const stranger = urlsIn(whole).find((u) => !known.has(sameUrl(u)));
      if (stranger) { problems.push(`${a.label}: ${stranger} is not on their accounts or site, use one that is`); continue; }
      steps.push({ do: what, ...(paste ? { paste } : {}) });
    }
    if (steps.length) accounts.push({ platform: a.platform, label: a.label, url: a.url, followers: a.followers ?? null, steps: steps.slice(0, 3) });
  }
  return { accounts: pickAccounts(accounts), problems };
}
