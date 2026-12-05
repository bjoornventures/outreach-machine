// The Loom notes. Adam's own template, 7 Nov 2026, word for word: one block of pointers he pastes into Loom's speaker notes. The Swedish is his, the English mirrors
// it line by line. Built from what he really said in his first seven Looms (all ran into Loom's 5:00 stop; Tage's was cut in the booking line), so the fixed
// lines are what he says anyway and he only has to check the lines about the person. Pure, used by the worker, the Looms tab and the Loom card.

/**
 * Two kinds of Loom (Adam, 7 Nov 2026: "it should only be two scenarios really"): someone already posting, whom he helps do it better and on more platforms
 * and saves time, and someone who doesn't see why social media matters yet, who gets the simple "why" block and no YouTube line.
 */
export type LoomScenario = "posting" | "beginner";
export type LoomSlots = {
  scenario: LoomScenario;
  /** The ★ line after the opening: one thing they already do really well, shown on screen (Dominik: "they know I have looked into it"). */
  strength: string;
  /** The link to exactly what the ★ line names (the reel, the video, the account), right under it, so he opens it and shows them. Picked by
   *  the Mac from the posts it read, never written by it (9 Nov 2026, Adam: "I need the actual link to the reel so that I can open it"). */
  strengthUrl?: string | null;
  /** Under 1. Se till att folk hittar dig: where their traffic comes from, which platforms. */
  traffic: string;
  /** Under 2. Tillit, bion: their bio today, what's missing. */
  bio: string;
  /** Under 3. En väg in: the ways in they have today, said in words. Used when the link counts aren't on the line (beginners, or nothing counted). */
  ways: string;
  /** The close: the one thing he really wants to know about them, or didn't have time to show. What the call is about (Dominik's open question, 8 Nov). */
  /** No longer written per person: his question is one fixed line since his third pass (9 Nov 2026). Kept for old callers. */
  question?: string;
};
/** How many links a visitor can press on each place, counted in code from the scrape. */
export type LinkCounts = { site: number | null; siteCapped?: boolean; youtube: number | null; instagram: number | null };

// Adam's template, 9 Nov 2026, word for word: his own combination of his 7 Nov notes with Dominik Graßold's Looms (the ones that book calls), with
// the four cuts he took (one "tre saker" line, no content advice, the story lines for beginners only) and Dominik's open question at the end instead of
// "Gärna 20 min". Pointers, not sentences: he says them in his own words. Aim: about 4 minutes for someone already posting, under 5 for a beginner.
// The per-person lines are kept to one breath (LINE_MAX_WORDS). The 7 Nov words stay below only where old notes still need them (hookEnd, attract).
const WORDS = {
  sv: {
    top: ["Håller det kort, kör direkt"],
    /** Only in notes from before 7 Nov's second pass, kept so those still show the line in blue. */
    hookEnd: "Det kommer jag till.",
    three: ["Sociala medier, här för tre saker: rätt trafik, tillit, sälj", "Allt du kan fixa idag, lägga under videon, kopiera & klistra in"],
    beginner: [
      "Enkelt förklarat - Sociala medier, viktigare, faktiska hemsida",
      "Spenderar all tid - människor kommer aldrig magiskt dyka upp där",
      "Perfekt att generera trafik & uppmärksamhet",
    ],
    traffic: ["1. Se till att folk hittar dig", "Trafik, inte vilken som helst, rätt personer, potentiella kunder"],
    trafficAfter: ["För att generera trafik: Konsekventa inlägg", "Beskriv deras situation, var de är nu, sen lös problemet med värdefullt innehåll"],
    trust: ["2. Tillit, bion", "Vem du hjälper, med vad, och nästa steg, 10 sek"],
    bioAfter: [
      "Ny bio ligger under videon",
      "Människor köper av människor, connection, story, vem du är, vad du gått igenom",
      "Känna att de måste ta nästa steg, vill jobba med just dig",
    ],
    sales: ["3. En väg in", "Sälj, annars meningslöst"],
    oneWay: "Den som redan bestämt sig behöver bara en väg",
    /** Only in notes from before 9 Nov. */
    attract: "Vi vill attrahera",
    splits: "Trafiken splittras, folk blir förvirrade. En förvirrad köpare köper inte",
    oneStep: "1 superenkelt sätt att visa intresse, samla kontaktinfo, enkelt ta nästa steg",
    // his close, 9 Nov 2026 (dictated "Det var vi", meant "Det tar vi"): the question, then the call is where it gets answered
    /** His question, the same for everyone since his third pass (9 Nov 2026), "dine" read as "dina". */
    question: "→ Det jag verkligen vill veta är vart dina kunder kommer ifrån nu och hur mycket du faktiskt konverterar",
    close: ["Det tar vi på ett 20 min samtal istället", "Boka direkt under videon, så hörs vi den här veckan", "Ha det gött!"],
    site: "Hemsidan", link: "länk", links: "länkar",
  },
  en: {
    top: ["Keeping it short, straight in"],
    hookEnd: "I'll get to that.",
    three: ["Social media, here for three things: the right traffic, trust, sales", "Everything you can fix today, put under the video, copy & paste"],
    beginner: [
      "Simply put - Social media, more important, actual website",
      "Where they spend all their time - people never magically show up there",
      "Perfect for generating traffic & attention",
    ],
    traffic: ["1. Make sure people find you", "Traffic, not just any, the right people, potential clients"],
    trafficAfter: ["To generate traffic: consistent posts", "Describe their situation, where they are now, then solve the problem with valuable content"],
    trust: ["2. Trust, the bio", "Who you help, with what, and the next step, 10 sec"],
    bioAfter: [
      "New bio is under the video",
      "People buy from people, connection, story, who you are, what you've been through",
      "Feel they have to take the next step, want to work with you",
    ],
    sales: ["3. One way in", "Sales, otherwise pointless"],
    oneWay: "Someone who has already decided only needs one way",
    attract: "We want to attract",
    splits: "Traffic splits, people get confused. A confused buyer doesn't buy",
    oneStep: "1 super simple way to show interest, collect contact info, easy next step",
    question: "→ What I really want to know is where your clients come from now and how much you actually convert",
    close: ["We'll take that on a 20 min call instead", "Book right under the video, we'll talk this week", "Take care!"],
    site: "Website", link: "link", links: "links",
  },
} as const;

/** The longest a per-person line may be, in words: one breath. */
export const LINE_MAX_WORDS = 12;

/**
 * "Hemsidan 34 länkar, YouTube 4, Instagram 2", or null when nothing splits the traffic.
 * Null matters: on someone with one clean link, "traffic splits" would be false, and he'd be saying it on camera.
 */
export function linksLine(lang: "sv" | "en", c: LinkCounts | null | undefined): string | null {
  if (!c) return null;
  if (!((c.site ?? 0) >= 15 || (c.youtube ?? 0) >= 3 || (c.instagram ?? 0) >= 3)) return null;
  const w = WORDS[lang];
  const parts = [
    { label: w.site, n: c.site, plus: !!c.siteCapped },
    { label: "YouTube", n: c.youtube, plus: false },
    { label: "Instagram", n: c.instagram, plus: false },
  ].filter((p): p is { label: string; n: number; plus: boolean } => !!p.n);
  return parts.map((p, i) => `${p.label} ${p.n}${p.plus ? "+" : ""}${i === 0 ? ` ${p.n === 1 ? w.link : w.links}` : ""}`).join(", ");
}

/** The notes, one line per entry, blank lines included, saved as value_plan.loom_outline. */
export function buildLoomNotes(lang: "sv" | "en", s: LoomSlots, opts: { links?: LinkCounts | null }): string[] {
  const w = WORDS[lang];
  const beginner = s.scenario === "beginner";
  // a beginner gets no link counts (too much detail), the ways said in words instead; the "splits" line only where the traffic really splits,
  // never to someone with one clean link
  const links = linksLine(lang, opts.links);
  return [
    ...w.top,
    "",
    ...w.three,
    "",
    ...(beginner ? [...w.beginner, ""] : []),
    ...w.traffic,
    // his third pass (9 Nov 2026): the ★ sits in 1, right after the traffic line, with its link under it
    `★ ${s.strength}`,
    ...(s.strengthUrl ? [s.strengthUrl] : []),
    ...w.trafficAfter,
    `→ ${s.traffic}`,
    "",
    ...w.trust,
    `→ ${s.bio}`,
    ...w.bioAfter,
    "",
    ...w.sales,
    `→ ${links && !beginner ? links : s.ways}`,
    w.oneWay,
    ...(links ? [`→ ${w.splits}`] : []),
    w.oneStep,
    "",
    w.question,
    ...w.close,
  ];
}

/** The first close line in notes written on 9 Nov before his second change of the close, so their question is still found. */
const OLD_CLOSE = ["Det tar jag alltid 20 min för med mina kunder", "I always take 20 min for that with my clients"];
/**
 * The open question the Loom ends on (the → line right before the close: "Det tar vi på ett 20 min samtal istället"), without the arrow. Null in notes from
 * before 9 Nov, which ended on "Gärna 20 min" instead.
 */
export function questionOf(lines: string[]): string | null {
  const i = lines.findIndex((l) => l === WORDS.sv.close[0] || l === WORDS.en.close[0] || OLD_CLOSE.includes(l));
  const q = i > 0 ? lines[i - 1] : "";
  return q.startsWith("→") ? q.replace(/^→\s*/, "").trim() || null : null;
}

/**
 * True when saved notes are in his script as it is today: the first line and every fixed line the builder always writes, in either language.
 * 14 Nov 2026, Adam opened Brandco's notes minutes after the yes: "Why did you change the entire loom script? I don't know what to say now." Nothing had
 * been changed. Until someone says yes their card holds notes in whatever script was current when their video was made (62 cards still had the
 * 30 Oct one, "Tjena X – Adam – tack för ja – under 3 min"), the rewrite at the yes takes minutes, and the notes page showed the old one as if it were
 * ready. Notes that fail this are never shown or copied anywhere: the page says they are being written.
 */
export function isCurrentNotes(lines: string[] | null | undefined): lines is string[] {
  if (!lines?.length) return false;
  return (["sv", "en"] as const).some((l) => {
    const w = WORDS[l];
    return lines[0] === w.top[0]
      && [...w.three, ...w.traffic, ...w.trafficAfter, ...w.trust, ...w.bioAfter, ...w.sales, w.oneWay, w.oneStep, w.question, ...w.close].every((f) => lines.includes(f));
  });
}

/** Which kind of Loom a saved outline is: the beginner block is in it or not. */
export const scenarioOf = (lines: string[]): LoomScenario | null =>
  !lines.length ? null : lines.includes(WORDS.sv.beginner[0]) || lines.includes(WORDS.en.beginner[0]) ? "beginner" : "posting";

/** The lines that are about this person: blue on the card, so he checks them against the screen. */
export const isSpecificLine = (line: string) =>
  line.startsWith("→") || line.startsWith("★") || /^https?:\/\//.test(line) || /^(Attrahera|Attract|Vi vill attrahera|We want to attract) /.test(line) || line.endsWith(WORDS.sv.hookEnd) || line.endsWith(WORDS.en.hookEnd);
export const isHeadLine = (line: string) => /^\d\.\s/.test(line);

/** What lands on the clipboard. Notes from before 5 Nov have no blank lines of their own, so they get one before each part. */
export function notesText(lines: string[]): string {
  if (lines.includes("")) return lines.join("\n");
  return lines.map((line, i) => {
    const prev = lines[i - 1];
    const newBlock = i > 0 && (isHeadLine(line) || (!!prev && isSpecificLine(prev) && !isSpecificLine(line)));
    return `${newBlock ? "\n" : ""}${line}`;
  }).join("\n");
}

type Counted = { url?: string; title?: string };
/**
 * The link counts from the scrape and their accounts. On each platform the account with the most followers is the one a buyer sees and the one he has on screen.
 * One link that goes to a link hub counts as what's on the hub: that is what the buyer has to choose from.
 */
export function countLinks(input: {
  site: { linkCount?: number; ctas: { href: string }[] } | null;
  hub?: { url: string; links: Counted[] } | null;
  igBio?: number | null;
  accounts?: { platform: string; followers?: number | null; links?: Counted[] }[];
}): LinkCounts {
  const biggest = (platform: string) => (input.accounts ?? []).filter((a) => a.platform === platform && a.links).sort((a, b) => (b.followers ?? -1) - (a.followers ?? -1))[0];
  const bare = (u: string) => u.split("#")[0].replace(/\/$/, "");
  const fromCtas = input.site ? new Set(input.site.ctas.map((c) => bare(c.href)).filter((h) => /^https?:/.test(h))).size : null;
  const ig = biggest("instagram");
  const hubCount = input.hub?.links.length ?? 0;
  const igLinks = ig?.links ? (ig.links.length === 1 && ig.links[0].url && input.hub && bare(ig.links[0].url) === bare(input.hub.url) ? hubCount : ig.links.length) : hubCount || input.igBio || null;
  return {
    site: input.site ? input.site.linkCount ?? fromCtas : null,
    // the scrape stops at 40 buttons, so a count from an older scrape can only say "at least"
    siteCapped: !!input.site && input.site.linkCount == null && input.site.ctas.length >= 40,
    youtube: biggest("youtube")?.links?.length ?? null,
    instagram: igLinks,
  };
}
