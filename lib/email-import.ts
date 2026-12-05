// Apollo (and generic) CSV → prospect rows. No CSV dependency — a small RFC-4180-ish parser that
// handles quoted fields, commas, and newlines inside quotes. Header matching is fuzzy so it works
// across Apollo's export variants and hand-made lists.

import type { NewProspect } from "./email-prospects";
import type { EmailLanguage, EmailProspectSource } from "./email-types";

/** Parse CSV text into rows of string cells. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  const src = text.replace(/^﻿/, ""); // strip BOM
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } // escaped quote
        else inQuotes = false;
      } else cell += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell); cell = "";
    } else if (ch === "\n") {
      row.push(cell); cell = ""; rows.push(row); row = [];
    } else if (ch === "\r") {
      // ignore — handled by \n
    } else {
      cell += ch;
    }
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

// Header aliases → canonical field. First matching header (case-insensitive, exact then contains) wins.
const FIELD_ALIASES: Record<string, string[]> = {
  email: ["email", "email address", "work email", "primary email"],
  first_name: ["first name", "firstname", "first"],
  last_name: ["last name", "lastname", "last"],
  full_name: ["name", "full name", "contact name"],
  title: ["title", "job title", "headline", "position"],
  company: ["company", "company name", "organization", "account name", "employer"],
  company_domain: ["company domain", "domain", "primary domain"],
  website: ["website", "company website", "web site", "url", "company url"],
  linkedin_url: ["person linkedin url", "linkedin url", "linkedin", "person linkedin"],
  city: ["city"],
  state: ["state", "region"],
  country: ["country"],
  industry: ["industry", "industries"],
  email_status: ["email status", "email verification", "email confidence"],
};

function buildIndex(headers: string[]): Record<string, number> {
  const norm = headers.map((h) => h.trim().toLowerCase());
  const idx: Record<string, number> = {};
  for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
    let found = -1;
    for (const a of aliases) { const p = norm.indexOf(a); if (p !== -1) { found = p; break; } }
    if (found === -1) for (const a of aliases) { const p = norm.findIndex((h) => h.includes(a)); if (p !== -1) { found = p; break; } }
    if (found !== -1) idx[field] = found;
  }
  return idx;
}

function langFromCountry(country: string): EmailLanguage {
  const c = country.toLowerCase();
  return c === "se" || c.includes("sweden") || c.includes("sverige") ? "sv" : "en";
}

function domainFromWebsite(website: string): string | null {
  const m = website.match(/^(?:https?:\/\/)?(?:www\.)?([^/\s]+)/i);
  return m ? m[1].toLowerCase() : null;
}

export interface ImportParseResult {
  prospects: NewProspect[];
  totalRows: number;
  withEmail: number;
  unverified: number;   // rows whose email_status wasn't verified (kept, but counted)
}

/**
 * Turn CSV text into prospect rows. `onlyVerified` drops rows Apollo didn't mark verified
 * (Apollo's "Email Status" = Verified / Guessed / Unavailable) — recommended for deliverability.
 */
export function csvToProspects(
  text: string,
  opts: { source?: EmailProspectSource; onlyVerified?: boolean } = {},
): ImportParseResult {
  const rows = parseCsv(text);
  if (rows.length < 2) return { prospects: [], totalRows: 0, withEmail: 0, unverified: 0 };
  const headers = rows[0];
  const idx = buildIndex(headers);
  const source = opts.source ?? "apollo_import";

  const at = (row: string[], field: string): string => {
    const i = idx[field];
    return i === undefined ? "" : (row[i] ?? "").trim();
  };

  const prospects: NewProspect[] = [];
  let withEmail = 0, unverified = 0;
  for (const row of rows.slice(1)) {
    const email = at(row, "email").toLowerCase();
    if (!email || !email.includes("@")) continue;
    withEmail++;
    const status = at(row, "email_status").toLowerCase();
    const verified = !status || status.includes("verif") || status.includes("valid");
    if (!verified) { unverified++; if (opts.onlyVerified) continue; }

    const country = at(row, "country");
    const website = at(row, "website");
    const location = [at(row, "city"), at(row, "state"), country].filter(Boolean).join(", ");
    prospects.push({
      email,
      first_name: at(row, "first_name") || null,
      last_name: at(row, "last_name") || null,
      full_name: at(row, "full_name") || [at(row, "first_name"), at(row, "last_name")].filter(Boolean).join(" ") || null,
      title: at(row, "title") || null,
      company: at(row, "company") || null,
      company_domain: at(row, "company_domain") || (website ? domainFromWebsite(website) : null),
      website: website || null,
      linkedin_url: at(row, "linkedin_url") || null,
      location: location || null,
      country: country || null,
      language: country ? langFromCountry(country) : null,
      industry: at(row, "industry") || null,
      source,
      raw: null,
    });
  }
  return { prospects, totalRows: rows.length - 1, withEmail, unverified };
}
