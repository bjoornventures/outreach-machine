// Input parsing + name/email-pattern helpers for the Dream 100 email finder.
//
// The list arrives in whatever shape Adam has it in — a CSV export, a pasted Google Sheet, a text
// file of "Name, Company, site" lines — so the parser detects columns by header name first and by
// content second (a cell that looks like a LinkedIn URL is the LinkedIn URL, wherever it sits).

import { parseCsv } from "../../lib/email-import";

export interface Person {
  id: string;
  row: number;
  fullName: string;
  first: string;
  last: string;
  company: string | null;
  title: string | null;
  domain: string | null;
  website: string | null;
  linkedin: string | null;
  instagram: string | null;
  youtube: string | null;
  notes: string | null;
}

const HEADERS: Record<keyof Omit<Person, "id" | "row">, string[]> = {
  fullName: ["name", "full name", "fullname", "contact", "person", "namn"],
  first: ["first name", "firstname", "first", "förnamn", "fornamn"],
  last: ["last name", "lastname", "last", "surname", "efternamn"],
  company: ["company", "company name", "organization", "organisation", "business", "brand", "företag", "foretag"],
  title: ["title", "job title", "role", "position", "titel"],
  domain: ["domain", "company domain", "email domain"],
  website: ["website", "site", "url", "company website", "web", "hemsida"],
  linkedin: ["linkedin", "linkedin url", "linkedin profile", "person linkedin url", "li"],
  instagram: ["instagram", "ig", "instagram url", "ig handle"],
  youtube: ["youtube", "yt", "youtube url", "channel"],
  notes: ["notes", "note", "why", "comment", "anteckning"],
};
// A catch-all "social link" column is classified per cell by what the link points at.
const SOCIAL_HEADERS = ["social link", "social", "social links", "link", "profile", "handle"];

const norm = (s: string) => s.trim().toLowerCase().replace(/[_\-]+/g, " ").replace(/\s+/g, " ");
const clean = (s: string | undefined | null) => (s && s.trim() ? s.trim() : null);

export const isLinkedIn = (s: string) => /linkedin\.com\/in\//i.test(s);
const isInstagram = (s: string) => /instagram\.com\//i.test(s) || /^@[a-z0-9._]{2,30}$/i.test(s.trim());
const isYouTube = (s: string) => /youtube\.com\/|youtu\.be\//i.test(s);

/** Route one social cell to the right field. A bare word in a social column is an IG handle. */
function classifySocial(c: string, rec: Record<string, string | null>) {
  const v = c.trim();
  if (!v) return;
  if (isLinkedIn(v)) rec.linkedin ??= v;
  else if (isYouTube(v)) rec.youtube ??= v;
  else if (isInstagram(v) || /^[a-z0-9._]{2,30}$/i.test(v)) rec.instagram ??= v;
  else if (looksLikeSite(v)) rec.website ??= v;
}
const looksLikeSite = (s: string) => /^(https?:\/\/)?(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(s.trim()) && !/\s/.test(s.trim());

/** Bare registrable-ish host from a URL or domain ("https://www.acme.se/x" → "acme.se"). */
export function domainOf(u: string | null | undefined): string | null {
  if (!u) return null;
  const s = u.trim();
  if (!s) return null;
  try {
    const host = new URL(s.startsWith("http") ? s : `https://${s}`).hostname.toLowerCase().replace(/^www\./, "");
    return host.includes(".") ? host : null;
  } catch { return null; }
}

/** "Dr. Niklas-Cole von Euler PhD" → first "Niklas-Cole", last "von Euler". */
export function splitName(full: string): { first: string; last: string } {
  const parts = full
    .replace(/\(.*?\)/g, " ")
    .replace(/,.*$/, "")
    .split(/\s+/)
    .filter((w) => w && !/^(dr|mr|mrs|ms|prof|sir)\.?$/i.test(w) && !/^(phd|md|mba|jr|sr|ii|iii)\.?$/i.test(w));
  if (parts.length === 0) return { first: "", last: "" };
  if (parts.length === 1) return { first: parts[0], last: "" };
  // Particles belong to the surname: "van der Björk", "von Euler", "de la Cruz".
  let i = parts.length - 1;
  while (i > 1 && /^(van|von|der|den|de|del|della|di|da|la|le|du|af|zu|bin|al)$/i.test(parts[i - 1])) i--;
  return { first: parts[0], last: parts.slice(i).join(" ") };
}

export function parseList(text: string): Person[] {
  const trimmed = text.trim();
  if (trimmed.startsWith("[")) return fromObjects(JSON.parse(trimmed));

  // Tab-separated (pasted from Sheets) or comma CSV.
  const tsv = trimmed.split("\n")[0].includes("\t");
  const rows = tsv
    ? trimmed.split(/\r?\n/).map((l) => l.split("\t"))
    : parseCsv(trimmed);
  if (!rows.length) return [];

  const header = rows[0].map(norm);
  const idx: Partial<Record<keyof typeof HEADERS, number>> = {};
  for (const [field, names] of Object.entries(HEADERS) as [keyof typeof HEADERS, string[]][]) {
    const i = header.findIndex((h) => names.includes(h));
    if (i !== -1) idx[field] = i;
  }
  const socialCol = header.findIndex((h) => SOCIAL_HEADERS.includes(h));
  const hasHeader = idx.fullName !== undefined || idx.first !== undefined || idx.company !== undefined;
  const body = hasHeader ? rows.slice(1) : rows;

  const out: Person[] = [];
  body.forEach((cells, n) => {
    if (!cells.some((c) => c && c.trim())) return;
    const rec: Record<string, string | null> = {};
    if (hasHeader) {
      for (const [field, i] of Object.entries(idx)) rec[field] = clean(cells[i as number]);
      // Cells in unmapped columns still get a chance by content.
      if (socialCol !== -1 && cells[socialCol]) {
        // One cell may hold several links ("linkedin… youtube…").
        for (const part of cells[socialCol].split(/\s+/)) classifySocial(part, rec);
      }
      cells.forEach((c, i) => {
        if (Object.values(idx).includes(i) || i === socialCol || !c) return;
        if (isLinkedIn(c) && !rec.linkedin) rec.linkedin = c.trim();
        else if (isYouTube(c) && !rec.youtube) rec.youtube = c.trim();
        else if (isInstagram(c) && !rec.instagram) rec.instagram = c.trim();
      });
    } else {
      // No header: classify each cell by content; free text = name, then company.
      const text: string[] = [];
      for (const c of cells.map((x) => x?.trim()).filter(Boolean) as string[]) {
        if (isLinkedIn(c)) rec.linkedin ??= c;
        else if (isYouTube(c)) rec.youtube ??= c;
        else if (isInstagram(c)) rec.instagram ??= c;
        else if (looksLikeSite(c)) rec.website ??= c;
        else text.push(c);
      }
      rec.fullName = text[0] ?? null;
      rec.company = text[1] ?? null;
      rec.title = text[2] ?? null;
    }
    const p = toPerson(rec, n + 1);
    if (p) out.push(p);
  });
  return out;
}

function fromObjects(arr: Record<string, unknown>[]): Person[] {
  return arr
    .map((o, n) => {
      const rec: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(o)) {
        const key = norm(k);
        for (const [field, names] of Object.entries(HEADERS)) {
          if (names.includes(key) || key === field.toLowerCase()) rec[field] = clean(String(v ?? ""));
        }
      }
      return toPerson(rec, n + 1);
    })
    .filter((p): p is Person => !!p);
}

function toPerson(rec: Record<string, string | null>, row: number): Person | null {
  let fullName = rec.fullName ?? [rec.first, rec.last].filter(Boolean).join(" ");
  if (!fullName.trim()) return null;
  fullName = fullName.trim();
  // "Robin O'Gallagher (KinoBody)" → the bracket is the brand.
  const bracket = fullName.match(/\(([^)]+)\)/)?.[1]?.trim() ?? null;
  if (bracket) fullName = fullName.replace(/\s*\([^)]*\)\s*/, " ").trim();
  // "Alessio & Grant" → look up the first-named partner.
  const lookupName = fullName.split(/\s*(?:&| and )\s*/i)[0];
  const split = splitName(lookupName);
  const first = rec.first ?? split.first;
  const last = rec.last ?? split.last;
  const website = rec.website ?? null;
  const domain = domainOf(rec.domain) ?? domainOf(website);
  const linkedin = rec.linkedin
    ? (rec.linkedin.startsWith("http") ? rec.linkedin : `https://${rec.linkedin}`).replace(/\/+$/, "").split("?")[0]
    : null;
  return {
    id: `${row}-${slug(fullName)}`,
    row,
    fullName,
    first,
    last,
    company: rec.company ?? bracket,
    title: rec.title ?? null,
    domain,
    website,
    linkedin,
    instagram: rec.instagram ?? null,
    youtube: rec.youtube ?? null,
    notes: rec.notes ?? null,
  };
}

/** ASCII fold for email local parts: "Tom Rask" → "bjorn astrom". */
export function ascii(s: string): string {
  return s
    .replace(/ß/g, "ss").replace(/[Ææ]/g, "ae").replace(/[Øø]/g, "o").replace(/[Łł]/g, "l")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9 \-']/g, "").replace(/'/g, "");
}

/** German-style transliteration, used as a second variant only when the name has umlauts. */
function umlautVariant(s: string): string | null {
  if (!/[äöüÄÖÜ]/.test(s)) return null;
  return ascii(s.replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/Ä/g, "Ae").replace(/Ö/g, "Oe").replace(/Ü/g, "Ue"));
}

export const slug = (s: string) => ascii(s).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * Candidate local parts, most common corporate patterns first. Capped — every candidate is an
 * RCPT probe against their mail server, and a server that sees a burst of misses starts lying.
 */
export function candidateEmails(first: string, last: string, domain: string, max = 9): string[] {
  const out: string[] = [];
  const firsts = [ascii(first), umlautVariant(first)].filter(Boolean) as string[];
  const lasts = [ascii(last), umlautVariant(last)].filter(Boolean) as string[];
  for (const f0 of firsts) {
    for (const l0 of lasts.length ? lasts : [""]) {
      const f = f0.replace(/[\s\-]/g, "");
      const fFirstPart = f0.split(/[\s\-]/)[0];
      const lParts = l0.split(/\s+/).filter(Boolean);
      const l = lParts.join("").replace(/-/g, "");
      const lLast = (lParts.at(-1) ?? "").replace(/-/g, "");
      if (!f) continue;
      const pats = l
        ? [
            `${fFirstPart}`, `${fFirstPart}.${l}`, `${fFirstPart}${l}`, `${f[0]}${l}`, `${f[0]}.${l}`,
            `${fFirstPart}.${lLast}`, `${fFirstPart}_${l}`, `${fFirstPart}${l[0]}`, `${l}`, `${l}.${fFirstPart}`,
            `${fFirstPart}-${l}`, `${f}.${l}`, `${f[0]}${l[0]}`,
          ]
        : [fFirstPart];
      for (const p of pats) {
        const e = `${p}@${domain}`;
        if (/^[a-z0-9][a-z0-9._\-]*@/.test(e) && !out.includes(e)) out.push(e);
      }
    }
  }
  return out.slice(0, max);
}

const GENERIC = /^(info|hello|hi|hej|contact|kontakt|support|team|office|admin|mail|post|sales|press|media|enquiries|inquiries|booking|bookings|partnerships|collab|hey|business)$/;
export const isGenericLocal = (local: string) => GENERIC.test(local.toLowerCase());

/** Does this address plausibly belong to this person (local part carries their name)? */
export function emailMatchesPerson(email: string, first: string, last: string): boolean {
  const local = email.split("@")[0].toLowerCase().replace(/[^a-z]/g, "");
  const f = ascii(first).replace(/[^a-z]/g, "");
  const l = ascii(last).replace(/[^a-z]/g, "");
  if (f.length >= 3 && local.includes(f)) return true;
  if (l.length >= 3 && local.includes(l)) return true;
  if (f && l && (local === f[0] + l || local === f + l[0])) return true;
  return false;
}
