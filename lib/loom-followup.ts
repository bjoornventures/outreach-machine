// The post-Loom sequence — pure, testable. No DB or network imports.
//
// The Loom is the biggest thing Adam gives away: they thumbs-upped, he recorded a personal 5-minute
// breakdown of their profile and sent it. Before this file existed the funnel simply STOPPED there —
// `/track` had a loomSent column and nothing after it, so the most invested leads in the pipeline
// went quiet by default.
//
// Eight follow-ups, two days apart, until a call is booked or they say no. The goal is explicitly
// one of those two — an unanswered lead is the only failure state. Each message does a DIFFERENT
// job; sending the same nudge eight times is what makes follow-up read as automated. The arc is
// Alessandro's: never explain, never apologise, never sit below them. He is selective, they are
// being qualified, and the call is what they get if it fits.
//
//   1  did it land — one line       5  the call is the filter, not the favour
//   2  what the Loom actually is     6  invite the objection / permission to say no
//   3  the direct ask + booking link 7  what another six months of the same looks like
//   4  one real question about them  8  breakup — ask for the explicit no
//
// House rules, same as the DM templates: never "this isn't a pitch" (confident, not defensive),
// never manufactured urgency, and nothing that requires re-reading their profile — the scraping
// detector counts profile loads, and that is what restricted the account five times.

import { BOOKING_URL } from "./booking";

export type LoomStatus = "active" | "replied" | "complete" | "stopped";
export type LoomLanguage = "sv" | "en";

/** Days between every post-Loom message. Overridable via settings.loom_followup_gap_days. */
export const LOOM_GAP_DAYS = 2;
/** How many follow-ups follow the Loom. Overridable via settings.loom_followup_steps. */
export const LOOM_STEPS = 9;

const DAY_MS = 24 * 60 * 60 * 1000;

export function addDays(iso: string, days: number): string {
  return new Date(new Date(iso).getTime() + days * DAY_MS).toISOString();
}

/** Whole days from `iso` to now (negative = in the future). */
export function daysSince(iso: string, now: Date = new Date()): number {
  return Math.floor((now.getTime() - new Date(iso).getTime()) / DAY_MS);
}

/**
 * Where the sequence goes next.
 *
 * `lastMessageAt` is when the last thing was sent — the Loom itself at step 0, or the previous
 * follow-up after that. `step` is how many FOLLOW-UPS have gone out (0 = only the Loom).
 */
export function computeLoomFollowup(
  lastMessageAt: string | null,
  step: number,
  gapDays: number = LOOM_GAP_DAYS,
  steps: number = LOOM_STEPS
): { loom_next_at: string | null; loom_status: LoomStatus } {
  if (!lastMessageAt) return { loom_next_at: null, loom_status: "active" };
  if (step >= steps) return { loom_next_at: null, loom_status: "complete" };
  return { loom_next_at: addDays(lastMessageAt, Math.max(0, gapDays)), loom_status: "active" };
}

/** "Follow-up 3 of 9" — where the lead sits right now. */
export function loomStepLabel(step: number, steps: number = LOOM_STEPS): string {
  if (step <= 0) return `Loom sent · 0 of ${steps}`;
  if (step >= steps) return `Sequence complete · ${steps} of ${steps}`;
  return `Follow-up ${step} sent · ${step} of ${steps}`;
}

/** What Adam is about to do. */
export function loomNextActionLabel(step: number, steps: number = LOOM_STEPS): string {
  if (step >= steps) return "Sequence complete — mark the no";
  return `Send follow-up ${step + 1} of ${steps}`;
}

// ── the messages ─────────────────────────────────────────────────────────────
// Sent in the SAME language as the DM (leads.language — their location), because this is a
// one-to-one conversation with a person, not a public asset.
//
// {name} is the first name. Everything else is deliberately data-free: no company facts, no post
// references, nothing that would need a fresh profile read to stay true.

const LOOM_FOLLOWUPS: Record<LoomLanguage, string[]> = {
  sv: [
    // 1 — did it land. One line. A long message two days in reads as anxious.
    `Kollade du videon?`,

    // 2 — what the Loom actually IS. Most people never open it because they assume it's a pitch
    // deck. Naming the length and the contents removes the only real reason not to watch.
    `Videon är under 5 minuter.

Det är en genomgång av era sociala medier: vad som håller tillbaka räckvidden, och vad ni kan ändra för att fixa det.

En strategi du kan köra själv om du vill.`,

    // 3 — the direct ask, with the booking link so there's nothing to reply to: they just take a
    // slot. Adam cut the "what you keep / what I take over" clause on 2026-08-25 — the split is a
    // Call-1 conversation, and naming it here invites a reply about scope instead of a booking.
    `Ska vi ta 20 minuter?

Jag går igenom hur jag skulle byggt det här på riktigt

Mina tider ligger här:

${BOOKING_URL}`,

    // 4 — THE GIF. No text at all; that is the whole point.
    //
    // Three text messages have gone unanswered by here, and a fourth reads as pressure. A GIF
    // reads as a person. It is the only step in the sequence that asks for nothing, costs them
    // nothing to look at, and is genuinely easy to answer with a laughing emoji — which is a
    // reply, which ends the silence, which is the entire job of this step.
    //
    // Adam attaches it from the GIF picker in LinkedIn or WhatsApp; see LOOM_ATTACHMENTS below
    // for what the card tells him to search. Empty body is deliberate and is why
    // buildLoomFollowup() tests for undefined rather than falsiness.
    ``,

    // 5 — one real question about their business, no ask attached. Answerable in a sentence, and
    // the answer is usually the opening for the call.
    `Hur mycket av det ni får in idag kommer från att någon hittat er själva?`,

    // 6 — the call is the filter (Sales.md → "I don't pitch before having clarity").
    `Jag vill förstå din verksamhet först, så att det jag bygger är något du faktiskt behöver och inte en gissning.

20 minuter, sen vet vi båda om det är läge eller inte.`,

    // 7 — invite the objection and give explicit permission to end it. Half the replies come from
    // this one, because it costs them nothing to answer.
    `Om det inte är rätt läge är det helt okej — säg bara det så slutar jag höra av mig.

Och om något i videon känns fel vill jag hellre veta det än få ett artigt ja.`,

    // 8 — hands them the cost of nothing changing as a question, so they answer it themselves
    // instead of being told.
    `Vad tror du händer om ni kör samma strategi ett halvår till?

Samma inlägg, samma bio, och samma personer som fortfarande inte hör av sig.`,

    // 9 — breakup. Asks for the no by name. A no closes the loop and frees the slot; silence does
    // neither.
    `Sista meddelandet från mig.

Jag tar hellre ett nej än ingenting — skriv bara "nej" så lämnar jag dig ifred.

Ändras det, vet du var jag finns.`,
  ],
  en: [
    `Did you watch the video?`,

    `The video is under 5 minutes.

It's a walkthrough of your social media: what's holding the reach back, and what you can change to fix it.

A strategy you can run yourself if you want.`,

    `Shall we take 20 minutes?

I'll go through how I'd actually build this

My available slots are here:

${BOOKING_URL}`,

    ``,

    `How much of what comes in today is from someone finding you themselves?`,

    `I want to understand your business first, so what I build is something you actually need and not a guess.

20 minutes, and then we both know whether it's a fit or not.`,

    `If it's not the right time that's completely fine — just say so and I'll stop reaching out.

And if something in the video is off, I'd rather hear that than get a polite yes.`,

    `What do you think will happen if you run the same strategy for another 6 months?

Same posts, same bio, and the same people still not reaching out.`,

    `Last message from me.

I'd rather have a no than nothing — just write "no" and I'll leave you alone.

If that changes, you know where I am.`,
  ],
};

/**
 * Steps that are an ATTACHMENT rather than text.
 *
 * The dashboard cannot send anything — Adam pastes into LinkedIn or WhatsApp by hand — so a GIF
 * step is not a file this app stores or a URL it embeds. It is an instruction: which GIF, found
 * where. He types the search into the app's own GIF picker and sends it from there, which is also
 * the only way it arrives as a playing GIF rather than as a link to one.
 *
 * Keyed by 1-based step so the map and the message table can never disagree about which step is
 * which. A step listed here has an empty body on purpose.
 */
export interface LoomAttachment {
  /** What to type into the GIF picker. */
  search: string;
  /** Said on the card, so the step is unambiguous at a glance. */
  note: string;
}

const LOOM_ATTACHMENTS: Record<number, LoomAttachment> = {
  4: {
    search: "Mr Bean waiting",
    note: "Send the GIF on its own. No text with it — the joke is that there is nothing to read.",
  },
};

/** The attachment for follow-up `step` (1-based), or null if the step is ordinary text. */
export function loomAttachment(step: number): LoomAttachment | null {
  return LOOM_ATTACHMENTS[step] ?? null;
}

/** Take the first name from a full name, fall back to the whole string. */
export function firstName(fullName: string): string {
  return (fullName || "").trim().split(/\s+/)[0] || fullName || "there";
}

/**
 * The message for follow-up `step` (1-based). Returns null past the end of the sequence — the
 * caller shows "mark the no" instead of inventing a ninth message.
 */
export function buildLoomFollowup(
  fullName: string,
  language: LoomLanguage,
  step: number
): string | null {
  const lang: LoomLanguage = language === "sv" ? "sv" : "en";
  const body = LOOM_FOLLOWUPS[lang][step - 1];
  // `undefined`, NOT falsy. An attachment step is a real step with an empty body, and testing
  // truthiness here would report it as past the end of the sequence — the card would say "mark
  // the no" on somebody four messages in.
  if (body === undefined) return null;
  return body.replace(/\{name\}/g, firstName(fullName));
}

/** Total messages in the sequence, for UI that needs the denominator. */
export function loomTotalSteps(): number {
  return LOOM_FOLLOWUPS.sv.length;
}
