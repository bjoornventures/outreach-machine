// Client-safe half of the high-value lane: the link vocabulary, the paste parser, and the shapes
// the board is drawn from.
//
// Kept apart from lib/high-value.ts on purpose — that file imports ./db (the service-role
// Supabase client), and pulling it into a "use client" component would drag a server secret path
// into the browser bundle. Same split, same reason, as lib/research-links-shared.ts.
//
// Everything here is pure: no I/O, no database, no environment. That is also what makes the
// parser testable and what lets the import preview run the EXACT function the import runs.

import type { Contact, Touch } from "@/lib/types";

// ─────────────────────────────────────────────────────────────────────────────
// Links
// ─────────────────────────────────────────────────────────────────────────────

/** The channels the parser knows how to name. Anything else is kept as a plain extra link. */
export type LinkKind =
  | "linkedin" | "instagram" | "youtube" | "tiktok" | "x" | "facebook" | "website" | "other";

// LinkedIn and the website have real contacts columns; everything else rides in
// `channels_extra`, which is jsonb and already exists for exactly this ("alternates, never the
// primary" — 0019). YouTube is the case that forced the point: it is the single most useful link
// for judging whether someone is worth building an asset for, and there has never been a column
// for it.
export function classifyLink(raw: string): LinkKind {
  let host = "";
  try { host = new URL(raw).hostname.toLowerCase().replace(/^www\./, ""); } catch { return "other"; }
  if (host.endsWith("linkedin.com")) return "linkedin";
  if (host.endsWith("instagram.com")) return "instagram";
  if (host.endsWith("youtube.com") || host === "youtu.be") return "youtube";
  if (host.endsWith("tiktok.com")) return "tiktok";
  if (host === "x.com" || host.endsWith("twitter.com")) return "x";
  if (host.endsWith("facebook.com") || host === "fb.com") return "facebook";
  return "website";
}

/** instagram.com/handle-05f87/?hl=sv → handle-05f87. The row stores a handle, not a URL. */
export function instagramHandleFrom(raw: string): string | null {
  try {
    const seg = new URL(raw).pathname.split("/").filter(Boolean)[0];
    return seg && !["p", "reel", "reels", "explore", "stories"].includes(seg) ? seg.replace(/^@/, "") : null;
  } catch { return null; }
}

// ─────────────────────────────────────────────────────────────────────────────
// The paste parser
// ─────────────────────────────────────────────────────────────────────────────

export interface ParsedPerson {
  name: string | null;
  company: string | null;
  email: string | null;
  linkedin_url: string | null;
  instagram_handle: string | null;
  website: string | null;
  /** youtube / tiktok / x / facebook / other, keyed by kind. Multiple 'other' links are joined. */
  links: Partial<Record<LinkKind, string>>;
  /** Every link found, in the order found, so nothing silently disappears from the paste. */
  all_links: string[];
  /** The website came from the email's domain rather than from a link in the document. */
  website_inferred: boolean;
  /** The other addresses in the block, best first. Kept so the preview can swap in one click and
   *  so nothing in the document is silently discarded. */
  alt_emails: string[];
  phone: string | null;
  /** Human-readable reasons this row is not ready. Shown, never used to reject. */
  problems: string[];
  /** The raw block, so a mis-parse can be seen next to what it was parsed from. */
  raw: string;
}

/**
 * Order the addresses in a block, best first.
 *
 * These blocks routinely carry three or four: a personal one, the company's info@, sometimes a
 * manager's. Taking whichever came first is a coin toss — Vilgot's block leads with a gmail and
 * ends with the company address, and picking the gmail loses BOTH the better contact and the
 * website the domain would have given us.
 *
 * So the domain is weighted above the mailbox name: a company domain (+3) beats a real-looking
 * local part (+2). info@theircompany.se therefore outranks them@gmail.com — it reaches the
 * business and it identifies the site the asset gets researched from. Everything else is kept as
 * an alternate, one click away in the preview, rather than thrown away.
 */
function rankEmails(list: string[]): string[] {
  const GENERIC = /^(info|support|hej|hello|hallo|kontakt|contact|kontor|office|mail|post|admin|hi|sales|team)$/i;
  const score = (e: string) => {
    const [local, domain] = e.toLowerCase().split("@");
    return (domain && !FREE_MAIL.has(domain) ? 3 : 0) + (local && !GENERIC.test(local) ? 2 : 0);
  };
  return [...list].sort((a, b) => score(b) - score(a));
}

/** A company address is its domain. Exported because filling the email in on the board has to
 *  reach the same conclusion the parser did. */
export function websiteFromEmail(email: string): string | null {
  const domain = email.split("@")[1]?.trim().toLowerCase();
  return domain && !FREE_MAIL.has(domain) ? `https://${domain}` : null;
}

/** Mailboxes whose domain says nothing about the company. */
const FREE_MAIL = new Set([
  "gmail.com", "googlemail.com", "hotmail.com", "hotmail.co.uk", "hotmail.se", "outlook.com",
  "outlook.se", "live.com", "live.se", "msn.com", "yahoo.com", "yahoo.co.uk", "icloud.com",
  "me.com", "mac.com", "protonmail.com", "proton.me", "aol.com", "gmx.com", "telia.com",
  "bredband.net", "comhem.se", "spray.se", "online.no", "hotmail.no", "mail.com",
]);

const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
// Bare domains count too — a document of prospects is as likely to say "acme.se" as
// "https://acme.se", and losing the website loses the thing the asset gets researched from.
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s,;<>()"']+|\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|se|no|dk|fi|io|co|net|org|ai|app|nu|eu|de|nl|uk|me)\b(?:\/[^\s,;<>()"']*)?/gi;

/** Strip list bullets, "1." numbering and stray punctuation from a name line. */
function cleanName(s: string): string {
  return s
    .replace(/^[\s\-–—*•·>#]+/, "")
    .replace(/^\d{1,3}[.)]\s+/, "")
    .replace(/[\s:;,\-–—|]+$/, "")
    .trim();
}

/**
 * A section heading, not a person — "HIGH VALUE PROSPECTS", "## Sverige", "Prospects:".
 *
 * Only ever tested against the FIRST line of a chunk, and only used to stop a heading inflating
 * the has-more-than-one-person count below. A heading left in place is worse than it sounds: it
 * makes a one-person stanza look like two, which shatters that person across their own links.
 */
function isHeading(line: string): boolean {
  const s = line.trim();
  if (!s) return false;
  if (/^#{1,6}\s/.test(s)) return true;
  if (/^[^a-zà-ÿ]{4,}$/.test(s) && s.split(/\s+/).length >= 2) return true;  // ALL CAPS, 2+ words
  return /^[\wåäöÅÄÖ ]{3,40}:$/.test(s);                                     // "Prospects:"
}

const EMAIL_ONE = /[\w.+-]+@[\w-]+\.[\w.-]+/;
const URL_ONE = new RegExp(URL_RE.source, "i");

// A phone number, Swedish or international, however it is spaced: 0700-00 00 02, 070-000004,
// +46 700 00 19 77. Eight digits minimum so a year or a street number cannot match.
const PHONE_RE = /\+?\d[\d\s\-()./]{6,}\d/g;

function phoneIn(text: string): string | null {
  for (const m of text.match(PHONE_RE) ?? []) {
    if (m.replace(/\D/g, "").length >= 8) return m.trim();
  }
  return null;
}

/**
 * A line carrying neither a link, an address nor a phone number — i.e. a line that can only be
 * a name.
 *
 * ⚠ THE PHONE CLAUSE IS NOT COSMETIC. This predicate is what decides whether a chunk holds one
 * person or several, and without it every line like "Telefon: 0700-00 00 02" read as a second
 * name: a fourteen-person document parsed into thirty-five rows, with five people shattered
 * across their own links. Anything that is obviously not a name has to be excluded here, and a
 * label with the value stripped off ("Tel:", "Tobias på kontoret:") is not a name either.
 */
function isIdentityLine(line: string): boolean {
  if (EMAIL_ONE.test(line)) return false;
  if (URL_ONE.test(line)) return false;
  const r = residue(line, []);
  // ⚠ The label test runs BEFORE cleanName, which strips the trailing colon that IS the evidence:
  // "Tobias på kontoret:" cleaned reads exactly like a person's name, and did — it was the last
  // block still shattering after the phone fix.
  if (isLabelOnly(r)) return false;
  return cleanName(r).length >= 2;
}

/** A line with its links, addresses and phone numbers removed — whatever prose is left. */
function residue(line: string, emails: string[]): string {
  let s = line;
  for (const e of emails) s = s.split(e).join(" ");
  s = s.replace(URL_RE, " ").replace(PHONE_RE, " ");
  URL_RE.lastIndex = 0;
  return s.replace(/\s{2,}/g, " ").trim();
}

/** What is left of "Telefon:" / "Management:" / "Tobias på kontoret:" once its value is removed. */
function isLabelOnly(s: string): boolean {
  if (/[:：]\s*$/.test(s.trim())) return true;
  return /^(linkedin|instagram|ig|youtube|yt|tiktok|website|site|hemsida|mail|e-?mail|e-post|tel|telefon|phone|mobil|management|kontakt|contact)\s*[:\-]?$/i.test(s);
}

/**
 * Parse a pasted document into people.
 *
 * THE SPLIT IS THE WHOLE PROBLEM. These documents are written by hand and come in two shapes: a
 * stanza per person (name, then their links on their own lines) or a row per person (everything
 * comma-separated on one line). Guessing wrong in the stanza direction is the dangerous one —
 * it shatters one person into six rows, one per link — and a global "does this document contain
 * blank lines" test gets it wrong for the commonest case of all, a single person pasted alone.
 *
 * So the split is decided PER CHUNK, from evidence inside it. Blank lines break the document
 * first (they always mean something). A chunk is then split further only if it carries the marks
 * of more than one person: two addresses, two LinkedIn profiles, or two lines that can only be
 * names. One person's stanza has exactly one of each however many links trail it, which is what
 * makes this hold for the file Adam actually keeps.
 */
export function parsePaste(text: string): ParsedPerson[] {
  const body = text.replace(/\r\n?/g, "\n").trim();
  if (!body) return [];

  const out: ParsedPerson[] = [];
  for (const chunk of body.split(/\n[ \t]*\n+/)) {
    const lines = chunk.split("\n").filter((l) => l.trim());
    if (!lines.length) continue;

    // A leading heading is dropped before anything is counted or parsed.
    const rows = isHeading(lines[0]) ? lines.slice(1) : lines;
    if (!rows.length) continue;

    const body2 = rows.join("\n");
    const emails = (body2.match(EMAIL_RE) ?? []).length;
    EMAIL_RE.lastIndex = 0;
    const linkedins = (body2.match(/linkedin\.com\/in\//gi) ?? []).length;
    const identities = rows.filter(isIdentityLine).length;

    // Exactly one name line means exactly one person's stanza, however many addresses trail it
    // — a personal address and the company's info@ on consecutive lines is one prospect, not two,
    // and splitting on the email count alone turned that stanza into four rows.
    const many = identities > 1 || linkedins > 1 || (emails > 1 && identities !== 1);
    for (const block of many ? rows : [body2]) {
      const p = parseBlock(block);
      if (p) out.push(p);
    }
  }
  return out;
}

/**
 * Parse a blob as ONE person, whatever its shape.
 *
 * parsePaste() splits; this deliberately does not. It is what the per-card "paste anything" box
 * uses: everything in that box belongs to the person whose card it is, so five links on five
 * lines are five channels for them, not five prospects.
 */
export function parseOne(text: string): ParsedPerson | null {
  return parseBlock(text);
}

function parseBlock(block: string): ParsedPerson | null {
  const raw = block.trim();
  if (!raw) return null;

  const emails = rankEmails([...new Set(raw.match(EMAIL_RE) ?? [])]);
  EMAIL_RE.lastIndex = 0;
  const phone = phoneIn(raw);
  // Take emails out before hunting URLs, or "you@yourbrand.example" donates "bjoorn.com" as a website.
  let hunting = raw;
  for (const e of emails) hunting = hunting.split(e).join(" ");

  const urls = [...new Set((hunting.match(URL_RE) ?? []).map(normaliseUrl))].filter(Boolean) as string[];
  URL_RE.lastIndex = 0;

  const links: Partial<Record<LinkKind, string>> = {};
  let linkedin: string | null = null;
  let instagram: string | null = null;
  let website: string | null = null;
  const others: string[] = [];

  for (const u of urls) {
    const kind = classifyLink(u);
    if (kind === "linkedin" && !linkedin) { linkedin = u; continue; }
    if (kind === "instagram" && !instagram) { instagram = u; continue; }
    // The FIRST non-social link is the website; later ones are extras rather than overwriting it.
    if (kind === "website" && !website) { website = u; continue; }
    if (kind === "other" || (kind === "website" && website)) { others.push(u); continue; }
    if (!links[kind]) links[kind] = u;
  }
  if (others.length) links.other = others.join(" ");

  // The name is whatever prose is left on the first line that has any, once its links and its
  // address are removed — a row-per-person line is "Niklas Shaw, anna@…, site-dc72.example", and skipping
  // any line that contains an email would throw that person's name away.
  let name: string | null = null;
  let company: string | null = null;
  for (const line of raw.split("\n")) {
    const r = residue(line, emails);
    if (isLabelOnly(r)) continue;   // "LinkedIn:", "Telefon:", "Tobias på kontoret:"
    const s = cleanName(r);
    if (s.length < 2) continue;
    const parts = s.split(/\s+[–—|]\s+|\s+-\s+|,\s*/).map(cleanName).filter(Boolean);
    if (!parts.length) continue;
    name = parts[0];
    company = parts.length > 1 ? parts.slice(1).join(", ") : null;
    break;
  }

  // A block with no identity and no channel at all is a stray line, not a person.
  if (!name && !emails.length && !urls.length) return null;

  // THE EMAIL BUYS THE WEBSITE. Adam's reason for insisting on an address is not only that it is
  // where the asset gets delivered — it is also the only reliable way to find the site the asset
  // gets researched FROM, and half these documents are a name and a work address with no link at
  // all. A company address is its domain; a free mailbox is not, and guessing gmail.com as
  // someone's website would send the research at Google.
  let inferred = false;
  if (!website && emails[0]) {
    const guessed = websiteFromEmail(emails[0]);
    if (guessed) { website = guessed; inferred = true; }
  }

  const person: ParsedPerson = {
    name,
    company,
    email: emails[0] ?? null,
    alt_emails: emails.slice(1),
    phone,
    linkedin_url: linkedin,
    instagram_handle: instagram ? instagramHandleFrom(instagram) : null,
    website,
    links,
    all_links: urls,
    website_inferred: inferred,
    problems: [],
    raw,
  };
  return { ...person, problems: problemsFor(person) };
}

/**
 * What is still missing, in words.
 *
 * Exported because the import preview lets Adam type the missing pieces in, and the warnings
 * have to clear as he does. A second copy of these three rules living in the component is how
 * a preview ends up disagreeing with the thing it is previewing.
 */
export function problemsFor(p: Pick<ParsedPerson, "name" | "email" | "website" | "website_inferred">): string[] {
  const out: string[] = [];
  if (!p.email) out.push("no email — nothing can be sent and no asset can be delivered");
  if (!p.website) out.push("no website — there is nothing to research the asset from");
  else if (p.website_inferred) out.push("website guessed from the email domain — check it");
  if (!p.name) out.push("no name — the copy has nobody to address");
  return out;
}

export function normaliseUrl(u: string): string {
  const v = u.trim().replace(/[.,;:]+$/, "");
  return /^https?:\/\//i.test(v) ? v : `https://${v}`;
}

/**
 * The six states a high-value person can be in, in the order the work happens.
 *
 * DERIVED, never stored. A status column for this would be one more thing to keep in sync with
 * the touches that actually decide what happens; the touches are the truth and the board is a
 * reading of them (stateOf in lib/high-value.ts).
 */
export type HVState = "needs_email" | "prep" | "ready" | "in_flight" | "answered" | "parked";

export const HV_STATES: { key: HVState; label: string; means: string }[] = [
  { key: "needs_email", label: "Needs an email", means: "Found, but not reachable — the address is the blocking work" },
  { key: "prep",        label: "Prep",           means: "Research, asset, channels. Nothing goes out until these are ticked" },
  { key: "ready",       label: "Ready to send",  means: "Prep is done and the asset exists. Nothing has gone out yet" },
  { key: "in_flight",   label: "In flight",      means: "Something has gone out. Follow the next step" },
  { key: "answered",    label: "Answered",       means: "They replied or booked. Out of the cadence" },
  { key: "parked",      label: "Parked",         means: "Paused, snoozed or saved for later" },
];

export interface HVStep {
  id: string;
  seq: number;
  channel: Touch["channel"];
  label: string;
  hint: string | null;
  status: Touch["status"];
  auto: boolean;
  due_at: string | null;
  outcome: string | null;
  /** Non-null = an earlier step it depends on is not done. Straight from the plan's dependencies. */
  blocked: string | null;
  /** Due now or in the past, judged once when the board is built — one clock for the whole page
   *  rather than a fresh Date.now() in every row on every render. An undated step is not overdue. */
  overdue: boolean;
}

export interface HVCard {
  id: string;
  name: string | null;
  company: string | null;
  title: string | null;
  status: Contact["status"];
  state: HVState;
  hold: Contact["hold"];
  hold_note: string | null;
  /** What Adam wrote he is going to do for this person. Free text — it differs every time. */
  plan: string | null;
  plan_updated_at: string | null;
  channels: {
    email: string | null;
    email_status: string;
    linkedin_url: string | null;
    instagram_handle: string | null;
    website: string | null;
    phone: string | null;
    /** Addresses that lost the ranking, best first. Promotable in one click on the card. */
    alt_emails: string[];
    /** youtube / tiktok / x / facebook / other, from channels_extra. */
    extra: Record<string, string>;
  };
  /** What is missing before the work is worth doing. The board leads with this. */
  missing: string[];
  prep: { done: number; total: number };
  steps: HVStep[];
  /** The next thing to actually do, already resolved against the dependencies. */
  next: HVStep | null;
  /**
   * The page built for this person, if there is one.
   *
   * WHY IT IS ON THE CARD. Step 2 of the high-value cadence is literally "Build the asset", and
   * until now it was connected to nothing — the page had to be built from the Pages tab or a
   * WhatsApp card, with no link back to the person it was for. This is that link, and the URL is
   * the whole distribution story: one link Adam pastes into email, LinkedIn, Instagram or
   * WhatsApp himself.
   *
   * ⚠ No block payload here on purpose. The board reads every card at once, and shipping every
   * write-up and image URL on every page to render a badge is the shape of query that blew the
   * egress cap once already. `has_blocks` is all the card needs to know.
   */
  page: {
    slug: string;
    url: string;
    variant: "standard" | "high_value";
    has_loom: boolean;
  } | null;
  sent: number;
  replied_at: string | null;
  booked_at: string | null;
  created_at: string;
}

export interface HVBoard {
  cards: HVCard[];
  counts: Record<HVState, number>;
  total: number;
}

export interface ChannelPatch {
  email?: string | null;
  linkedin_url?: string | null;
  instagram_handle?: string | null;
  website?: string | null;
  phone?: string | null;
  /** Extra links by kind — merged into channels_extra, never replacing the whole object. A null
   *  value REMOVES that link, which is how a wrong one gets corrected. */
  extra?: Record<string, string | null>;
  /** Replace the alternate-address list wholesale — used to add one or drop a dead one. */
  alt_emails?: string[];
}
