// Free website pass: read the company's own pages for addresses and social handles.
//
// A Dream 100 founder often lists themselves (anna@brand.com on the About page, a press contact,
// a podcast booking email). Even when they don't, the site yields the company inbox and the
// Instagram/X handles that become the fallback channel when no personal email exists.

import { domainOf } from "./names";

export interface SiteFindings {
  emails: string[];            // every address seen, any domain
  instagram: string | null;
  x: string | null;
  linkedinCompany: string | null;
  youtube: string | null;
  pagesRead: string[];
}

// Kept short on purpose: 14 paths × 3 domains × 100 people with 10s timeouts never finished.
const PATHS = ["", "/contact", "/about", "/contact-us", "/press"];
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36";
const BAD_EMAIL = /\.(png|jpe?g|gif|svg|webp|css|js)$|@(sentry|example|domain|email|yourdomain|wixpress|sentry-next)\.|^(u00|x22)|noreply|no-reply/i;

async function get(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { headers: { "user-agent": UA, accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(6_000) });
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("html")) return null;
    return (await res.text()).slice(0, 2_000_000);
  } catch { return null; }
}

/** Cloudflare's email obfuscation: data-cfemail="hex" → xor with the first byte. */
function decodeCf(hex: string): string {
  const key = parseInt(hex.slice(0, 2), 16);
  let s = "";
  for (let i = 2; i < hex.length; i += 2) s += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  return s;
}

function handle(html: string, re: RegExp, skip: RegExp): string | null {
  for (const m of html.matchAll(re)) {
    const h = m[1];
    if (h && !skip.test(h)) return h;
  }
  return null;
}

export async function crawlSite(siteOrDomain: string): Promise<SiteFindings> {
  const domain = domainOf(siteOrDomain)!;
  const out: SiteFindings = { emails: [], instagram: null, x: null, linkedinCompany: null, youtube: null, pagesRead: [] };
  const seen = new Set<string>();
  let base = `https://${domain}`;

  for (const path of PATHS) {
    const html = await get(base + path);
    if (!html) {
      if (path === "") {
        // Some sites only answer on www.
        const alt = await get(`https://www.${domain}`);
        if (!alt) return out;
        base = `https://www.${domain}`;
        scan(alt, base);
      }
      continue;
    }
    scan(html, base + path);
  }
  out.emails = [...seen];
  return out;

  function scan(rawHtml: string, url: string) {
    out.pagesRead.push(url);
    // Undo the common obfuscations before matching.
    const html = rawHtml
      .replace(/&#64;|&#x40;|\[at\]|\(at\)|\s+at\s+(?=[a-z0-9-]+\s*(\.|\[dot\]|\(dot\)))/gi, "@")
      .replace(/\[dot\]|\(dot\)/gi, ".")
      .replace(/%40/g, "@");
    for (const m of html.matchAll(/data-cfemail="([0-9a-f]+)"/gi)) seen.add(decodeCf(m[1]).toLowerCase());
    for (const m of html.matchAll(/[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}/gi)) {
      const e = m[0].toLowerCase().replace(/^mailto:/, "").replace(/\.$/, "");
      if (!BAD_EMAIL.test(e) && e.length < 80) seen.add(e);
    }
    out.instagram ??= handle(html, /instagram\.com\/([a-z0-9._]{2,30})/gi, /^(p|reel|reels|explore|accounts|stories|tv|sharer)$/i);
    out.x ??= handle(html, /(?:twitter|x)\.com\/([a-z0-9_]{2,15})(?![a-z0-9_])/gi, /^(share|intent|home|search|hashtag|i)$/i);
    out.linkedinCompany ??= handle(html, /linkedin\.com\/company\/([a-z0-9\-_%]+)/gi, /^$/);
    out.youtube ??= handle(html, /youtube\.com\/(@[a-z0-9._\-]+|c\/[a-z0-9._\-]+|channel\/[a-z0-9_\-]+)/gi, /^$/);
  }
}
