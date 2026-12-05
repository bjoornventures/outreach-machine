// Outreach ANGLES for the BRAND segment.
//
// The service angles (lib/email-angles.ts) all name a fear about being *chosen* — losing a client,
// being compared on price. Wrong reader entirely. The person opening this email runs marketing at a
// product brand. They are not worried about being forgotten; they are worried about **feeding the
// machine**: campaigns to ship, channels to fill, a season landing in six weeks and no assets.
//
// ⚠ Every angle here is bilingual. The service angles are Swedish-only and get used verbatim even
// on English prospects; this segment is Nordic (SE + NO/DK/FI), so English is a first-class case,
// not an afterthought.
//
// LOCKED CONSTRAINT — the offer leads on VOLUME, never on cost saving. Cost saving anchors the
// price against a photographer's day rate; volume anchors it against a marketing retainer. Cost is
// allowed to be the reason it's affordable, never the headline. No angle below opens on price.

import type { EmailLanguage } from "./email-types";

export type BrandAngleKey =
  | "shoot"      // every campaign starts with a shoot, and the shoot is the bottleneck
  | "feed"       // the channels eat more than production can make
  | "stills"     // the category moved to video and the shelf of photos didn't
  | "season"     // the drop lands before the assets do
  | "catalogue"; // half the range never gets photographed at all

interface Variant {
  /** Lowercase, <=45 chars. Names the constraint they live inside. */
  subject: string;
  /** First line = inbox preview. ONE sentence, punch inside the first 40 chars. */
  preview: string;
  /** Email 2's opening line — owned, so five angles don't converge on one sentence. */
  e2: string;
}

export interface BrandAngle {
  key: BrandAngleKey;
  /** The thing they actually lose sleep over. Beats 2-3 argue THIS, never a softer version. */
  fear: string;
  sv: Variant;
  en: Variant;
}

export const BRAND_ANGLES: Record<BrandAngleKey, BrandAngle> = {
  shoot: {
    key: "shoot",
    fear:
      "Nothing can be published until a shoot happens. Booking studio, photographer, models and samples takes weeks, so the calendar is set by production capacity instead of by what the brand wants to say. Every good idea arrives too late to use.",
    sv: {
      subject: "allt väntar på nästa fotografering",
      preview: "Kalendern styrs av studion, inte av er.",
      e2: "Idén är sällan problemet. Det är veckorna innan den går att visa.",
    },
    en: {
      subject: "everything waits for the next shoot",
      preview: "The studio sets your calendar, not you.",
      e2: "The idea is rarely the problem. It's the weeks before you can show it.",
    },
  },

  feed: {
    key: "feed",
    fear:
      "The channels consume more material than production can make. The same handful of images gets recycled across every platform for months, and the team knows it — they just have nothing else to post.",
    sv: {
      subject: "samma bilder, tredje månaden",
      preview: "Kanalerna äter mer än ni hinner producera.",
      e2: "Det är inte lathet. Det finns bara inget mer material.",
    },
    en: {
      subject: "same images, third month running",
      preview: "The channels eat more than you can produce.",
      e2: "It isn't laziness. There simply isn't any more material.",
    },
  },

  stills: {
    key: "stills",
    fear:
      "The category moved to video and their shelf of expensive photography didn't come with it. They are competing for attention against brands publishing motion daily, using assets built for a printed catalogue.",
    sv: {
      subject: "bilderna tävlar mot rörligt",
      preview: "Samma plats i flödet, helt olika förutsättningar.",
      e2: "En bild och en video slåss om samma sekund. Bara den ena vinner den.",
    },
    en: {
      subject: "your stills are competing with motion",
      preview: "Same slot in the feed, very different odds.",
      e2: "A photo and a video fight for the same second. Only one of them wins it.",
    },
  },

  season: {
    key: "season",
    fear:
      "The product is ready before the pictures are. Launches go out with placeholder material or slip, and the best window for a new range is spent waiting on a production schedule nobody controls.",
    sv: {
      subject: "produkten är klar före bilderna",
      preview: "Lanseringen väntar på material, inte på lager.",
      e2: "Bästa veckan för en nyhet är den första. Den går oftast åt till att vänta.",
    },
    en: {
      subject: "the product is ready before the pictures",
      preview: "The launch waits on assets, not on stock.",
      e2: "The best week for a new range is the first one. It usually goes on waiting.",
    },
  },

  catalogue: {
    key: "catalogue",
    fear:
      "Only the hero products ever get properly photographed. The rest of the range lives on packshots, so most of what they sell is never actually shown — and it sells accordingly.",
    // Framed as a question about the category, NOT a claim about their range. The first version
    // ("halva sortimentet syns aldrig" / "only the hero products get real pictures") asserted the
    // state of their imagery in the subject line itself, and the model then followed that lead into
    // the body on 2 of 3 live samples. The angle sets the register — an assertive angle produces
    // assertive copy no amount of prompt rules will hold back.
    sv: {
      subject: "vad händer med resten av sortimentet?",
      preview: "Toppprodukterna brukar få bilderna först.",
      e2: "Det som aldrig visas ordentligt säljer därefter.",
    },
    en: {
      subject: "what happens to the rest of the range?",
      preview: "Hero products tend to get the pictures first.",
      e2: "What never gets shown properly sells accordingly.",
    },
  },
};

/**
 * Sector → angle. Where two angles are equally credible the segment gets an A/B split, so the
 * bigger categories actually teach something about which fear converts.
 */
const SECTOR_ANGLE: Record<string, BrandAngleKey | [BrandAngleKey, BrandAngleKey]> = {
  fashion: ["season", "catalogue"],      // collection-driven; both are true, split them
  beauty: ["catalogue", "stills"],
  home: ["catalogue", "shoot"],
  food_bev: ["feed", "stills"],
  supplements: ["feed", "stills"],
  jewellery: "catalogue",                // long tail, tiny hero set — the clearest catalogue case
  outdoor: ["season", "stills"],
  pet: "feed",

  equipment: ["stills", "shoot"],        // B2B: heavy, expensive, almost never filmed
  sports_leisure: ["stills", "feed"],    // the Clientco shape
  hardware_tech: ["stills", "shoot"],
  proptech: ["shoot", "catalogue"],
};

/** Stable hash — a prospect always lands on the same side of an A/B across regenerations. */
function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/**
 * Unmapped sectors fall back to `feed` — the one constraint that is true for every brand with a
 * social presence, and the one that needs no knowledge of their production calendar to assert.
 */
export function pickBrandAngle(sector: string | null, splitKey?: string | null): BrandAngle {
  const key = (sector ?? "").toLowerCase().trim();
  const entry = SECTOR_ANGLE[key] ?? "feed";
  if (Array.isArray(entry)) return BRAND_ANGLES[entry[hash(splitKey ?? key) % 2]];
  return BRAND_ANGLES[entry];
}

/** The language-correct variant of an angle. */
export function variantFor(angle: BrandAngle, lang: EmailLanguage): Variant {
  return lang === "sv" ? angle.sv : angle.en;
}
