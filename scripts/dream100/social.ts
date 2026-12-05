// Social → website. For creator-founders the Instagram / YouTube profile is the front door: the bio
// carries a business email often enough, and the bio link (usually via Linktree / Oscar / Beacons /
// a funnel page) is the only reliable route to the company domain the email finders need.

import { domainOf } from "./names";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36";
const EMAIL_RE = /[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}/gi;
const JUNK_EMAIL = /\.(png|jpe?g|gif|svg|webp)$|@(sentry|example|wixpress|domain)\.|noreply|no-reply/i;

/** Hosts that are never someone's own business domain. */
const PLATFORM = new Set(("instagram facebook fb threads tiktok twitter x youtube youtu linkedin linktr linktree stan beacons " +
  "lnk campsite taplink hoo komi snipfeed later milkshake bit tinyurl rebrand t amzn amazon apple spotify podcasts anchor " +
  "substack medium calendly cal zoom google goo wa whatsapp telegram discord patreon gumroad skool kajabi mykajabi teachable " +
  "thinkific kartra clickfunnels myclickfunnels systeme leadpages typeform tally shopify myshopify paypal stripe venmo cash " +
  "eventbrite charitywater ytimg gstatic googlevideo googleusercontent googleapis cloudfront amazonaws akamaized fastly cdninstagram fbcdn wikipedia audible barnesandnoble ggpht").split(" "));
const LINK_IN_BIO = /(^|\.)(linktr\.ee|linktree\.com|stan\.store|beacons\.ai|bio\.link|lnk\.bio|campsite\.bio|taplink\.cc|hoo\.be|komi\.io|snipfeed\.co|linkin\.bio|msha\.ke|tap\.bio|direct\.me|bio\.site|solo\.to|withkoji\.com|koji\.to|linktw\.in|linkr\.bio|lnk\.to|flow\.page|hopp\.bio|allmylinks\.com|linkpop\.com|about\.me|link\.me|pillar\.io|shor\.by|linkbio\.co|carrd\.co|lynx\.bio|joinstan\.com|linkfly\.to)$/i;
const SHORTENER = /(^|\.)(bit\.ly|tinyurl\.com|rebrand\.ly|t\.co|ow\.ly|buff\.ly|lnkd\.in|geni\.us|amzn\.to)$/i;

export const isPlatform = (host: string) => PLATFORM.has(registrable(host).split(".")[0]) || LINK_IN_BIO.test(host);

/** Two-label "registrable" domain, aware of the common two-part TLDs (acme.co.uk, acme.com.au). */
export function registrable(host: string): string {
  const parts = host.toLowerCase().replace(/^www\./, "").split(".");
  if (parts.length <= 2) return parts.join(".");
  const twoPart = /^(co|com|org|net|ac|gov)$/.test(parts.at(-2)!) && parts.at(-1)!.length === 2;
  return parts.slice(twoPart ? -3 : -2).join(".");
}

async function fetchText(url: string): Promise<{ url: string; html: string } | null> {
  try {
    const res = await fetch(url, { headers: { "user-agent": UA, "accept-language": "en" }, redirect: "follow", signal: AbortSignal.timeout(12_000) });
    if (!res.ok) return null;
    return { url: res.url, html: (await res.text()).slice(0, 3_000_000) };
  } catch { return null; }
}

export function emailsIn(text: string): string[] {
  const t = text.replace(/\s*\[at\]\s*|\s*\(at\)\s*/gi, "@").replace(/\s*\[dot\]\s*|\s*\(dot\)\s*/gi, ".");
  return [...new Set((t.match(EMAIL_RE) ?? []).map((e) => e.toLowerCase().replace(/\.$/, "")).filter((e) => !JUNK_EMAIL.test(e)))];
}

/** Every outbound http link in a page, de-duplicated (handles YouTube's /redirect?q= wrapping). */
function outboundLinks(html: string): string[] {
  const out = new Set<string>();
  // YouTube writes the separator as a JSON-escaped \u0026, so match q= on its own.
  for (const m of html.matchAll(/q=(https?%3A%2F%2F[^&"\\]+)/g)) out.add(decodeURIComponent(m[1]));
  for (const m of html.matchAll(/(?:href=|"url":)"(https?:\/\/[^"\\\s]+)"/g)) out.add(m[1].replace(/\\u0026/g, "&"));
  return [...out];
}

/** Follow shorteners and link-in-bio pages one hop; return final business URLs + any emails seen. */
export async function expandLinks(urls: string[]): Promise<{ sites: string[]; emails: string[] }> {
  const sites = new Set<string>();
  const emails = new Set<string>();
  for (const u of urls.slice(0, 12)) {
    const host = domainOf(u);
    if (!host) continue;
    if (SHORTENER.test(host)) {
      const r = await fetchText(u);
      const fin = r ? domainOf(r.url) : null;
      if (fin && !isPlatform(fin)) sites.add(r!.url);
      continue;
    }
    if (LINK_IN_BIO.test(host)) {
      const r = await fetchText(u);
      if (!r) continue;
      emailsIn(r.html).forEach((e) => emails.add(e));
      for (const l of outboundLinks(r.html)) {
        const h = domainOf(l);
        if (h && !isPlatform(h)) sites.add(l);
        if (l.startsWith("mailto:")) emails.add(l.slice(7).toLowerCase());
      }
      for (const m of r.html.matchAll(/mailto:([^"'?\s]+)/gi)) emails.add(decodeURIComponent(m[1]).toLowerCase());
      continue;
    }
    if (!isPlatform(host)) sites.add(u);
  }
  return { sites: [...sites], emails: [...emails].filter((e) => !JUNK_EMAIL.test(e)) };
}

export interface YouTubeAbout { links: string[]; emails: string[]; title: string | null }

/** Channel About page, no API key: description emails + the channel's link list. */
export async function youtubeAbout(channelUrl: string): Promise<YouTubeAbout> {
  const base = channelUrl.replace(/\/(featured|videos|about|shorts|streams)\/?$/, "").replace(/\/$/, "");
  // A /watch?v= link (one row in the list is a video) → the video page names its channel.
  let url = base;
  if (/watch\?v=|youtu\.be\//.test(base)) {
    const v = await fetchText(base);
    const ch = v?.html.match(/"canonicalBaseUrl":"(\/@[^"]+)"/)?.[1] ?? v?.html.match(/"ownerProfileUrl":"https?:\/\/www\.youtube\.com(\/@[^"]+)"/)?.[1];
    if (!ch) return { links: [], emails: [], title: null };
    url = `https://www.youtube.com${ch}`;
  }
  const r = await fetchText(`${url}/about`);
  if (!r) return { links: [], emails: [], title: null };
  const title = r.html.match(/<meta property="og:title" content="([^"]+)"/)?.[1] ?? null;
  // Only the channel's own link list (YouTube wraps those as /redirect?q=); every other URL in the
  // page is player and image plumbing (googleusercontent, ggpht, googlevideo…).
  const links = [...new Set([...r.html.matchAll(/q=(https?%3A%2F%2F[^&"\\]+)/g)].map((m) => decodeURIComponent(m[1])))]
    .filter((l) => { const h = domainOf(l); return h && !isPlatform(h); });
  return { links, emails: emailsIn(r.html), title };
}

export function igUsername(s: string | null | undefined): string | null {
  if (!s) return null;
  const m = s.match(/instagram\.com\/([a-z0-9._]{1,30})/i);
  if (m) return m[1].toLowerCase();
  const h = s.trim().replace(/^@/, "");
  return /^[a-z0-9._]{2,30}$/i.test(h) ? h.toLowerCase() : null;
}

/**
 * Is this site actually theirs? Homepage must mention their IG handle, or their full name.
 * Guards the "firstnamelastname.com" guess against a namesake's site.
 */
export async function siteMentions(domain: string, needles: string[]): Promise<boolean> {
  const r = await fetchText(`https://${domain}`) ?? await fetchText(`https://www.${domain}`);
  if (!r) return false;
  const h = r.html.toLowerCase();
  return needles.filter(Boolean).some((n) => h.includes(n.toLowerCase()));
}
