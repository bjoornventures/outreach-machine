// The WhatsApp nurture — pure, testable. No DB or network imports (same contract as loom-followup).
//
// WHY THIS IS NOT loom-followup.ts WITH A DIFFERENT CHANNEL:
// the post-Loom sequence is a CHASE — eight messages, two days apart, driving at a booked call,
// because on LinkedIn attention decays fast and you are competing with every other agency in that
// inbox. WhatsApp is the opposite situation. Nobody else is in there, nothing decays, and the
// mechanic Alessandro described is explicitly slow: "if you have 20 or 30 people on WhatsApp, just
// by you following up on a weekly basis and saying, hey, how is it going, have you been growing —
// it's gonna land you a client."
//
// So: open-ended, never eight-and-out. The arc that opens it runs at conversation speed (three
// days a step, see WA_ARC_GAP_DAYS) and the check-in behind it runs weekly, forever.
//
// The arc:
//   0  the delivery — the page, the Loom, nothing asked for
//   1  did it land — one line, genuinely answerable
//   2  the GIF, on its own, nothing else in the message
//   3  one real question about their business
//   4  the call, offered once, as the obvious next thing rather than a favour
//   5+ the open-ended check-in: how's it going, have you been growing — weekly from here, forever
//
// House rules, unchanged from the DM templates: never "this isn't a pitch", never manufactured
// urgency, never quote them back at themselves, and never send the same nudge twice.

import { BOOKING_URL } from "./booking";

export type WaStatus = "active" | "replied" | "booked" | "stopped";
export type WaLanguage = "sv" | "en";

// ── the two speeds ───────────────────────────────────────────────────────────
// The nurture is not one cadence, it is a short arc followed by an indefinite one, and they run
// at different speeds for different reasons.
//
// THE ARC IS A CONVERSATION. Page → did it land → the GIF → a real question → the call. Weekly
// spacing stretched those five messages over five weeks, which is not a conversation, it is five
// strangers taking turns. A few days apart they read as one thread, exactly the way the LinkedIn
// post-Loom sequence does.
//
// THE TAIL IS A RELATIONSHIP, and it is the mechanic Alessandro actually described: "if you have
// 20 or 30 people on WhatsApp, just by following up on a weekly basis it's gonna land you a
// client." Nothing decays in there and nobody else is in that inbox, so it costs nothing to run
// for months.
//
// Three days rather than the Loom lane's two: a phone number is a more intimate channel than a
// LinkedIn DM, and the same tempo lands heavier there. One constant if that turns out wrong.

/** Days between the messages of the named arc (steps 0 → WA_NAMED_STEPS - 1). */
export const WA_ARC_GAP_DAYS = 3;

/** Days between the open-ended check-ins, once the arc is spent. Weekly is the mechanic. */
export const WA_GAP_DAYS = 7;

/** Steps 0-4 are the named arc. From step 5 the check-in rotates and never ends. */
export const WA_NAMED_STEPS = 5;

const DAY_MS = 24 * 60 * 60 * 1000;

export function addDays(iso: string, days: number): string {
  return new Date(new Date(iso).getTime() + days * DAY_MS).toISOString();
}

/** The named arc, then the rotation. `{name}` and `{link}` are substituted. */
const STEPS: Record<WaLanguage, string[]> = {
  sv: [
    `Hej {name}! Här är sidan jag byggde åt dig: {link}

Videon är ett par minuter. Tre saker jag skulle göra först, i den ordningen.

Ingen brådska. Säg till vad du tycker.`,

    `Hann du kika på den?`,

    // The GIF. Empty on purpose — see WA_ATTACHMENTS below. On WhatsApp this lands a fortnight
    // after the page went over, which is exactly when a third text would start to feel like
    // chasing and a GIF still reads as a person being friendly.
    ``,

    `En sak jag blev nyfiken på: vad drar in flest kunder åt er idag?`,

    `Om du vill så tar vi 30 minuter och går igenom hur det skulle se ut hos er.

{link_booking}`,
  ],
  en: [
    `Hey {name}! Here's the page I built you: {link}

The video's a couple of minutes. Three things I'd do first, in that order.

No rush. Let me know what you think.`,

    `Did you get a chance to look?`,

    ``,

    `One thing I got curious about: what brings in most of your customers today?`,

    `If you want, let's take 30 minutes and go through what this would look like for you.

{link_booking}`,
  ],
};

/**
 * The open-ended tail. Rotates so a long nurture never repeats a line, and every one of these is
 * answerable in five words — that is the whole point, it costs them nothing to reply.
 */
const CHECKINS: Record<WaLanguage, string[]> = {
  sv: [
    `Hej {name}, hur går det? Har ni växt något sen sist?`,
    `Hur ser hösten ut för er? Mer eller mindre att göra än vanligt?`,
    `Har du testat något nytt på innehållssidan sen vi pratade?`,
    `Hur går det med kunderna? Kommer de in av sig själva eller får ni jaga?`,
    `Något jag kan hjälpa till med? Hör av dig om det dyker upp.`,
  ],
  en: [
    `Hey {name}, how's it going? Have you grown any since we spoke?`,
    `How's the season looking for you? Busier or quieter than usual?`,
    `Have you tried anything new on the content side since we spoke?`,
    `How's it going with customers? Coming in on their own or are you chasing?`,
    `Anything I can help with? Give me a shout if something comes up.`,
  ],
};

/**
 * Steps that are an ATTACHMENT rather than text — same contract as LOOM_ATTACHMENTS in
 * lib/loom-followup.ts, and deliberately the same GIF. Adam sends both lanes by hand out of the
 * app's own GIF picker; nothing here stores or links a file.
 *
 * Keyed by 0-based step, because that is what `contacts.wa_step` counts.
 */
export interface WaAttachment { search: string; note: string }

const WA_ATTACHMENTS: Record<number, WaAttachment> = {
  2: {
    search: "Mr Bean waiting",
    note: "Send the GIF on its own. No text with it — the joke is that there is nothing to read.",
  },
};

/** The attachment for step `step` (0-based), or null if the step is ordinary text. */
export function waAttachment(step: number): WaAttachment | null {
  return WA_ATTACHMENTS[step] ?? null;
}

export function firstName(fullName: string): string {
  return (fullName || "").trim().split(/\s+/)[0] || fullName || "there";
}

/**
 * The message for a given step. Steps past the named arc rotate through CHECKINS forever, which is
 * why this never returns null the way nextLoomMessage does — the nurture has no final step.
 */
export function waMessage(
  step: number,
  fullName: string,
  language: WaLanguage,
  pageUrl: string | null,
): string {
  const lang: WaLanguage = language === "sv" ? "sv" : "en";
  const raw = step < WA_NAMED_STEPS
    ? STEPS[lang][step]
    : CHECKINS[lang][(step - WA_NAMED_STEPS) % CHECKINS[lang].length];

  return raw
    .replace(/\{name\}/g, firstName(fullName))
    .replace(/\{link_booking\}/g, BOOKING_URL)
    .replace(/\{link\}/g, pageUrl ?? "");
}

/** What the dashboard calls the step, so the queue says what the message is for. */
export function waStepLabel(step: number, lang: WaLanguage = "en"): string {
  const named = lang === "sv"
    ? ["Sidan skickas", "Landade den?", "GIF: Mr Bean som väntar", "En riktig fråga", "Erbjud samtalet"]
    : ["Send the page", "Did it land?", "GIF: Mr Bean waiting", "A real question", "Offer the call"];
  if (step < WA_NAMED_STEPS) return named[step];
  return lang === "sv" ? `Veckocheck #${step - WA_NAMED_STEPS + 1}` : `Weekly check-in #${step - WA_NAMED_STEPS + 1}`;
}

/** Is this contact due a message right now? */
export function waIsDue(
  waStatus: string | null,
  waNextAt: string | null,
  now: Date = new Date(),
): boolean {
  if (waStatus !== "active" || !waNextAt) return false;
  return new Date(waNextAt).getTime() <= now.getTime();
}

/**
 * How long until the message AFTER `step` is due.
 *
 * Keyed on the step being scheduled, not the one just sent, so the boundary lands where it should:
 * sending the last message of the arc schedules the first weekly check-in a week out, not three
 * days out.
 */
export function waGapAfter(step: number): number {
  return step + 1 < WA_NAMED_STEPS ? WA_ARC_GAP_DAYS : WA_GAP_DAYS;
}

/**
 * The row patch after a step is sent. Step 0 needs the page built, so it is gated by the caller.
 *
 * Dated from `from` (the send) rather than from the previous due date, which is what makes the
 * whole nurture self-space: a week away from the queue delays the next message, it does not stack
 * four of them onto one day. Same property the Loom lane had to be repaired to get.
 */
export function waAdvance(step: number, from: string = new Date().toISOString()) {
  return {
    wa_step: step + 1,
    wa_next_at: addDays(from, waGapAfter(step)),
    wa_status: "active" as WaStatus,
  };
}
