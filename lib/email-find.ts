// Reading email addresses out of a page, pure: the hunt (lib/worker/email-hunt.ts) and its tests share it.

const MAIL = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi;
const FILE = /\.(png|jpe?g|gif|svg|webp|css|js|woff2?)$/i;
/** Never a person: placeholders, site builders and error trackers. */
const JUNK_DOMAIN = /(^|\.)(example|domain|yourdomain|email|sentry|sentry-next|wixpress|wix|squarespace|godaddy|shopify|webflow|wordpress|mailchimp|klaviyo|kajabi|hubspot|stripe|paypal|google|gstatic|cloudflare|apple|facebook|instagram|linkedin|youtube|schema|w3)\.[a-z.]+$/i;
const JUNK_LOCAL = /^(your|yourname|name|email|user|test|someone|firstname|first\.last|you|privacy|dpo|gdpr|legal|abuse|postmaster|webmaster|unsubscribe|noreply|no-reply|donotreply|billing|careers|jobs|recruitment|accounts|data|dataprotection|compliance)$/i;
const FREE_MAIL = /^(gmail|googlemail|hotmail|outlook|live|icloud|me|yahoo|proton|protonmail|aol|msn|telia|spray|bredband|comhem)\./i;

/** Every address in a text, the disguised ones too: "name [at] site [dot] com", "name at site dot com", &#64;. */
export function emailsIn(text: string): string[] {
  const plain = (text ?? "")
    // text inside a page's JSON: a literal \\n in front of "info@x.se" read as ninfo@x.se (Emil, 2 Nov 2026)
    .replace(/\\u00([0-9a-f]{2})/gi, (_, h: string) => ` ${String.fromCharCode(parseInt(h, 16))} `).replace(/\\[nrt]/g, " ")
    .replace(/&#0*64;|&commat;|%40/gi, "@").replace(/&#0*46;|&period;/gi, ".")
    .replace(/\s*(?:\[\s*at\s*\]|\(\s*at\s*\)|\{\s*at\s*\}|\[\s*snabel-?a\s*\]|\(\s*snabel-?a\s*\))\s*/gi, "@")
    .replace(/\s*(?:\[\s*dot\s*\]|\(\s*dot\s*\)|\{\s*dot\s*\}|\[\s*punkt\s*\]|\(\s*punkt\s*\))\s*/gi, ".")
    .replace(/\b([a-z0-9._-]+)\s+at\s+([a-z0-9-]+)\s+dot\s+([a-z]{2,})\b/gi, "$1@$2.$3")
    .replace(/mailto:/gi, " ");
  return [...new Set((plain.match(MAIL) ?? []).map((m) => m.toLowerCase().replace(/\.+$/, "")))].filter((m) => !FILE.test(m) && !/\+[0-9a-f-]{12,}@/.test(m));
}

/** site-0fca.example from apply.themembersclub.com, and company.co.uk stays whole. */
export function rootDomain(host: string): string {
  const parts = host.toLowerCase().replace(/^www\./, "").split(".");
  const twoLevel = parts.length >= 3 && /^(co|com|org|net|ac|gov|id)$/.test(parts[parts.length - 2]) && parts[parts.length - 1].length === 2;
  return parts.slice(twoLevel ? -3 : -2).join(".");
}

export const hostOf = (u: string | null | undefined): string => {
  try { return u ? new URL(/^https?:/i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, "").toLowerCase() : ""; } catch { return ""; }
};

const plainName = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/**
 * Worth keeping when it was seen on one of their pages. Anything at their main site's domain. Elsewhere it has to carry their name:
 * the first run took support@ of a tool someone linked to, and a stranger's Gmail from a podcast with the same last name.
 */
export function keepEmail(email: string, own: { primary: Set<string>; linked?: Set<string>; names?: string[] }): boolean {
  const [local, domain] = email.split("@");
  if (!local || !domain || JUNK_LOCAL.test(local) || JUNK_DOMAIN.test(domain)) return false;
  const root = rootDomain(domain);
  if (own.primary.has(root)) return true;
  const theirs = (own.names ?? []).some((n) => n.length > 2 && plainName(local).includes(plainName(n)));
  return theirs && (!!own.linked?.has(root) || FREE_MAIL.test(domain));
}

/** The pages of a site most likely to hold an address, from its own links first, then the usual paths. */
export function pagesToRead(html: string, base: string, max = 10): string[] {
  const WANT = /contact|kontakt|about|om-?oss|om-?mig|\/om\b|privacy|integritet|terms|villkor|legal|imprint|impressum|press|media|speak|forelas|föreläs|work-with|booking|boka|team|faq/i;
  const out = new Set<string>();
  let origin = "";
  try { origin = new URL(base).origin; } catch { return []; }
  for (const m of (html ?? "").matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]{0,160}?)<\/a>/gi)) {
    if (!WANT.test(m[1]) && !WANT.test(m[2].replace(/<[^>]+>/g, " "))) continue;
    try { const u = new URL(m[1], base); if (u.origin === origin && !/\.(pdf|png|jpe?g|zip)$/i.test(u.pathname)) out.add(u.href.split("#")[0]); } catch { /* not a link */ }
  }
  for (const p of ["/contact", "/contact-us", "/kontakt", "/about", "/about-us", "/om-oss", "/privacy-policy", "/privacy", "/integritetspolicy", "/terms", "/press", "/media"]) out.add(`${origin}${p}`);
  return [...out].slice(0, max);
}
