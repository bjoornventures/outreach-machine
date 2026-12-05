// Per-contact generation, on `contacts`. Produces ONE thing: the value_snippet.
//
// WHY THIS MODULE EXISTS, AND WHY IT IS SO SMALL
//
// Under the unified model a touch stores a `template_key`, never a message. lib/copy/index.ts
// renders the body deterministically at send time, in git, where it can be diffed and blamed —
// which fixed the old shape where message text was written at queue time and frozen onto the row,
// so a copy fix reached only prospects added AFTER it. The consequence for generation is exact:
// the model's job is no longer to write emails. It is to write the ONE specific, grounded
// observation about this business that lib/copy interpolates into whichever touch is due.
//
// So this module returns a snippet, and stores a snippet.
//
// WHY IT CALLS THE FULL SEQUENCE GENERATOR AND THROWS THE EMAILS AWAY
//
// The snippet is only as good as the rules that shaped it, and those rules — the HARD RULES block
// in lib/email-copy.ts and lib/brand-copy.ts — are ~60 lines of prompt that took months of live
// sends to tune: NEVER INVENT FACTS, you cannot see their social media, no credibility claims, no
// spam-trigger words, no quotes from famous people, never criticise their existing work, never
// announce that you read their website. Re-typing them here would create a second copy that drifts
// within a week. That is not hypothetical: it is why five cadence engines, five copies of the email
// templates and three scoring rubrics all had to be merged back together this month.
//
// So generateForContact() calls generateEmailCopy() — the real generator, with the real prompt, the
// real angle table, the real site grounding and the real validate-and-retry loop — and keeps
// `value_snippet` and `language` from what comes back. The three rendered emails are DISCARDED on
// purpose. They are not written to contacts.generated, because a body sitting on the row is a body
// something will eventually send, and that would quietly reinstate the frozen-copy bug lib/copy
// exists to kill.
//
// LOCKED RULES THAT SURVIVE THIS PATH (all enforced inside the delegated prompts, re-checked on the
// snippet by SNIPPET_BANS below):
//   · Lead on VOLUME, never cost saving — cost may be why it is affordable, never the headline,
//     and email 1 must not mention money at all.
//   · Proof lands on touch 2, never touch 1 — enforced structurally in lib/copy/email.ts, which is
//     the only thing that renders a link.
//   · Never "inget sälj" / "not a pitch" / "no strings" / "no pressure". Never announce what it
//     isn't.
//   · Never manufacture urgency — no invented deadline, no scarcity, no competitor line.
//
// LANGUAGE
//
// `language_locked` means Adam set the language by hand, and re-enrichment overwriting it was a real
// bug that migration 0013 added the column to fix. The guarantee here is about the WRITE: when
// language_locked is true this module never writes `contacts.language`, full stop. It also steers
// the generator toward the locked language so the snippet is actually written in it — see
// steerLanguage() for the one case it cannot, which is reported as a warning rather than papered
// over with a mislabelled snippet.

import { generateEmailCopy } from "@/lib/email-copy";
import { brandLanguage } from "@/lib/brand-copy";
import { updateContact } from "@/lib/contacts";
import type { Contact } from "@/lib/types";
import type { EmailProspect, EmailLanguage } from "@/lib/email-types";

export interface GeneratedSnippet {
  /** The specific observation. This is what lib/copy interpolates; it is NOT a message body. */
  value_snippet: string;
  language: EmailLanguage;
  /** Advisory. A send with warnings is a decision for the human, never a silent failure. */
  warnings: string[];
}

// ─────────────────────────────────────────────────────────────────────────────
// The adapter
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A contact seen as an EmailProspect, for the generator.
 *
 * `segment` maps person → service: the person funnel and the service funnel share a reader (an
 * owner who is not already sold on any of this) and therefore share the prompt. Only `brand` has a
 * different reader — a marketing lead who already believes in marketing and is short of material,
 * not of belief — and generateEmailCopy() dispatches on exactly this field to reach it.
 */
function asProspect(c: Contact, overrides: Partial<EmailProspect> = {}): EmailProspect {
  return {
    id: c.id,
    email: c.email ?? "",
    full_name: c.full_name,
    first_name: c.first_name,
    last_name: c.last_name,
    title: c.title,
    company: c.company,
    company_domain: c.company_domain,
    website: c.website,
    linkedin_url: c.linkedin_url,
    location: c.location,
    country: c.country,
    language: c.language,
    industry: c.industry,
    source: c.source,
    raw: c.raw,
    segment: c.segment === "brand" ? "brand" : "service",
    instagram_handle: c.instagram_handle,
    phone: c.phone,
    signals: c.signals,
    registry: c.registry,
    org_number: c.org_number,
    ...overrides,
  } as unknown as EmailProspect;
}

// ─────────────────────────────────────────────────────────────────────────────
// Language
// ─────────────────────────────────────────────────────────────────────────────

/** The service/person guess: an explicit language wins, otherwise Sweden → sv. Mirrors email-copy. */
function serviceLanguage(c: Contact): EmailLanguage {
  if (c.language === "sv" || c.language === "en") return c.language;
  const country = (c.country ?? "").toLowerCase();
  return country === "se" || country.includes("sweden") || country.includes("sverige") ? "sv" : "en";
}

/**
 * What language this contact's copy will be written in, and the adapter fields needed to make the
 * generator agree.
 *
 * The service path is easy: guessLanguage() in lib/email-copy.ts reads `p.language` first, so
 * setting it on the adapter is the whole steer.
 *
 * The brand path is not, and deliberately so. brandLanguage() IGNORES `country` because the Meta Ad
 * Library seeds it from the country the ADS RAN IN, not where the company is — on 2026-08-18 that
 * stamped "SE" on five UK/US/DK/FR brands and all 26 brand sequences went out in Swedish. So it
 * derives the language from evidence instead, hardest-to-fake first. Steering it means adjusting
 * that evidence, and only fields the copy prompt does not print are touched:
 *   · sv lock  → a registry record is proof of a Swedish-registered company (rule 1). A sentinel is
 *                supplied when the contact has none. It lives on the adapter and never reaches the
 *                database.
 *   · en lock  → clear the registry and the gmaps source, killing rules 1 and 4. Rule 2 (a .se
 *                site or email domain) cannot be steered without lying to the prompt about the
 *                website it is supposed to ground the observation in, so a .se brand with an
 *                English lock is reported as a conflict instead.
 */
function steerLanguage(c: Contact): {
  language: EmailLanguage;
  overrides: Partial<EmailProspect>;
  warnings: string[];
} {
  const warnings: string[] = [];
  const locked = c.language_locked && (c.language === "sv" || c.language === "en") ? c.language : null;

  if (c.segment !== "brand") {
    const language = locked ?? serviceLanguage(c);
    return { language, overrides: { language }, warnings };
  }

  const natural = brandLanguage(asProspect(c) as Parameters<typeof brandLanguage>[0]);
  if (!locked) return { language: natural, overrides: { language: natural }, warnings };

  const overrides: Partial<EmailProspect> = { language: locked };
  if (locked === "sv") {
    overrides.registry = c.registry ?? ({ language_lock: "sv" } as Record<string, unknown>);
  } else {
    overrides.registry = null;
    overrides.source = "apify_email" as EmailProspect["source"];
  }

  // Re-derive with the steer applied. If it still disagrees, the evidence is a .se domain, which is
  // registrant-verified and effectively unfakeable — say so rather than mislabel the snippet.
  const steered = brandLanguage(asProspect(c, overrides) as Parameters<typeof brandLanguage>[0]);
  if (steered !== locked) {
    warnings.push(
      `language_locked=${locked} but the brand's own domain reads as ${steered} — the snippet was ` +
      `written in ${steered}; rewrite it by hand or clear the lock`
    );
  }
  return { language: locked, overrides, warnings };
}

// ─────────────────────────────────────────────────────────────────────────────
// Snippet-level checks
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The locked rules, re-checked on the snippet itself.
 *
 * lib/email-validate.ts already runs the full rule set against the generated EMAILS, and its retry
 * loop gives the model one chance to fix its own violations — but it keeps its banned-phrase tables
 * private and its word-count limits are per-email, so it cannot be pointed at a bare snippet. These
 * are the four rules whose violation would survive into every touch lib/copy renders, because the
 * snippet is interpolated into all of them. Advisory, never fatal: a warned snippet is still better
 * than the generic fallback hook, and the human decides.
 */
const SNIPPET_BANS: { pattern: RegExp; why: string }[] = [
  {
    pattern: /inget sälj|inte vara påträngande|förutsättningslös|inga krav|gratis såklart|utan risk|riskfritt|not a pitch|no strings|no pressure|no obligation|no commitment/i,
    why: "defensive disclaimer — never announce what it isn't",
  },
  {
    pattern: /billigare än|utan att betala|spara pengar|sparar (ni|du) pengar|halva priset|cheaper than|save money|without paying for|fraction of the cost|kostar mindre än/i,
    why: "leads on cost saving — the offer leads on VOLUME; cost is why it's affordable, never the headline",
  },
  {
    pattern: /bara \d+ (platser|spots)|sista chansen|erbjudandet (går ut|gäller till)|only \d+ (spots|places)|offer expires|limited time|innan det är för sent/i,
    why: "manufactured urgency — no invented deadline, no scarcity",
  },
  {
    pattern: /garanterat|garanterar|exklusiv|revolutioner|bäst i sverige|guaranteed|\bexclusive\b|\bsecret\b|#1/i,
    why: "spam-trigger word — this is a young cold domain and these cost inbox placement",
  },
  {
    pattern: /ni skriver|det står på er (sajt|hemsida)|enligt er (sajt|hemsida|webbplats)|sajten säger|your site says|it says on your website/i,
    why: "announces that you read their website — proves the research instead of staying about them",
  },
];

function checkSnippet(snippet: string): string[] {
  const out: string[] = [];
  for (const b of SNIPPET_BANS) if (b.pattern.test(snippet)) out.push(b.why);
  // Short enough to be worthless as an opener. The generic fallback in lib/copy/email.ts is a
  // better send than half a sentence, and it already warns about being unpersonalised.
  if (snippet.trim().length < 20) out.push("snippet is too short to open an email on");
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Generation
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Generate this contact's value_snippet and store it on `contacts.generated`.
 *
 * The stored shape is deliberately just the snippet, its language, its warnings and provenance —
 * NOT message bodies. lib/copy/index.ts renders those from `template_key` at send time, so the
 * preview pane, a test and the send loop all produce the byte-identical string.
 */
export async function generateForContact(contact: Contact): Promise<GeneratedSnippet> {
  const steer = steerLanguage(contact);

  // The real generator: real prompt, real HARD RULES, real angle table (lib/email-angles.ts for the
  // service/person reader, lib/brand-angles.ts for brands), real site grounding, real retry loop.
  // Its three emails are discarded — see the header.
  const gen = await generateEmailCopy(asProspect(contact, steer.overrides));

  const snippet = (gen.value_snippet ?? "").trim();
  const language: EmailLanguage = gen.language === "sv" || gen.language === "en" ? gen.language : steer.language;

  const warnings = [
    ...steer.warnings,
    ...(gen.warnings ?? []),
    ...checkSnippet(snippet),
  ];

  // ⚠ THE WRITTEN EMAILS ARE KEPT.
  //
  // This module originally discarded them, reasoning that a body stored on the row is a body
  // that eventually sends stale, and that lib/copy could re-render deterministically from the
  // snippet instead. The first argument is sound. The second turned out to be false, and a
  // scheduled run proved it twice over:
  //
  //   - Rendering from the snippet produces a FRAGMENT. `value_snippet` is the second paragraph
  //     of the written email, not its opener, so the template paired a generic subject with a
  //     body that began "Och ni fick aldrig veta varför" — "And you never found out why" — with
  //     nothing before it. The real email was subject "de valde någon sämre" answered by exactly
  //     that line. The continuation is the craft, and the snippet alone cannot carry it.
  //   - The send lane now refuses to mail a first cold email from a generic template. With no
  //     stored steps, every send deferred: a tick scored 30 and wrote 10, then skipped all 8 due
  //     sends. The lane was correct; the missing piece was here.
  //
  // Staleness is handled by regenerating, not by throwing the work away.
  const steps = Array.isArray(gen.steps)
    ? gen.steps
        .map((s) => ({ subject: (s?.subject ?? "").trim() || null, body: (s?.body ?? "").trim() }))
        .filter((s) => s.body)
    : [];

  const patch: Partial<Contact> = {
    generated: {
      value_snippet: snippet,
      language,
      angle: gen.angle ?? null,
      steps,
      warnings: steps.length ? warnings : [...warnings, "generation returned no usable email bodies"],
      model: gen.model ?? null,
      generated_at: gen.generated_at ?? new Date().toISOString(),
    },
  };
  // NEVER overwrite a hand-set language. The column is only filled when Adam has not claimed it.
  if (!contact.language_locked) patch.language = language;

  await updateContact(contact.id, patch);
  return { value_snippet: snippet, language, warnings };
}

export interface GenerateBatchResult {
  contact_id: string;
  generated?: GeneratedSnippet;
  error?: string;
}

/**
 * Generate for a list of contacts.
 *
 * Sequential, for the same reason scoreContactBatch() is: every call is a `claude -p` spawn behind
 * lib/claude.ts's two-slot concurrency gate, plus a site fetch. Per-contact failures are captured
 * rather than thrown — one unreachable website must not cost a batch its other twenty-nine snippets.
 */
export async function generateBatch(
  contacts: Contact[],
  onProgress?: (done: number, total: number, current: Contact) => void
): Promise<GenerateBatchResult[]> {
  const out: GenerateBatchResult[] = [];
  for (let i = 0; i < contacts.length; i++) {
    const c = contacts[i];
    try {
      out.push({ contact_id: c.id, generated: await generateForContact(c) });
    } catch (e) {
      out.push({ contact_id: c.id, error: e instanceof Error ? e.message : String(e) });
    }
    onProgress?.(i + 1, contacts.length, c);
  }
  return out;
}
