// Can Adam actually GROW this business with organic content? — the deliverability gate.
//
// THE QUESTION THIS ANSWERS, AND WHY IT IS NOT THE SAME AS THE OTHER GATES. `connect-qualify.ts`
// asks whether someone will answer a connection request; `affordability.ts` asks whether they can
// pay. Neither asks the thing Adam actually sells: whether short-form content aimed at their
// buyer would bring that buyer to them. A recruitment agency can answer, can pay, and still cannot
// be grown this way — its customer is a hiring manager at another company, and no amount of reach
// puts that person in front of the founder. Adam's own words, 2026-09-10: "it's hard for someone
// who runs an aluminium solution company or recruitment business... easier for finance, real
// estate, tailoring, where I can create content that will attract customers to them."
//
// THE TEST, IN ONE LINE: does organic reach land on somebody who can personally decide to buy?
//
// That is true when four things hold together:
//   1. The customer is a PERSON choosing for themselves, not a committee running a tender.
//   2. The purchase is TRUST-FIRST — they are picking a human being, not comparing spec sheets.
//      Content that shows the founder's judgement IS the sales asset, which is the only asset
//      Adam makes.
//   3. The buyer is ALREADY SCROLLING — a national or regional consumer audience, big enough that
//      a reel reaches thousands of them by accident.
//   4. One customer is WORTH ENOUGH that a handful of inbound enquiries pays for the retainer.
//
// It is false — however good the business is — when the buyer is a procurement function, an
// enterprise IT department, or seventeen purchasing managers in the whole country. Reach cannot
// find them, and the content has no job to do.
//
// ⚠ THIS DELIBERATELY CUTS THINGS THE OLD RULE ACCEPTED. `CREDIBILITY_BUSINESS` matched
// `rekryter|recruit|bemanning|headhunt|talent` and the whole `konsult` family. Those are 64 of the
// 310 companies with a filed industry — the second-biggest block in the pool after finance — and
// they are exactly the ones Adam says he cannot grow. A gate that keeps feeding them is a gate
// that fills the calendar with calls that cannot become clients.

/** How well organic content can reach this business's buyer. */
export type OrganicTier = "A" | "B" | "none";

export interface OrganicFit {
  tier: OrganicTier;
  /** One line for a board card: what kind of business this is and why it ranks where it does. */
  reason: string;
}

/**
 * TIER A — the buyer is a private individual making a considered, trust-led purchase.
 *
 * These are the businesses where a single reel can produce a customer: someone watches, believes
 * the person on screen knows more than they do, and books. Real estate, private wealth, bespoke
 * clothing, clinics, law for private matters. Adam's instinct named this list; the data agrees —
 * every replying business he could plausibly grow sits here (Hökerum, Company 80A1,
 * HusmanHagberg, REVENY, Bralivo Psykologer, Hudoteket, Grant & Partners).
 */
const A_INDUSTRIES = new Set([
  "Fastighetsmäklare",
  "Finansbolag, finansiella tjänster",
  "Försäkringar",
  "Advokatbyråer",
  "Konfektion",
  "Kosmetik, parfym och frisörartiklar",
  "Hälsotjänster",
  "Bilar",
  "Arkitekter",
  "Skolor och utbildning",
  "Auktioner",
  "Optik och optisk utrustning",
  "Designers, formgivare",
  "Investmentbanker, Investmentbolag",
]);

/**
 * TIER B — the buyer is an owner-manager, reachable but a narrower audience.
 *
 * A small-business owner does scroll, and does pick their accountant or their builder on the
 * strength of the person. The audience is thinner than tier A and the content has to be sharper,
 * so these rank below — they are worth a connect request, not the first one of the day.
 * Transworld Business Advisors, one of the nine booked calls, is exactly this shape.
 */
const B_INDUSTRIES = new Set([
  "Redovisning, bokföring",
  "Revision",
  "Fastighetsbolag, lokaler",
  "Fastighetsförvaltning",
  "Byggmästare",
  "Uthyrning",
  "Livsmedel",
  "Detaljhandel - annat",
]);

/**
 * NOT GROWABLE — reach cannot find this buyer, or the buyer is not a person.
 *
 * Two separate reasons live here. Most are B2B-only: the customer is a procurement function or an
 * enterprise IT department, and organic content reaches nobody with a budget. `Reklambyråer` and
 * the communication consultancies are here for the other reason — they are competitors, and they
 * sell what Adam sells.
 */
const NO_INDUSTRIES = new Map<string, string>([
  ["Företagsutveckling", "B2B consulting — the buyer is another company's management team"],
  ["Konsulter", "B2B consulting — the buyer is another company's management team"],
  ["Internet - Konsulter, operatörer", "B2B tech consulting — enterprise buyers, no scrolling audience"],
  ["Teknikkonsulter", "B2B engineering — the buyer is a procurement function"],
  ["Datautveckling, systemutveckling, programutveckling", "enterprise software — sold to IT, not to people"],
  ["Datorer - Kringutrustningar", "hardware distribution — spec-and-tender, not trust"],
  ["Datacenters", "infrastructure — a committee buys this, not a person"],
  ["Rekrytering", "recruitment — content grows the candidate side; the paying customer is a hiring manager"],
  ["Kontorstjänster", "office services — procurement buys this on price"],
  ["Reklambyråer", "an agency — a competitor, not a client"],
  ["Informationskonsulter, kommunikationskonsulter", "a communications agency — a competitor"],
  ["Marknadsundersökningar", "research sold to marketing departments"],
  ["Maskinförnödenheter", "industrial supply — the aluminium-solutions case exactly"],
  ["Skogsmaskiner", "industrial machinery — a handful of buyers in the country"],
  ["Ställningar", "scaffolding — sold to contractors on price"],
  ["Metaller, legeringar", "industrial materials — the aluminium-solutions case exactly"],
  ["Trä och byggvaror - grossist", "wholesale — the buyer is a trade counter"],
  ["Flygplan, utrustningar - tillverkning", "industrial manufacturing — no consumer audience"],
  ["Medicinteknisk utrustning", "medical devices — procurement and tender"],
  ["Industridesigners", "industrial design — sold to manufacturers"],
  ["Jordbruk", "agriculture — no reachable buying audience"],
  ["Föreningar", "an association, not a business with customers"],
]);

/**
 * Name and title fallback, for the ~2/3 of the pool with no filed industry yet.
 *
 * ⚠ SWEDISH STEMS ARE NOT OPTIONAL — the same lesson `connect-qualify.ts` learned the hard way
 * when an English-only `capital` rejected "Company C4EF". Every English stem here has
 * its Swedish form beside it.
 */
const A_WORDS =
  /(mäklar|fastighetsmäkl|realtor|kapitalförvalt|förmögenhet|wealth|private bank|privatrådgiv|finansiell rådgiv|försäkringsmäkl|advokat|juridik|jurist|\blaw\b|skräddar|tailor|bespoke|atelier|couture|klinik|clinic|tandläk|tandvård|dental|estetisk|aesthetic|hudvård|\bskin\b|frisör|salong|optiker|akademi|academy|personlig tränare|kiroprakt|naprapat|psykolog|terapeut|arkitekt|inredning|interior|bilhandel|bilfirma|motor group)/i;

/**
 * TIER B by name — the categories that are usually growable but whose NAME alone cannot prove it.
 *
 * ⚠ THIS TIER EXISTS BECAUSE THE FIRST VERSION WAS TOO STRICT. Restricting the fallback to
 * unmistakably consumer-facing words cut the live queue from 29 workable people to 3: two thirds
 * of the pool has no filed industry yet, and "Company 0875" or "Nordika Fastigheter" says
 * nothing a narrow regex can match even though both are exactly the work. A name-stem like
 * `capital` or `invest` genuinely is ambiguous — private wealth advice and a PE fund look
 * identical from outside — so they land here rather than in A: worth a request, ranked below the
 * businesses whose buyer is unmistakably a person. The filed industry overrules this the moment
 * the affordability lookup fills it in.
 */
const B_WORDS =
  /(kapital|capital|invest|\bfond|förvalt|equity|venture|partners|finans|financ|fintech|\bbank|försäkring|insur|fastighet|\bestate|property|redovisning|revisor|revision|bokföring|accounting|byggmästare|byggnads|entreprenad|företagsmäklare|business broker|hotell|restaurang|resebyrå|travel|\bcoach|coaching)/i;

/**
 * ⚠ "COACH" IS NOT A CATEGORY, IT IS A WORD. "Export Coach at Almi" — a state business-development
 * agency — classified as consumer-facing expertise on the strength of it. Coaching sits in tier B
 * now (a business coach really does sell to owner-managers who scroll), and the public innovation
 * bodies that borrow the word are named here so they never reach it.
 */
const NO_WORDS =
  /(rekryter|recruit|bemanning|headhunt|talent acquisition|staffing|reklambyrå|mediabyrå|\bagency\b|byrå för|kommunikationsbyrå|systemutveckl|mjukvar|software|saas|it-konsult|teknikkonsult|industri|tillverkning|manufactur|grossist|wholesale|logistik|logistics|frakt|åkeri|maskin|machinery|aluminium|stål\b|steel|metall|komponent|component|entreprenadmaskin|lantbruk|jordbruk|\balmi\b|inkubator|science park|innovationsrådgiv|export coach|agile coach|scrum|folktandvård|\bkommun\b|landsting|\bregion [A-ZÅÄÖ]|myndighet|riksdag|\bparti\b|förbundet)/i;

/**
 * The `industry` column, which holds TWO different kinds of value.
 *
 * ⚠ THIS EXISTS BECAUSE THE NAME REGEXES MISS THE OBVIOUS. A run of `estetisk klinik` and
 * `hudterapeut` (2026-09-10) returned 38 new people and the classifier could only recognise 17 of
 * them: "Company B8A6 / Owner", "Simply Body & Beauty" and "Pure / Vd" are exactly the
 * business Adam wants and carry not one matchable stem between them. But the engine already knew
 * what it went looking for — `industry` is stamped with the sector group that found them — and
 * LinkedIn's own industry string lands in the same column for anyone sourced with one. Both are
 * evidence the name cannot give.
 *
 * Only `consumer_expertise` is mapped from our own sector keys. `professional_services` is
 * deliberately absent: 122 contacts carry it from when that group searched "executive search" and
 * "management consultancy", and mapping the key would re-admit every recruiter the gate just
 * learned to refuse.
 */
const SOURCED_A = new Set([
  "consumer_expertise",
  // LinkedIn's own strings.
  "financial services", "insurance", "banking", "real estate", "automotive",
  "health, wellness & fitness", "hospital & health care", "medical practice",
  "law practice", "legal services", "cosmetics", "architecture & planning",
  "alternative medicine", "individual & family services",
]);

const SOURCED_B = new Set([
  "accounting", "construction", "retail", "hospitality", "restaurants",
  "leisure, travel & tourism", "design", "education management", "fine art",
]);

const SOURCED_NO = new Map<string, string>([
  ["information technology & services", "enterprise IT — sold to IT departments"],
  ["computer software", "software — sold to companies, not to people"],
  ["management consulting", "B2B consulting — the buyer is another company's management team"],
  ["marketing & advertising", "an agency — a competitor, not a client"],
  ["staffing & recruiting", "recruitment — the paying customer is a hiring manager"],
  ["human resources", "HR services — sold to HR departments"],
  ["government administration", "public sector — no customers to attract"],
  ["machinery", "industrial machinery — a handful of buyers in the country"],
  ["industrial automation", "industrial — no consumer audience"],
  ["logistics & supply chain", "logistics — procurement buys this on price"],
  ["wholesale", "wholesale — the buyer is a trade counter"],
  ["nonprofit organization management", "not a business with customers"],
  ["research", "research sold to institutions"],
]);

/**
 * Classify one contact. `registry.industry` decides when it exists — it is filed, categorical and
 * unambiguous — and the name/title regexes only speak for the contacts that have never been looked
 * up. A NO verdict from either source wins: a false positive costs one of 25 daily profile loads
 * on a business Adam cannot help, which is worse than passing over a name.
 */
export function organicFit(c: {
  company: string | null;
  title: string | null;
  registry?: { industry?: string | null } | null;
  /** The sector group that sourced them, or LinkedIn's own industry string. See SOURCED_* above. */
  industry?: string | null;
}): OrganicFit {
  const industry = c.registry?.industry?.trim() ?? null;
  const text = `${c.company ?? ""} ${c.title ?? ""}`;

  if (industry) {
    const no = NO_INDUSTRIES.get(industry);
    if (no) return { tier: "none", reason: no };
    if (A_INDUSTRIES.has(industry)) return { tier: "A", reason: `${industry} — the customer is a person who chooses on trust` };
    if (B_INDUSTRIES.has(industry)) return { tier: "B", reason: `${industry} — owner-managed buyers, a narrower audience` };
    // A filed industry nobody has ruled on yet. Fall through to the words rather than guessing
    // from a category this file has never seen.
  }

  if (NO_WORDS.test(text)) return { tier: "none", reason: "B2B or industrial — organic reach cannot find this buyer" };
  // A-words read the title too: "Fastighetsmäklare" or "Advokat" as someone's title says what the
  // business is as reliably as the company name does.
  if (A_WORDS.test(text)) return { tier: "A", reason: "consumer-facing expertise — a reel can produce a customer" };
  // ⚠ B-WORDS READ THE COMPANY NAME ONLY. They are ambiguous stems — `partners`, `invest`,
  // `kapital` — and a LinkedIn title is where those words go to mean nothing: "Partner at Megasol
  // Technologies" is a core-banking engineer, "Angel Investor | Board Professional" is a job
  // description, and "Partner and Head of IR at Gårdskapital" belongs to someone whose company
  // field reads "Centerpartiet i Västra Götaland". All three qualified on the title alone.
  if (B_WORDS.test(c.company ?? "")) return { tier: "B", reason: "owner-managed services — reachable, narrower audience" };

  // Last: what the row itself says it is. Weaker than a filed industry and weaker than the name,
  // which is why it is asked last — but far better than giving up on a skin clinic because it is
  // called "Pure".
  const sourced = c.industry?.trim().toLowerCase() ?? null;
  if (sourced) {
    const no = SOURCED_NO.get(sourced);
    if (no) return { tier: "none", reason: no };
    if (SOURCED_A.has(sourced)) return { tier: "A", reason: `${sourced.replace(/_/g, " ")} — the customer is a person who chooses on trust` };
    if (SOURCED_B.has(sourced)) return { tier: "B", reason: `${sourced} — owner-managed buyers, a narrower audience` };
  }

  return {
    tier: "none",
    reason: industry
      ? `${industry} — not a category content can grow`
      : "nothing in the name or title says content could reach their buyer",
  };
}

/** Where a qualified person sits in today's list on deliverability. LOWER IS BETTER. */
export function organicRank(f: OrganicFit): number {
  return f.tier === "A" ? 0 : f.tier === "B" ? 1 : 2;
}
