// The words the machine answers with, one place, in Adam's voice (12 Nov 2026). Built from what he wrote himself: Reid ("Varsågod
// Reid, hoppas du får nytta av den!"), Robin ("Kortfattat så är det reach, trust & sales …"), Troy (the file + the breakdown offer),
// Grant (the "good is the enemy of great" lever, then "Okay got it, good luck with everything!"), Anders (the not-now answer), the
// Cal.com booking line. The message catalog Adam edits is generated from this file; his edits come back here. {first} = their first
// name, {url} = their page, {book} = the booking link, {time} = the call time in their zone, {meet} = the call link, {gk} = the
// gatekeeper's name, {binary} = Alessandro's binary written for their niche.

export type Lang = "sv" | "en";

/** Who answers: the machine sends by itself; Adam's lane gets the draft on his moves list and the machine never sends. */
export type Lane = "machine" | "adam";

export interface AnswerTemplate {
  /** what they wrote, in plain words, for the classifier and the catalog */
  when: string;
  lane: Lane;
  /** the machine sends it by itself only in these languages; in the others it is Adam's, as a draft (those words are not his yet) */
  auto?: Lang[];
  sv: string;
  en: string;
  /** the model may adapt the words to what they wrote (a question, a niche); otherwise they go as written */
  adapt?: boolean;
}

const ANSWER_LIST = {
  thanks: {
    when: "They thank you for the video (\"Tack!\", \"Thanks man\")",
    lane: "machine",
    sv: "Varsågod {first}, hoppas du får nytta av den!\n\nVill du att jag skickar över genomgången av var du tappar köpare också?",
    en: "You're welcome {first}, hope you get use out of it!\n\nWant me to send over the breakdown of where you're leaking buyers too?",
  },
  praise: {
    when: "They praise the video (\"Grym video\", \"Love it\")",
    lane: "machine",
    sv: "Tack {first}, kul att du gillade den!\n\nVill du att jag skickar över genomgången av var du tappar köpare också?",
    en: "Thanks {first}, glad you liked it!\n\nWant me to send over the breakdown of where you're leaking buyers too?",
  },
  // 17 Nov 2026. Emil Rask answered the reminder "Have you had a chance to watch the video?" with "Yes I watched it"; the machine filed it as a
  // yes to the breakdown and put him on Record a Loom. Adam: "He said just yes that he had watched it, not yes to the loom", and he answered
  // Emil himself, "so you can see how to do it". The English line is that answer, word for word (one typo fixed). The Swedish one is put together
  // from his own lines and is not his yet, so it only ever goes out as a draft he sends (auto: en).
  watched: {
    when: "They only say they WATCHED the video (\"Yes I watched it\", \"Ja har sett den\"), or answer the reminder \"Have you had a chance to watch the video?\" with a bare yes. That is not a yes to the breakdown",
    lane: "machine",
    auto: ["en"],
    sv: "Nice, tack för att du tog dig tid! Vill du att jag skickar över genomgången av var du tappar köpare också?",
    en: "Nice thank you for taking your time, so do you want me to send over the breakdown of where you're leaking buyers too?",
  },
  file: {
    when: "They want the video as a file, or sent in the chat",
    lane: "machine",
    sv: "Här är den! Posta den gärna.\n\nJag har också gjort en genomgång av var du tappar köpare och hur du kan fixa det. Vill du att jag skickar över den?",
    en: "Here it is! Feel free to post it.\n\nI also made you a breakdown of where you're leaking buyers and how to fix it. Want me to send it over?",
  },
  yes: {
    when: "They say yes to the breakdown. Nothing goes in between: this is sent the moment Adam's Loom is on their page",
    lane: "machine",
    sv: "Underbart, här är genomgången: {url}",
    en: "Perfect, here's the breakdown: {url}",
  },
  what_he_does: {
    when: "They ask what you do or what this is, AFTER their Loom has gone out. Before the Loom that question is answered in the Loom: nothing is typed, they are on Record a Loom",
    lane: "machine",
    adapt: true,
    sv: "Kortfattat så är det reach, trust & sales för att se till att ditt content faktiskt genererar leads & kunder. Allt utom att vara framför kameran.\n\nMen det vi gör är inte exakt samma för alla vi jobbar med, och därför vill jag ha ett samtal för att se vad du verkligen behöver och skapa något anpassat utefter det. Boka 20 minuter här, så hörs vi: {book}",
    en: "In short, it's reach, trust & sales, so your content actually brings in leads & clients. Everything except being in front of the camera.\n\nBut what we do isn't exactly the same for everyone we work with, so I'd like a call to see what you actually need and build something around that. Book 20 minutes here and we'll talk: {book}",
  },
  // 3 Dec 2026: Adam's answer to decision price-when-asked (1 Dec, "What I do, no number"; note "Never a number before the sales call"). Scott
  // Ward and Robin Pryce went quiet after "it is not the same for everyone, let's take a call". Now: what he does and what they get, the
  // number stays for the call. A price question is always his lane (lib/moves.ts PRICE): this is the draft on his card, never sent by itself.
  price: {
    when: "They ask what it costs, the price, his rates or fees (\"what do you charge?\", \"vad kostar det?\"). Never a number in writing",
    lane: "adam",
    adapt: true,
    sv: "Kortfattat så är det reach, trust & sales för att se till att ditt content faktiskt genererar leads & kunder. Allt utom att vara framför kameran.\n\nPriset går jag igenom på samtalet, när jag vet vad du behöver. Boka 20 minuter här: {book}",
    en: "In short, it's reach, trust & sales, so your content actually brings in leads & clients. Everything except being in front of the camera.\n\nI go through the price on the call, once I know what you need. Book 20 minutes here: {book}",
  },
  book: {
    when: "They want to talk, book a call, or ask for a time",
    lane: "machine",
    sv: "Grymt! Boka 20 minuter här, så ses vi där: {book}",
    en: "Great! Book 20 minutes here and I'll see you there: {book}",
  },
  sorted: {
    when: "They say they're sorted or don't need it (\"all sorted on the marketing side\"). Used once per person",
    lane: "machine",
    adapt: true,
    sv: "Vill du ha bra resultat, eller grymma? {binary}\n\nSamma sak med ditt Instagram. Vill du att jag skickar över genomgången?",
    en: "Good is the enemy of great though. {binary}\n\nSame with your Instagram. Want me to send the breakdown over?",
  },
  close: {
    when: "A second no after the lever, or an explicit no (\"nej tack\", \"not interested\")",
    lane: "machine",
    sv: "Okej, fattar! Lycka till med allt!",
    en: "Okay got it, good luck with everything!",
  },
  gatekeeper: {
    when: "An assistant or team answers for them (\"Joe isn't taking on…\")",
    lane: "machine",
    adapt: true,
    sv: "Tack {gk}! Det är en video jag gjort åt {first}. Visa den för honom och låt honom avgöra. Den ligger i hans mejl också.",
    en: "Thanks {gk}! It's a video I made for {first}. Show it to him and let him decide. It's in his email too.",
  },
  later: {
    when: "Interested, but later (\"after the 10th of December\", \"in the new year\"). Adam's relationship: drafted for him, never sent by the machine",
    lane: "adam",
    sv: "Kul att höra, {first}!\n\nOch definitivt, jag kommer höra av mig {when}!\n\nFram till dess, om du har några frågor om sociala medier, marknadsföring, vad som helst, snälla bara fråga. Jag är här för att hjälpa till 🙏🏼",
    en: "Great to hear, {first}!\n\nAnd definitely, I'll be in touch {when}!\n\nUntil then, if you have any questions about social media, marketing, anything at all, just ask. I'm here to help 🙏🏼",
  },
} satisfies Record<string, AnswerTemplate>;

export type Situation = keyof typeof ANSWER_LIST;
export const ANSWERS: Record<Situation, AnswerTemplate> = ANSWER_LIST;

/** Before a booked call: by email (the address they booked with) and on the platform they talked to Adam on. */
export const CALL_REMINDERS = {
  day: {
    when: "24 hours before the call",
    subject: { sv: "Vårt samtal imorgon kl {time}", en: "Our call tomorrow at {time}" },
    sv: "Hej {first}!\n\nSer fram emot vårt samtal imorgon kl {time}.\n\nSitt gärna vid datorn i lugn och ro, så får vi ut så mycket som möjligt av de {minutes} minuterna.\n\nHär är länken: {meet}",
    en: "Hey {first}!\n\nLooking forward to our call tomorrow at {time}.\n\nIf you can, be at your computer somewhere quiet, so we get the most out of the {minutes} minutes.\n\nHere's the link: {meet}",
  },
  hour: {
    when: "1 hour before the call",
    subject: { sv: "Vi hörs om en timme", en: "Talk in an hour" },
    sv: "Hej {first}!\n\nVi hörs om en timme, kl {time}. Här är länken: {meet}",
    en: "Hey {first}!\n\nTalk in an hour, at {time}. Here's the link: {meet}",
  },
} as const;

/** The close line, in either language, however it was punctuated (13 Nov 2026: sending it takes them off the board, lib/talk.ts answerSent). */
export function isCloseLine(text: string): boolean {
  const n = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return [ANSWERS.close.sv, ANSWERS.close.en].some((c) => n(c) === n(text));
}

/** Fill a template's {fields}; a field without a value is left out with the space before it, never shown as "{first}". */
export function fill(text: string, values: Record<string, string | null | undefined>): string {
  return text.replace(/ ?\{(\w+)\}/g, (m, k: string) => {
    const v = values[k];
    return v ? (m.startsWith(" ") ? ` ${v}` : v) : "";
  }).replace(/ ([,.!?])/g, "$1");
}
