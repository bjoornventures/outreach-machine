// Shared types + the small helpers every template file uses.
//
// Split out of index.ts so the three template files (email / social / loom) can import the types
// without importing the registry that imports them. One cycle here would be invisible in dev and
// fatal in a production build.

import type { EmailLanguage } from "../email-types";

export type CopyLanguage = EmailLanguage; // "sv" | "en"

/**
 * Everything a template is allowed to know about a contact.
 *
 * This is deliberately SMALL. Two things shaped it:
 *
 *   1. Nothing in here requires re-reading a LinkedIn profile. The account was restricted five
 *      times and four of those were profile loads, not send volume — so the copy layer can never
 *      be the reason a profile gets opened. Name, company and language are all already on the row.
 *
 *   2. `value_snippet` is passed IN, never fetched. It is the LLM-generated observation that lives
 *      on contacts.generated. If this module could call the model it would stop being renderable
 *      offline, in a test, or in a preview pane — and "what will actually be sent" would become
 *      unknowable until send time.
 */
export interface CopyContext {
  full_name: string | null;
  first_name?: string | null;
  company: string | null;
  language: CopyLanguage;
  website?: string | null;
  loom_url?: string | null;
  /** The LLM-generated observation / angle, from contacts.generated. */
  value_snippet?: string | null;
  /** high_value only: the audit / concept page built for this specific contact. */
  asset_url?: string | null;
  signals?: unknown;
  registry?: unknown;
}

export interface RenderedCopy {
  /** Non-null ONLY for the emails that START a thread. Follow-ups thread via inReplyTo. */
  subject: string | null;
  body: string;
  /** Anything the caller should see before sending. Never fatal — see renderTemplate(). */
  warnings: string[];
}

export type Renderer = (ctx: CopyContext, warn: (w: string) => void) => {
  subject?: string | null;
  body: string;
};

/** Normalise whatever the caller passed into "sv" | "en". Anything unknown is English. */
export function lang(ctx: CopyContext): CopyLanguage {
  return ctx.language === "sv" ? "sv" : "en";
}

/**
 * First name for the greeting slot. Prefers an explicit first_name column when the row has one,
 * otherwise takes the first token of the full name. Falls back to "there" / "hej" rather than an
 * empty string: an email that opens "Hey ," is worse than a slightly generic one.
 */
export function contactFirstName(ctx: CopyContext): string {
  const explicit = (ctx.first_name ?? "").trim();
  if (explicit) return explicit.split(/\s+/)[0];
  const full = (ctx.full_name ?? "").trim();
  if (full) return full.split(/\s+/)[0];
  return lang(ctx) === "sv" ? "hej" : "there";
}

/** Company name for the copy slot, with a neutral placeholder when the row has none. */
export function contactCompany(ctx: CopyContext): string {
  const co = (ctx.company ?? "").trim();
  if (co) return co;
  return lang(ctx) === "sv" ? "ert bolag" : "your company";
}

/** Simple {token} substitution. Unknown tokens are LEFT IN so the scan below can flag them. */
export function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? vars[k] : m));
}

/**
 * Catch any {placeholder} that survived rendering.
 *
 * This is the one class of bug that is invisible in code review and obvious in the prospect's
 * inbox — a literal "Hey {name}," going out is unrecoverable for that contact. Cheaper to scan the
 * finished string once than to trust every template to have covered every branch.
 */
export function unresolvedPlaceholders(body: string): string[] {
  const found = body.match(/\{[a-zA-Z_]\w*\}/g);
  return found ? Array.from(new Set(found)) : [];
}
