// The four email templates.
//
// Three of them (`email_observation`, `email_proof`, `email_close`) are NOT new copy: they are the
// three steps of fallbackSteps() in lib/email-sequence.ts, which is the deterministic backbone the
// value-in-the-message rewrite locked on 2026-08-04. That function stays the single source. If the
// prose needs to change it changes there, once, and both the legacy email pipeline and the unified
// touches runner pick it up — the alternative is two copies of the same three emails drifting apart
// inside a week, which is exactly what happened to the LinkedIn follow-ups before they were merged.
//
// `email_high_value_first` is the one email with no prior home. There has never been a template for
// "the personalised first touch that leads with an asset we built for them", because the high-value
// tier did not exist until the contacts/touches model. It is written here in the same register and
// reuses the shared sentences (ASK / OPTOUT / SIGNATURE) rather than inventing its own.
//
// Rules that are enforced structurally in this file, not just remembered:
//
//   * PROOF LANDS ON TOUCH 2, NEVER TOUCH 1. `email_observation` ignores ctx.asset_url and warns if
//     one was passed; `email_proof` is the slot that renders it. (Locked in lib/brand-copy.ts. The
//     high-value tier is the deliberate exception — see its comment below.)
//   * NO DEFENSIVE DISCLAIMERS. Never "inget sälj" / "not a pitch" / "no strings". The opt-out line
//     from email-sequence.ts is a compliance line, not a disclaimer, and it is the only thing of
//     that shape allowed anywhere near this copy.
//   * NO MANUFACTURED URGENCY. The close asks for an explicit no; it never invents a deadline.
//   * Subjects lowercase, thread-safe: only the two thread-STARTERS return one at all.

import {
  fallbackSteps,
  OPTOUT,
  ASK,
  SIGNATURE,
} from "../email-sequence";
import { ANGLES } from "../email-angles";
import {
  type CopyContext,
  type Renderer,
  lang,
  contactCompany,
  contactFirstName,
} from "./types";

/**
 * The hook line when contacts.generated has no value_snippet yet.
 *
 * It has to be safe rather than good: the generator is the thing that makes email 1 specific, and
 * a missing snippet means we are sending unpersonalised. The `sameness` angle is the right default
 * because it is the one fear that is true in every industry without knowing anything about the
 * prospect, and because fallbackSteps() already carries its subject line — hook and subject stay a
 * matched pair. The Swedish line is ANGLES.sameness.preview verbatim; English has no angle table of
 * its own (lib/email-angles.ts is Swedish-only), so it is the same sentence in English.
 *
 * Rendering this always emits a warning. It is a degraded send, not a normal one.
 */
const FALLBACK_HOOK: Record<"sv" | "en", string> = {
  sv: ANGLES.sameness.preview,
  en: "The customer can't tell you apart.",
};

/** The three service-segment steps, resolved for this contact. Index 0/1/2 = observation/proof/close. */
function steps(ctx: CopyContext, warn: (w: string) => void) {
  const l = lang(ctx);
  const snippet = (ctx.value_snippet ?? "").trim();
  if (!snippet) {
    warn("no value_snippet — falling back to the generic sameness hook, this send is unpersonalised");
  }
  return fallbackSteps(
    contactFirstName(ctx),
    ctx.company,
    snippet || FALLBACK_HOOK[l],
    l,
  );
}

/**
 * Adam's sign-off, appended here rather than at send time.
 *
 * composeStep() in lib/email-copy.ts does the same append and guards on the string "Bjoorn
 * Ventures", so a caller that still routes through it will not double it up. Doing it here means
 * the string this module returns is the string that lands in the inbox — a preview pane showing
 * anything less than the real email is a preview pane nobody trusts.
 */
function signed(body: string): string {
  return body.includes("Bjoorn Ventures") ? body : `${body.trimEnd()}\n\n${SIGNATURE}`;
}

// ── email_observation — touch 1 ───────────────────────────────────────────────
// Opens on the observation and nothing else. No greeting: in a plain-text email the client shows
// the first line of the body as the preview next to the subject, so a "Hej <name>," there burns the
// most valuable line in the whole message.
export const email_observation: Renderer = (ctx, warn) => {
  if (ctx.asset_url) {
    // Not a hard failure — we just refuse to use it. Touch 1 makes the offer; proof is touch 2.
    warn("asset_url was supplied for touch 1 and was ignored — proof lands on touch 2, never touch 1");
  }
  const s = steps(ctx, warn)[0];
  return { subject: s.subject, body: signed(s.body) };
};

// ── email_proof — touch 2 ─────────────────────────────────────────────────────
// The second observation, twisted once from a different side, and the ONLY place a link is allowed
// to appear in the standard sequence. Threads under touch 1 via inReplyTo, so no subject.
export const email_proof: Renderer = (ctx, warn) => {
  const l = lang(ctx);
  const s = steps(ctx, warn)[1];
  let body = s.body;

  // A per-contact asset is proof, and this is its slot. Phrased as work that exists, never as a
  // claim about clients or results — the "NO CREDIBILITY CLAIMS" rule from lib/brand-copy.ts.
  if (ctx.asset_url) {
    const line = l === "sv"
      ? `Så här ser det ut: ${ctx.asset_url}`
      : `Here's what it looks like: ${ctx.asset_url}`;
    const parts = body.split("\n\n");
    // Slot it in above the CTA and the sign-off, never after either. The link is what the CTA is
    // asking about, so it has to be read first; and lib/email-validate.ts reads an email whose
    // sign-off is not the last thing in the message as an unsigned cold email, which is exactly
    // what a bare URL dangling under "/Adam" would look like.
    parts.splice(Math.max(parts.length - 2, 1), 0, line);
    body = parts.join("\n\n");
  }
  return { subject: null, body: signed(body) };
};

// ── email_close — the last email ──────────────────────────────────────────────
// Asks for the explicit no. A no closes the loop and frees the slot; silence does neither. No
// deadline, no "the offer expires", no competitor line — "last email from me" carries whatever
// urgency this is allowed to have.
export const email_close: Renderer = (ctx, warn) => {
  const s = steps(ctx, warn)[2];
  return { subject: null, body: signed(s.body) };
};

// ── email_high_value_first — the high-value tier's whole point ────────────────
// The one email that leads WITH the asset, and the deliberate exception to "proof lands on touch
// 2": on this tier the asset is not proof of Adam, it is work done on THEM, and it is the reason
// the email is worth opening. HIGH_VALUE_PLAN makes that structural — seq 4 cannot fire until the
// three prep tasks (research → build the asset → find every channel) are ticked off.
//
// Everything specific in it comes from value_snippet (the one concrete finding from the research
// task) and asset_url. Nothing here is inferred, so nothing here can be confidently wrong.
export const email_high_value_first: Renderer = (ctx, warn) => {
  const l = lang(ctx);
  const co = contactCompany(ctx);
  const snippet = (ctx.value_snippet ?? "").trim();
  if (!snippet) {
    warn("no value_snippet — the high-value first touch has nothing specific to open on");
  }
  const url = (ctx.asset_url ?? "").trim();
  if (!url) {
    warn("no asset_url — email_high_value_first is supposed to LEAD with the asset; build it first");
  }

  const hook = snippet || FALLBACK_HOOK[l];

  // The asset block degrades to a plain offer rather than shipping a dangling "here it is:" with no
  // link. An email that promises something it does not attach is worse than one that never did.
  const assetBlock = url
    ? (l === "sv"
        ? `Jag gjorde en genomgång av det åt er, den ligger här:\n${url}`
        : `I put together a walkthrough of it for you, it's here:\n${url}`)
    : (l === "sv"
        ? "Jag har gått igenom det och kan visa vad ni kan göra åt det."
        : "I've been through it and can show you what you can do about it.");

  // The ask has to match what was just handed over. With a link in the message "Vill du ha den?"
  // asks for something they already have; without one it is exactly right, and it is the same ask
  // fallbackSteps() uses on the standard first touch.
  const ask = url
    ? (l === "sv"
        ? "Säg till om du vill att jag går igenom den med dig."
        : "Say the word if you want me to take you through it.")
    : ASK[l];

  const sign = l === "sv" ? "/Adam" : "— Adam";
  const subject = l === "sv" ? `en snabb genomgång av ${co}` : `a quick walkthrough of ${co}`;

  const body = [hook, assetBlock, ask, sign, OPTOUT[l]].join("\n\n");
  return { subject: subject.toLowerCase().slice(0, 45), body: signed(body) };
};
