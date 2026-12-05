import { runClaude, extractJson, JSON_CONTRACT } from "./claude";
import { messageContext } from "./templates";
import type { EnrichedLead } from "./enrich";
import type { Lead } from "./supabase";

export interface BannerCopy {
  headline: string;           // line 1 — the setup, shown in white
  accent: string;             // line 2 — the short payoff phrase, shown in brand blue
  subline: string;            // one supporting line
}

export interface GeneratedAssets {
  // The DM language. Decided by the prospect's profile LOCATION — a Swede gets a Swedish DM even
  // if they post in English, because the DM is a personal message to a person in a place.
  // This is the field that writes leads.language (message-template.ts, /api/message/language).
  language: "sv" | "en";
  // The BANNER + profile-rewrite language. Decided by the language they actually WRITE IN, because
  // the banner sits on their public profile in front of their own audience — it has to match the
  // feed it lives in. Diverges from `language` for the common case of a Swede posting in English.
  banner_language: "sv" | "en";
  profile_headline: string;   // improved LinkedIn headline (in banner_language)
  profile_about: string;      // improved About section (in banner_language)
  banner: BannerCopy;
}

// Distilled from Adam's 4 reference banners (Brand Marketing/Outreach & Sales/LinkedIn examples).
// The winning pattern: tight headline → short accented payoff (period) → one value/proof line.
const BANNER_EXAMPLES = `headline "Attention that" | accent "converts." | subline "We build brands that attract the right people"
headline "A social media machine" | accent "built for you." | subline "Proven systems to grow a profitable audience"
headline "Get your brand cited in" | accent "ChatGPT, Gemini & Claude." | subline "Analytics and actions for brands to dominate AI search"
headline "Personal branding that" | accent "moves the needle." | subline "Build an audience that compounds — online and offline"
headline "Build your authentic personal brand" | accent "inbound leads in 1 hour/week." | subline "Trusted by Tom Marsh · 18k YouTube subscribers"`;

// A Swedish location, written the way LinkedIn writes it. countryCode is the reliable signal; the
// text check only covers profiles where Apify returned a location string but no country code
// ("Lessebo, Kronobergs län, Sverige", "Greater Stockholm Metropolitan Area").
const SV_LOCATION =
  /\b(sverige|sweden|stockholm|göteborg|gothenburg|malmö|malmo|uppsala|linköping|linkoping|västerås|vasteras|örebro|orebro|helsingborg|jönköping|jonkoping|norrköping|norrkoping|lund|umeå|umea|gävle|gavle|borås|boras|södertälje|sodertalje|eskilstuna|halmstad|växjö|vaxjo|karlstad|sundsvall|östersund|ostersund|luleå|lulea|kalmar|falun|skåne|skane|nordic region)\b/i;

/**
 * THE MESSAGE LANGUAGE RULE. Two outcomes, no others:
 *   located in Sweden → Swedish
 *   located anywhere else → English
 *
 * This governs the first DM, both DM follow-ups and all eight post-Loom follow-ups. Messages are
 * never written in a third language, and never inherited from what the prospect posts in.
 *
 * The prospect's PROFILE LOCATION decides it — it's on every LinkedIn profile
 * ("Lessebo, Kronobergs län, Sverige") and it's what Adam reads when he decides himself.
 *
 * This replaced "detect the language from their posts": a Swede who writes a few posts in English
 * (very common — half of Swedish founders post in English for reach) was getting an English banner
 * and an English DM, which Adam then had to flip by hand on every lead. Location is stable, posts
 * are not.
 *
 * Returns null only when the profile carries NO location at all (e.g. screenshot-imported leads that
 * were never enriched) — then, and only then, the caller falls back to post-language detection.
 */
export function languageFromLocation(e: Pick<EnrichedLead, "countryCode" | "locationText">): "sv" | "en" | null {
  const cc = e.countryCode?.trim().toUpperCase();
  if (cc) return cc === "SE" ? "sv" : "en";
  const text = e.locationText?.trim();
  if (!text) return null;
  return SV_LOCATION.test(text) ? "sv" : "en";
}

/**
 * The market this campaign sells into — the DM language used when a lead gives us NOTHING to go on.
 *
 * This used to be a hardcoded "en", and that was wrong: Adam's list is his own Swedish LinkedIn
 * network, so "no signal" is overwhelmingly a Swede, not a foreigner. 90 leads were flagged English
 * purely by that default. English now has to be EARNED — by a non-Swedish location, or failing that
 * by the prospect writing in English.
 */
export const MARKET_LANGUAGE: "sv" | "en" = process.env.OUTREACH_MARKET_LANGUAGE === "en" ? "en" : "sv";

/**
 * The DM language for one lead, recomputed from scratch every time.
 *
 * Location decides, alone, whenever we have it. With no location at all we fall back to the market
 * default — NOT to what they post in. That fallback was tried and reverted: post language flipped
 * Swedes with no country code (Vilgot Tully, Bo Gran, Jonas Thorn — all correctly on Swedish) to
 * English purely because they post in English for reach, which is the very mistake this whole rule
 * exists to prevent. (As of 2026-08-16 the banner follows the same rule — see generateAssets.)
 *
 * Deliberately does NOT read lead.language — a flag written before enrichment must never outlive
 * the location that arrived afterwards. Callers honour lead.language only when language_locked.
 */
export function dmLanguageFor(e: Pick<EnrichedLead, "countryCode" | "locationText">): "sv" | "en" {
  return languageFromLocation(e) ?? MARKET_LANGUAGE;
}

// Function words are the reliable tell — topic vocabulary is shared (a Swedish post about "content
// marketing ROI" is still Swedish), but nobody writes Swedish without "och/att/för/är".
const SV_WORDS =
  /\b(och|att|för|är|med|den|det|som|inte|vi|vår|våra|ni|er|era|jag|du|din|dina|de|dem|har|hade|kan|ska|skulle|på|till|från|men|eller|när|hur|vad|varför|där|här|man|mycket|bara|också|över|efter|innan|utan|genom|mellan|hos|åt|sig|sin|sitt|mer|mest|alla|några|varje|hela|nya|nytt|om|av|ett|en)\b/gi;
const EN_WORDS =
  /\b(the|and|to|of|for|with|that|this|you|your|we|our|is|are|was|were|have|has|had|will|can|should|from|but|or|when|how|what|why|there|here|they|their|them|more|most|all|some|every|new|about|into|through|between|it|a|an|on|at|be)\b/gi;

/**
 * The language the prospect actually WRITES in — read from their own text: post samples first,
 * then their About, company description and headline.
 *
 * TIE-BREAKER ONLY (since 2026-08-16). Location outranks this for the banner, the profile rewrite
 * and the DM alike; this is consulted solely when the profile carries NO location. It used to drive
 * the banner outright — "a Swede who posts in English gets an English banner to match their feed" —
 * but half of Swedish founders post in English for reach, so that rule put an English banner on
 * nearly every Swedish prospect and Adam re-flipped them by hand.
 *
 * Returns null when there simply isn't enough of their writing to judge.
 */
export function languageFromPosts(
  e: Pick<EnrichedLead, "recentPostSamples" | "about" | "companyDescription" | "headline">
): "sv" | "en" | null {
  const samples = (e.recentPostSamples ?? []).filter(Boolean);
  const text = [...samples, e.about ?? "", e.companyDescription ?? "", e.headline ?? ""]
    .join("\n")
    .trim();
  // Need either a couple of real posts or a decent block of their prose. A lone headline
  // ("CEO | Founder") is language-neutral noise and must not decide anything.
  if (samples.length < 2 && text.length < 200) return null;

  const sv = (text.match(SV_WORDS) ?? []).length + (text.match(/[åäöÅÄÖ]/g) ?? []).length * 0.5;
  const en = (text.match(EN_WORDS) ?? []).length;
  if (sv + en < 8) return null;          // too few function words to be a signal
  if (sv >= en * 1.2) return "sv";
  if (en >= sv * 1.2) return "en";
  return null;                           // genuinely mixed — let location decide
}

/**
 * The language they PUBLISH in, from their posts and nothing else.
 *
 * ⚠ DELIBERATELY NARROWER THAN languageFromPosts(). That one blends posts with about/headline/
 * company description — which for a Swede publishing in English comes out Swedish, because their
 * About and their employer's boilerplate are Swedish. The banner does not sit next to their About;
 * it sits at the top of a feed of their posts, read by the audience those posts attracted. Axel
 * Sam and Grant Ljung both post in English and both got a Swedish banner, which is what this
 * fixes.
 *
 * Same 1.2x majority rule and the same refusal to guess: fewer than two posts, or a genuinely
 * mixed feed, returns null and lets location decide. That is what keeps this from flip-flopping
 * on one English product announcement — the failure that made post-language a tie-breaker in the
 * first place.
 */
export function languageFromPostsOnly(
  e: Pick<EnrichedLead, "recentPostSamples">
): "sv" | "en" | null {
  const samples = (e.recentPostSamples ?? []).filter(Boolean);
  if (samples.length < 2) return null;
  const text = samples.join("\n").trim();
  if (text.length < 120) return null;

  const sv = (text.match(SV_WORDS) ?? []).length + (text.match(/[åäöÅÄÖ]/g) ?? []).length * 0.5;
  const en = (text.match(EN_WORDS) ?? []).length;
  if (sv + en < 8) return null;
  if (sv >= en * 1.2) return "sv";
  if (en >= sv * 1.2) return "en";
  return null;
}

/** Words in a string, ignoring punctuation. */
function words(s: string): string[] {
  return (s || "").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
}

/**
 * A banner carries ONE claim. The model reliably over-explains — it writes a subline that says the
 * headline again in longer words, or crams a second value prop in. Both make the banner read as an
 * ad instead of a statement, so the subline is dropped rather than shortened: a two-line banner is
 * better than a cluttered one.
 */
export function enforceBannerLimits(b: BannerCopy): BannerCopy {
  const subline = (b.subline ?? "").trim();
  if (!subline) return { ...b, subline: "" };

  const sub = words(subline);
  // Too long to read at a glance on a 1584×396 banner.
  if (sub.length > 12) return { ...b, subline: "" };

  // Restates the headline: most of its content words are already up top.
  const top = new Set(words(`${b.headline} ${b.accent}`));
  const content = sub.filter((w) => w.length > 3);
  if (content.length) {
    const overlap = content.filter((w) => top.has(w)).length / content.length;
    if (overlap >= 0.6) return { ...b, subline: "" };
  }
  return { ...b, subline };
}

/** Generate the profile rewrite + banner copy for one accepted, scored lead. */
export async function generateAssets(lead: Lead, e: EnrichedLead, scoreReason: string): Promise<GeneratedAssets> {
  // ONE language per lead, decided in code — the model is told, never asked. It drifts to English on
  // every Swede otherwise, and that drift was what Adam had to undo by hand on every lead.
  //
  // LOCATION decides everything: banner, profile rewrite AND DM. Reversed 2026-08-16.
  // The banner used to follow what they WRITE in (posts first), on the theory that it sits in their
  // feed in front of their own audience. In practice that shipped English banners to nearly every
  // Swedish prospect: roughly half of Swedish founders post in English for reach, and a 3-post
  // sample is a coin flip — Grant Hale (Stockholm, MONDO) got an English banner off two English
  // product posts while his third post was Swedish. Adam was hand-flipping the toggle on most leads,
  // which is the exact cost this detection existed to remove. Location is stable; posting is not.
  //
  // Post language is now only a TIE-BREAKER for leads carrying no location at all.
  const written = languageFromPosts(e);
  const located = languageFromLocation(e);
  // lead.banner_language is Adam's manual override from the Send card — it beats detection.
  // Ends at MARKET_LANGUAGE, not "en" — a lead with no location and no readable posts is far more
  // likely to be another Swede from Adam's own network than a foreigner, and defaulting to English
  // is precisely how the screenshot-imported leads all came out English.
  // ⚠ WHAT THEY POST DECIDES THE BANNER — location only fills in for people who post nothing.
  //
  // Reversed back on 2026-09-05, on Adam's call: "his posts is in english which means that the
  // banner should be in english." It had been location-first since 2026-08-16 because post
  // detection flip-flopped on a single English product post — but the fix for that is a
  // CONFIDENCE rule, not throwing the signal away. languageFromPostsOnly needs two posts and a
  // clear 1.2x majority before it commits, and returns null on a mixed feed, so location still
  // catches everyone it was protecting.
  const published = languageFromPostsOnly(e);
  const bannerLanguage: "sv" | "en" =
    lead.banner_language ?? published ?? located ?? written ?? lead.language ?? MARKET_LANGUAGE;
  // The DM rule: located in Sweden → Swedish, located anywhere else → English. See dmLanguageFor
  // for what happens when the profile carries no location at all. `lead.language` is honoured only
  // when Adam has explicitly toggled it (language_locked) — otherwise a stale flag written before
  // enrichment would outlive the location that has since arrived, which is the bug that sent 22
  // Stockholm/Gothenburg/Malmö prospects an English DM.
  const dmLanguage: "sv" | "en" = lead.language_locked ? (lead.language ?? MARKET_LANGUAGE) : dmLanguageFor(e);
  const bannerName = bannerLanguage === "sv" ? "SWEDISH" : "ENGLISH";
  const samples = e.recentPostSamples.filter(Boolean);
  const postBlock = samples.length
    ? samples.map((s, i) => `post ${i + 1}: ${s}`).join("\n")
    : "(no posts found)";

  const prompt = `Generate value-first outreach assets for a LinkedIn prospect Adam just connected with.
Adam sells done-for-you organic social media marketing to high-margin, trust-sold businesses.
The pitch is value-first: point out their LinkedIn presence/packaging is underperforming and offer
a free improved banner. Be warm, specific, NOT salesy.

## LANGUAGE — IMPORTANT
Write profile_headline, profile_about, and the banner ALL in ${bannerName}. This is already decided
(from ${published ? "the language they PUBLISH in — their own posts" : located ? `where this prospect is based: "${e.locationText ?? e.countryCode}"` : written ? "the language they write in — their profile carries no location" : "Adam's default market — this prospect has neither a location nor a readable writing sample"}) and is NOT negotiable — do not switch
language for any reason, no matter what language their posts or About section below are written in.
(The first DM is a fixed template filled in elsewhere — you do NOT write it and must not mention it.)

## Prospect's recent posts
${postBlock}

## Voice, templates & positioning (match this voice; adapt, don't copy verbatim)
${messageContext()}

## Prospect
name: ${lead.full_name}
headline: ${e.headline ?? lead.headline ?? "?"}
company: ${e.currentCompany ?? lead.company ?? "?"} | industry: ${e.companyIndustries.join(", ") || "?"}
about: ${(e.about ?? "").slice(0, 500)}
posting: ${e.postCount} posts, most recent ${e.mostRecentPostDaysAgo ?? "?"} days ago
has_banner: ${e.hasBanner} | followers: ${e.followerCount ?? "?"}
why_good_fit: ${scoreReason}

Produce:
1. profile_headline: an improved LinkedIn headline for THEM (their business, their ICP).
2. profile_about: an improved About section for THEM (3–5 short sentences).
3. banner: copy for a clean, premium LinkedIn banner for THEIR business, in this house style —
   one bold two-line statement (a setup line + a short punchy payoff phrase) plus one supporting line.
   No name, no bullets, no CTA. Match the caliber and rhythm of these reference banners (style only,
   never copy the words):
${BANNER_EXAMPLES}
   - headline: the setup line (white). HARD LIMIT 5 words.
   - accent: the payoff phrase that completes the headline (shown in brand blue). HARD LIMIT 4 words.
     End it with a period.
   - subline: ONE supporting line, HARD LIMIT 9 words. It must add information the headline does not
     already carry — a concrete outcome, a number, a proof point. If you cannot say something NEW in
     nine words, return an empty string. An empty subline is a correct answer, not a failure.
   ONE claim per banner. No lists, no second value prop, no "and", no CTA, no company name.
   Make it specific to their business/ICP; keep it punchy and premium.

Return JSON: { "profile_headline": "...", "profile_about": "...",
"banner": { "headline": "...", "accent": "...", "subline": "..." } }${JSON_CONTRACT}`;

  const result = await runClaude({ prompt, noMcp: true });
  const parsed = extractJson<Omit<GeneratedAssets, "language" | "banner_language">>(result);
  return {
    ...parsed,
    banner: enforceBannerLimits(parsed.banner ?? { headline: "", accent: "", subline: "" }),
    language: dmLanguage,
    banner_language: bannerLanguage,
  };
}
