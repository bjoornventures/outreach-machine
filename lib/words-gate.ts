// The hard filter on words the MACHINE wrote, before they go out under Adam's name (30 Nov 2026). Until now only dashes, prices, "pitch",
// links and unfilled fields were blocked by code; every other copy rule he gave lived in the AI review alone (lib/conversation-check.ts).
// The 30 Nov audit found none slipped through in 1,577 sent messages, but one bad day of the review would send them. This makes them code.
// Used by the answers lane (operator.mts) and the rewrite lane (orca-send.mts). Adam's own sequence words never come through here.

const RULES: [why: string, re: RegExp][] = [
  // 14 Nov 2026: "Never ever say Ville bara följa upp"
  ["a 'just following up' line", /ville bara (följa upp|höra av mig|kolla läget|stämma av)|bara en (liten |snabb )?påminnelse|just (following up|checking in|circling back)|wanted to (follow up|check in)|quick follow.?up/i],
  // 15 Jul 2026: saying it isn't a pitch makes it one
  ["a 'not a pitch' disclaimer", /inget sälj|inte (ett |en )?sälj|no strings|no agenda|ingen agenda|no pressure|ingen press|inga krav|no obligation|not a (sales )?pitch/i],
  // 25 Aug 2026 (Vilgot Östlund): never quote them back
  ["quoting them back", /\b(du skrev (att|i|om)|som du (sa|skrev|nämnde)|du nämnde|you mentioned|as you (said|mentioned|wrote)|you (said|wrote) that)\b/i],
  // 30 Nov 2026: never ask for referrals in outreach
  ["a referral ask", /vem (mer|annan|annars) (känner|vet)|känner du (någon|fler|andra) (som|med)|who else (do )?you know|know (anyone|someone|anybody) (like you|who|else)|any referrals|refer (me|someone|anyone)|tipsa (mig )?om (någon|andra)/i],
  // 14 Nov 2026: the call is for understanding them; nothing is promised for the call
  ["a promise for the call", /jag tar med mig|jag (visar|går igenom)[^.?!\n]{0,40}(på|under) samtalet|i'?ll (bring|show you)[^.?!\n]{0,40}(on|to) the call|i will bring/i],
  // 12 Nov 2026: never promise numbers
  ["a promised number", /\b\d+\s?(nya |fler |more |new )?(kunder|klienter|clients|customers|leads|bokningar|bookings|samtal|calls|följare|followers)\s?(i|per|a|varje|every|each|om|in)\s?(månad|månaden|vecka|veckan|month|week)|\b(jag garanterar|vi garanterar|i guarantee|we guarantee)\b/i],
  // cold-copy filler Adam cut (Sep-Nov 2026)
  ["filler", /hoppas allt är bra|hope (this|my message) finds you|hope you('re| are) (doing )?well|curious about something/i],
];

/** Why these words can't go out by themselves, or "" when they can. */
export function bannedWords(words: string): string {
  for (const [why, re] of RULES) if (re.test(words)) return why;
  return "";
}
