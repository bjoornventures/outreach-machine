// The first DM is a fixed template (not LLM-written) so the copy stays consistent
// across the whole campaign. Only the prospect's first name and the language vary.
// The banner + profile rewrite are still generated per-lead by lib/copy.ts.
//
// 2026-09-07 — THE ASK CHANGED: the yes IS the number.
// Everything above the last line is Adam's original copy, unchanged. Only the CTA moved, from
// "send a thumbs up" to "send your WhatsApp". A thumbs up commits them to nothing and keeps the
// conversation in the LinkedIn inbox, where every other agency already is and where the account
// has six restrictions on it; a number is a real signal and a channel nobody else is using.
// The old mechanic bought 38 personal Looms between 23 Jun and 26 Aug for a handful of calls.
//
// The CTA lives in its own constant on purpose: it is the one line most likely to be tuned, and
// Adam writes his own Swedish. Edit CTA below and every message follows.

export type MessageLanguage = "sv" | "en";

/**
 * The ask. Two jobs in one line: name what they get BEFORE asking, and give the reason it's
 * WhatsApp — without a reason, a number request in a cold DM pattern-matches to recruiters and
 * scammers, which is the real failure mode here, not friction. "So it doesn't get lost in here"
 * makes the number a delivery address rather than a capture.
 */
export const CTA: Record<MessageLanguage, string> = {
  en: `Send me your WhatsApp and I'll build you a page showing exactly how. Easier than losing it in here`,
  sv: `Skicka ditt WhatsApp-nummer så bygger jag en sida åt dig som visar exakt hur. Enklare än att det försvinner här inne`,
};

/** The short version, for the close where the deliverable has already been named. */
export const CTA_SHORT: Record<MessageLanguage, string> = {
  en: `Send your WhatsApp and I'll send it over.`,
  sv: `Skicka ditt WhatsApp-nummer så skickar jag över den.`,
};

/**
 * The first-DM ask. Its own constant, separate from CTA (the thumbs-up bridge) and CTA_SHORT
 * (FU2), because this one now names a deliverable the others do not.
 *
 * 2026-09-07 — THE DELIVERABLE MOVED INTO THE PAST TENSE. Adam's call. It used to be a promise
 * ("send your number and I'll build you a page"); it is now a thing that already exists and is
 * waiting to be handed over. The banner is what earns the claim — it is visible proof in the same
 * message that he does free work before asking for anything, which is what makes a second free
 * asset believable rather than bait.
 *
 * ⚠ ASYMMETRIC BY DESIGN. English says "free website", Swedish says "en sida". Adam, 2026-09-07:
 * "it makes more sense to tone it down a bit in Swedish than in English." Do not "fix" this into
 * a matched pair.
 */
export const CTA_FIRST: Record<MessageLanguage, string> = {
  en: `Shoot over your whatsapp and I'll send it over`,
  sv: `Skicka ditt WhatsApp-nummer så skickar jag över den`,
};

const TEMPLATES: Record<MessageLanguage, string> = {
  en: `Hey {name}, I just made a banner for you to increase your conversions

Feel free to use it!

I also made you a free website that goes over how to put the banner to good use and clarity on what to do next to scale

${CTA_FIRST.en}`,

  sv: `Hej {name}, jag har gjort en banner åt dig för att öka dina konverteringar

Använd den gärna!

Jag byggde också en sida där jag går igenom vad som behövs för att bannern ska göra nytta och hur ni ska skala till nästa nivå

${CTA_FIRST.sv}`,
};
/** Take the first name from a full name, fall back to the whole string. */
export function firstName(fullName: string): string {
  return (fullName || "").trim().split(/\s+/)[0] || fullName || "there";
}

/** Build the first DM for a lead in the given language. */
export function buildMessage(fullName: string, language: MessageLanguage): string {
  const lang: MessageLanguage = language === "sv" ? "sv" : "en";
  return TEMPLATES[lang].replace("{name}", firstName(fullName));
}

// Follow-up 1 and Follow-up 2, in the same two languages. Sent in the SAME language as the first DM.
//
// Rewritten 2026-08-05. The old pair was "Dubbelkollar bara så att du sett detta" / "...din banner":
// the same nudge twice, and both asked whether they'd seen a message LinkedIn had already told them
// was read. A "have you seen this?" against a visible read receipt is the tell that a script is
// writing. Each touch now does a DIFFERENT job, the way the email sequence does:
//   DM   — the banner (the gift) + the ask
//   FU1  — ONE new idea: looking good is not the constraint, being seen at all is.
//          ⚠ REWRITTEN 2026-09-07. It used to read "Bannern gör nytta när någon väl landar på
//          din profil. Frågan är hur många som kommer dit?" — two mentions of the PROFILE in one
//          line, which made a content offer read as LinkedIn help, and Adam then had to spend the
//          opening of every Loom undoing that impression. The banner is still the gift; the
//          argument is now about reach generally, and names no platform.
//   FU2  — the close: name the deliverable, one real consequence, keep the WhatsApp CTA
//
// Deliberately uses NO data beyond what we already hold (their name and the banner we made them).
// Nothing here triggers a profile read — the scraping detector counts profile loads, and that is
// what got the account restricted five times.
const FOLLOWUPS: Record<1 | 2, Record<MessageLanguage, string>> = {
  1: {
    sv: `Det svåra är inte att se bra ut när någon hittar dig. Det svåra är att tillräckligt många gör det.`,
    en: `Looking good when someone finds you is the easy part. Getting enough people there is the hard one.`,
  },
  2: {
    sv: `Sista meddelandet från mig.

En sida med en genomgång av vad du kan göra för att fler ska hitta dig och höra av sig. Du kommer inte bli besviken.

${CTA_SHORT.sv}

Och så avslutar jag med Henry Fords ord:
"Check every offer because it could be the offer of your life."`,
    en: `Last message from me.

A page with a walkthrough of what you can do so more people find you and get in touch. You won't be disappointed.

${CTA_SHORT.en}

And I'll close with Henry Ford's words:
"Check every offer because it could be the offer of your life."`,
  },
};

/** Build the follow-up message (step 1 or 2) for a lead, in the same language as the first DM. */
export function buildFollowup(fullName: string, language: MessageLanguage, step: 1 | 2): string {
  const lang: MessageLanguage = language === "sv" ? "sv" : "en";
  return FOLLOWUPS[step][lang].replace("{name}", firstName(fullName));
}

/**
 * THE BRIDGE — what to send someone who replies with a thumbs up.
 *
 * WHY IT HAS TO EXIST. 539 people were already sent the old first DM, whose CTA was "send me a
 * thumbs up and I'll record a breakdown". They cannot send a number, because nobody asked them
 * for one. So for months yet, a yes will arrive as an emoji and needs a second message to become
 * a channel — that is the ONE case where the two-step ask is unavoidable rather than a mistake.
 *
 * The lead-in matters. They agreed to a video, and this asks for something slightly bigger, so it
 * has to read as delivery logistics rather than a change of terms: they still get exactly what
 * was promised, just somewhere it will not be lost. The ask itself is CTA, so there is one
 * definition of the number request in the codebase and it cannot drift between the two entry
 * points.
 */
const NUMBER_ASK_LEAD: Record<MessageLanguage, string> = {
  sv: "Toppen! Då spelar jag in den åt dig.",
  en: "Great! I'll record it for you.",
};

export function buildNumberAsk(fullName: string, language: MessageLanguage): string {
  const lang: MessageLanguage = language === "sv" ? "sv" : "en";
  void firstName(fullName); // name deliberately unused: this lands mid-thread, where re-greeting reads as a script
  return `${NUMBER_ASK_LEAD[lang]}\n\n${CTA[lang]}`;
}
