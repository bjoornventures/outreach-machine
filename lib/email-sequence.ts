// Email cadence + fallback copy — VALUE-IN-THE-MESSAGE (locked 2026-08-04).
//
// The old version sold a call ("jump on a 20-min call and I'll clip it"). That forced a 3-call
// funnel: if the email promises an interview, call 1 owes them an interview, so discovery slides
// to call 2 and the close to call 3. Worse, it delivered nothing until they replied.
//
// Now email 1 CONTAINS the value: one specific, checkable observation about their own presence,
// plus one hook written for their business. The CTA asks if they want more hooks — not a meeting.
// A reply earns the Loom (the real teardown), and the Loom books ONE call: a recorded discovery
// with 2-3 interview questions at the top, unannounced. Two calls total, same as LinkedIn.
//
// Cadence math reuses the pure follow-up engine (lib/followup.ts); this module owns the gaps and
// the deterministic template backbone. lib/email-copy.ts personalizes on top.

import { computeFollowup, addDays } from "./followup";
import type { EmailLanguage } from "./email-types";

// 3 touches on day 0, day 3, day 7 — then STOP. NOTE: these are CUMULATIVE offsets from day 0,
// not increments (computeFollowup subtracts the previous offset). D+3/D+7 beats every-other-day,
// same throughput (throughput = touches x new prospects/day, spacing only changes ramp length).
// Cumulative offsets from day 0. A reply or bounce ends the sequence immediately.
export const EMAIL_GAPS = [3, 7];

/**
 * Brand segment (pivot 2026-08-17): the same three emails, spread wider, because email is only the
 * spine of a multi-channel sequence. Between email 2 and email 3 the brand gets a phone call
 * (day 5 — Alessandro's #1 channel and the one Adam has never used) and a LinkedIn connect + voice
 * DM (day 7/9). Closing the email thread on day 7 would land the "last email from me" line in the
 * middle of that, so email 3 moves to day 12 and closes the whole sequence, not just the inbox.
 */
export const BRAND_EMAIL_GAPS = [3, 12];

/** Cadence for a segment. Unknown/absent segment falls back to the original service cadence. */
export function gapsFor(segment: string | null | undefined): number[] {
  return segment === "brand" ? BRAND_EMAIL_GAPS : EMAIL_GAPS;
}

/** Given the last send time + how many emails have gone out, the next due date + sequence status. */
export function nextEmailStep(lastSentAt: string | null, step: number, gaps: number[] = EMAIL_GAPS) {
  return computeFollowup(lastSentAt, step, gaps);
}

/** Total emails the sequence will send (initial + one per gap). */
export function emailTotalSteps(gaps: number[] = EMAIL_GAPS): number {
  return gaps.length + 1;
}

export { addDays };

// ── The ask ──────────────────────────────────────────────────────────────────
// NOT a meeting — a concrete deliverable. These prospects do NOT already believe social media
// matters, so "want three more ideas?" reads as noise to them. The reply has to buy something they
// can picture: a short video, made for their company, that explains it properly. That's the Loom,
// and it's where the education actually happens. (Kept from the old sequence, which was right
// about naming a deliverable and wrong about giving nothing away first.)
// Promise the WORK, never the FINDINGS. "Three things no competitor says" would be a claim about
// what he'll discover before he has looked — undeliverable at 20/day. Scope + effort is always true.
//
// LOOKED vs RECORDED: Adam has already looked (the generator reads their site; he glances at their
// socials before sending) but has NOT recorded. Claim the looking — it is true and it carries the
// upfront-value feeling — and offer the recording. Never claim the video already exists.
export const LOOKED: Record<EmailLanguage, string> = {
  en: "I've been through your digital presence",
  sv: "Jag har gått igenom er digitala närvaro",
};

// Matches what Adam actually does on the Loom: screen-share through their whole presence, showing
// what THEY can do. The purpose clause ("för att sticka ut") is written by the model to match the
// prospect's FEAR — standing out fits price/sameness, but pipeline needs "för att fler hör av sig".
export const DELIVERABLE: Record<EmailLanguage, string> = {
  en: "and I'd happily record a walkthrough of what you can do",
  sv: "och spelar gärna in en genomgång på vad ni kan göra",
};

export const ASK: Record<EmailLanguage, string> = {
  en: "Want it?",
  sv: "Vill du ha den?",
};

// Light, neutral opt-out (compliance). NOT a "this isn't a pitch / no strings" disclaimer — that
// kind of defensive line undermines the offer (Adam's rule: confident, not defensive).
export const OPTOUT: Record<EmailLanguage, string> = {
  en: "If now's not the moment, just say so.",
  sv: "Passar det inte nu, säg bara till.",
};

/**
 * Adam's standard sign-off, matching the one on person-c463b@example.com Appended at SEND time by
 * composeStep(), not written by the model — so it is identical on every email and the generator
 * can't drift it. The "--" is the conventional signature delimiter; most clients collapse below it.
 *
 * The address is deliberately the MAIN brand domain, not the sending mailbox: Adam keeps every real
 * conversation in that inbox, so if a prospect starts a NEW thread about something else he wants it
 * there. Hitting reply still goes to the burner mailbox (From:), so replies land in the dashboard.
 * Do NOT set Reply-To to the main address — that would take replies out of the pipeline entirely.
 *
 * The LinkedIn line is a BARE URL, not anchor text. These are plain-text emails, where "Adam Bjöörn"
 * as clickable text is impossible — that needs HTML, and HTML measurably hurts cold inbox placement.
 * If Adam sets a custom LinkedIn vanity URL the percent-encoding disappears and this reads cleanly.
 */
export const SIGNATURE = `--
Adam Bjöörn founder | Bjoorn Ventures

Email: you@yourbrand.example
LinkedIn: linkedin.com/in/handle-76d16`;

export interface EmailStepCopy { subject: string; body: string }

/**
 * Deterministic fallback copy for all 3 steps (value → second observation → offer the Loom).
 * `hook` is the personalized block the AI writes: the observation about them + the idea written
 * for their business. This template is the safety net when the model is unavailable.
 *
 * Playbook rules baked in: under 80 words, plain text, NO link, ONE CTA, zero disclaimers.
 */
export function fallbackSteps(
  firstName: string,
  company: string | null,
  hook: string,
  lang: EmailLanguage,
): EmailStepCopy[] {
  const name = firstName || (lang === "sv" ? "hej" : "there");
  const co = company || (lang === "sv" ? "ert bolag" : "your company");
  const line = hook.trim();

  // NOTE: no "Hej <name>," greeting. In a plain-text email the client shows the FIRST LINE of the
  // body as preview text next to the subject — a greeting there burns the highest-value line in the
  // whole email. Line 1 is the hook and the preview at once. The name goes in the sign-off era, not
  // the opener. (Gmail desktop shows ~100 chars, Outlook only 35-55 → front-load the first 40.)
  if (lang === "sv") {
    return [
      {
        subject: `vad skiljer er från de andra?`,
        body:
`${line}

${LOOKED.sv} ${DELIVERABLE.sv} för att sticka ut.

${ASK.sv}

/Adam

${OPTOUT.sv}`,
      },
      {
        subject: `Re: vad skiljer er från de andra?`,
        body: `Ni vet vad som skiljer er. Frågan är om kunden någonsin får veta det.

Den som jämför er mot andra gör det innan ni ens är med i samtalet.

Säg till om du vill ha genomgången.

/Adam`,
      },
      {
        subject: `Re: vad skiljer er från de andra?`,
        body: `Sista mejlet från mig.

Jag vill visa vad ni kan göra för att sticka ut, istället för att jämföras på pris.

Allt jag behöver är ett ja eller nej.

/Adam`,
      },
    ];
  }

  return [
    {
      subject: `what makes you different?`,
      body:
`${line}

${LOOKED.en} ${DELIVERABLE.en} to stand out.

${ASK.en}

— Adam

${OPTOUT.en}`,
    },
    {
      subject: `Re: what makes you different?`,
      body: `You know what sets you apart. The question is whether the customer ever finds out.

Whoever compares you to the others does it before you're even in the conversation.

Say the word if you want the walkthrough.

— Adam`,
    },
    {
      subject: `Re: what makes you different?`,
      body: `Last email from me.

I want to show you what you can do to stand out instead of being compared on price.

All I need is a yes or no.

— Adam`,
    },
  ];
}
