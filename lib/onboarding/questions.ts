// The Brand Blueprint questionnaire: 14 sections, 75 questions, English + Swedish.
//
// This file is the single source of truth. The public form (/q/[token]) renders it, the generate
// pipeline labels answers with it (questionMap) and the prompts quote it (renderQuestionsForPrompt).
// Built 25 Oct 2026 from the original 45-question Notion list, the 40-question portal set and the
// 14-section structure of Alessandro's SocialBrands questionnaire. Question ids are stable names,
// never numbers, so a question can move between sections without breaking stored answers.
//
// `q_website` is NOT a question any more: the form writes the website into answers.q_website at
// submit so the generate and convert routes keep reading it from the same place.

import type { Lang } from './i18n/types'

export interface LocalizedString {
  sv: string
  en: string
}

export interface Question {
  id: string
  text: LocalizedString
  hint?: LocalizedString
  required?: boolean
}

export interface Section {
  id: string
  title: LocalizedString
  description: LocalizedString
  questions: Question[]
}

export function localize(s: LocalizedString, lang: Lang): string {
  return s[lang] ?? s.en
}

const q = (id: string, en: string, sv: string, hint?: { en: string; sv: string }): Question =>
  hint ? { id, text: { en, sv }, hint } : { id, text: { en, sv } }

export const SECTIONS: Section[] = [
  {
    id: 'role',
    title: { en: 'About You and Your Role', sv: 'Om dig och din roll' },
    description: { en: 'Who you are in the company and how you spend your time.', sv: 'Vem du är i företaget och hur du lägger din tid.' },
    questions: [
      q('role_name', "What's your name, and what role do you hold in the company?", 'Vad heter du, och vilken roll har du i företaget?'),
      q('role_company', 'In one sentence, describe what your company does.', 'Beskriv i en mening vad ditt företag gör.'),
      q('role_path', 'How did you find your way into this industry, and what motivated you to build the business you run today?', 'Hur hamnade du i den här branschen, och vad motiverade dig att bygga det företag du driver idag?'),
      q('role_strengths', 'Which 2 to 3 skills or strengths set you apart most as an entrepreneur?', 'Vilka 2–3 färdigheter eller styrkor utmärker dig mest som entreprenör?'),
      q('role_time', 'How do you currently divide your time (leadership, operations, marketing)?', 'Hur fördelar du din tid idag (ledarskap, drift, marknadsföring)?'),
      q('role_marketing_owner', 'Do you run marketing and sales yourself, or does a team or an agency handle that?', 'Sköter du marknadsföring och försäljning själv, eller gör ett team eller en byrå det?'),
    ],
  },
  {
    id: 'story',
    title: { en: 'Your Story', sv: 'Din berättelse' },
    description: { en: 'The raw material for your brand story. Be specific.', sv: 'Råmaterialet till din varumärkesberättelse. Var konkret.' },
    questions: [
      q('story_journey', 'Tell us about your personal journey. Which key experiences or turning points shaped who you are today and led you here?', 'Berätta om din personliga resa. Vilka avgörande upplevelser eller vändpunkter har format den du är idag och lett dig hit?', { en: 'Be specific. This is the raw material for your brand story.', sv: 'Var konkret. Det här är råmaterialet till din varumärkesberättelse.' }),
      q('story_unknown', "What is something about your background that most people in your industry don't know about you?", 'Vad i din bakgrund känner de flesta i din bransch inte till?'),
      q('story_values', 'Which 3 to 5 core values guide how you run your business and live your life?', 'Vilka 3–5 kärnvärderingar styr hur du driver ditt företag och lever ditt liv?'),
      q('story_personality', 'How would your closest friends or long-term clients describe your personality in 3 to 5 words?', 'Hur skulle dina närmaste vänner eller långvariga kunder beskriva din personlighet med 3–5 ord?'),
      q('story_stand', 'What do you stand for, and what do you stand against, in your industry?', 'Vad står du för, och vad tar du avstånd från, i din bransch?'),
    ],
  },
  {
    id: 'business',
    title: { en: 'Business Model and Offers', sv: 'Affärsmodell och erbjudanden' },
    description: { en: 'How the company makes money today.', sv: 'Hur företaget tjänar pengar idag.' },
    questions: [
      q('biz_model', 'Describe your business model. How does the company make money?', 'Beskriv din affärsmodell. Hur tjänar företaget pengar?'),
      q('biz_offers', 'List every product or service you offer (name, short description, price, payment model).', 'Lista alla produkter eller tjänster ni erbjuder (namn, kort beskrivning, pris, betalningsmodell).'),
      q('biz_margins', 'What are the average margins and profit per product or per customer?', 'Vilka är de genomsnittliga marginalerna och vinsten per produkt eller per kund?'),
      q('biz_bestseller', 'Which offer is your best seller, and which one would you most like to sell more of?', 'Vilket erbjudande säljer bäst, och vilket skulle du helst vilja sälja mer av?'),
      q('biz_revenue', 'What is your current monthly or annual revenue, and how has it developed over the last 12 months?', 'Vad är er nuvarande månads- eller årsomsättning, och hur har den utvecklats de senaste 12 månaderna?'),
      q('biz_team', 'How many people work with you (internal and external), and in which roles?', 'Hur många personer arbetar med dig (internt och externt), och i vilka roller?'),
    ],
  },
  {
    id: 'marketing',
    title: { en: 'Marketing and Sales Today', sv: 'Marknadsföring och försäljning idag' },
    description: { en: 'What is running right now, and what it costs.', sv: 'Vad som är igång just nu, och vad det kostar.' },
    questions: [
      q('mkt_sales_process', 'Describe your current sales process step by step, from first contact to signed customer.', 'Beskriv din nuvarande säljprocess steg för steg, från första kontakt till signerad kund.'),
      q('mkt_ad_spend', 'How much do you currently spend on advertising per month, and on which platforms?', 'Hur mycket lägger ni på annonsering per månad idag, och på vilka plattformar?'),
      q('mkt_metrics', 'Which performance metrics do you track today? (follower growth, engagement, leads per month, close rate, revenue per client, ROAS)', 'Vilka nyckeltal följer ni upp idag? (följartillväxt, engagemang, leads per månad, avslutsfrekvens, intäkt per kund, ROAS)'),
      q('mkt_tools', 'Which tools and software do you use? (CRM, email system, automation, tracking, Ads Manager)', 'Vilka verktyg och program använder ni? (CRM, e-postsystem, automation, spårning, Ads Manager)'),
      q('mkt_systems', 'Which systems or automations are already running? (funnels, email sequences, CRM flows, booking)', 'Vilka system eller automationer är redan igång? (funnels, e-postsekvenser, CRM-flöden, bokning)'),
      q('mkt_worked', 'What has worked best in your marketing so far, and what has been a waste of money?', 'Vad har fungerat bäst i er marknadsföring hittills, och vad har varit bortkastade pengar?'),
    ],
  },
  {
    id: 'goals',
    title: { en: 'Goals and Vision', sv: 'Mål och vision' },
    description: { en: 'Where this is going, in numbers and in life.', sv: 'Vart det här är på väg, i siffror och i livet.' },
    questions: [
      q('goal_why_now', 'What made you reach out to us right now?', 'Vad fick dig att höra av dig till oss just nu?'),
      q('goal_6m', 'What would a successful outcome of our collaboration look like in the next 3 to 6 months?', 'Hur ser ett lyckat resultat av vårt samarbete ut inom de närmaste 3–6 månaderna?'),
      q('goal_12m', 'Which measurable goals do you want to reach in the next 12 months?', 'Vilka mätbara mål vill du nå inom de närmaste 12 månaderna?'),
      q('goal_vision', 'Where do you want the business to be in 3 to 5 years? Describe revenue, team, lifestyle and impact.', 'Var vill du att företaget ska vara om 3–5 år? Beskriv omsättning, team, livsstil och påverkan.'),
      q('goal_legacy', 'What lasting impact do you want to have on your industry or the people you serve?', 'Vilket bestående avtryck vill du göra i din bransch eller för de människor du hjälper?'),
      q('goal_blockers', 'What has stopped you from reaching these goals so far?', 'Vad har hindrat dig från att nå de här målen hittills?'),
    ],
  },
  {
    id: 'challenges',
    title: { en: 'Challenges and Bottlenecks', sv: 'Utmaningar och flaskhalsar' },
    description: { en: 'The problem we are actually here to solve.', sv: 'Problemet vi faktiskt är här för att lösa.' },
    questions: [
      q('chal_bottleneck', 'What is your biggest business challenge or bottleneck right now?', 'Vad är din största affärsutmaning eller flaskhals just nu?'),
      q('chal_tried', 'What have you already tried to solve it, and what happened?', 'Vad har du redan provat för att lösa det, och vad hände?'),
      q('chal_cost', 'If nothing changes in the next 12 months, what does that cost you?', 'Om inget förändras de närmaste 12 månaderna, vad kostar det dig?'),
      q('chal_worry', 'What worries you most about working with an external partner on your brand and marketing?', 'Vad oroar dig mest med att jobba med en extern partner kring ditt varumärke och din marknadsföring?'),
    ],
  },
  {
    id: 'customer',
    title: { en: 'Your Ideal Customer', sv: 'Din idealkund' },
    description: { en: 'Who we are writing for.', sv: 'Vem vi skriver för.' },
    questions: [
      q('icp_who', 'Who is your ideal customer? (age, profession, location, mindset, income level)', 'Vem är din idealkund? (ålder, yrke, plats, mindset, inkomstnivå)'),
      q('icp_pains', 'What are the main problems, pains or frustrations this customer has?', 'Vilka är de största problemen, smärtpunkterna eller frustrationerna den här kunden har?'),
      q('icp_desires', 'Which specific results, desires or transformations are they looking for?', 'Vilka specifika resultat, önskningar eller förändringar söker de?'),
      q('icp_best', 'Who have been your best customers so far? Give 1 or 2 examples including the results they got.', 'Vilka har varit dina bästa kunder hittills? Ge 1–2 exempel inklusive resultaten de fick.'),
      q('icp_found', 'How did those customers originally find you? (ads, organic, referral, event)', 'Hur hittade de kunderna dig från början? (annonser, organiskt, rekommendation, event)'),
      q('icp_bad_fit', "What does a bad-fit customer look like, the kind you'd rather not work with?", 'Hur ser en kund ut som inte passar, den typ du helst inte vill jobba med?'),
    ],
  },
  {
    id: 'objections',
    title: { en: 'Objections and Alternatives', sv: 'Invändningar och alternativ' },
    description: { en: 'Why people hesitate, and why they still buy.', sv: 'Varför folk tvekar, och varför de ändå köper.' },
    questions: [
      q('obj_common', 'What are the most common objections or doubts that come up before someone buys from you?', 'Vilka är de vanligaste invändningarna eller tveksamheterna som dyker upp innan någon köper av dig?'),
      q('obj_alternatives', 'Which alternatives or competitors does your audience usually consider?', 'Vilka alternativ eller konkurrenter brukar din målgrupp överväga?'),
      q('obj_why_you', 'Why do customers choose you over those alternatives, in their words, not yours?', 'Varför väljer kunderna dig framför de alternativen, med deras ord, inte dina?'),
      q('obj_tipping', 'What usually tips a hesitant prospect into saying yes?', 'Vad brukar få en tveksam kund att till slut säga ja?'),
    ],
  },
  {
    id: 'positioning',
    title: { en: 'Positioning and Point of View', sv: 'Positionering och ståndpunkt' },
    description: { en: 'The opinions that make a brand worth following.', sv: 'Åsikterna som gör ett varumärke värt att följa.' },
    questions: [
      q('pos_different', 'What makes your company genuinely different from everyone else offering something similar?', 'Vad gör ditt företag genuint annorlunda jämfört med alla andra som erbjuder något liknande?'),
      q('pos_pov', 'What is your point of view on your industry that most people in your space would disagree with or rarely talk about?', 'Vilken åsikt har du om din bransch som de flesta i den skulle säga emot eller sällan pratar om?'),
      q('pos_myths', 'Which myths or bad advice in your industry do you want to call out?', 'Vilka myter eller dåliga råd i din bransch vill du slå hål på?'),
      q('pos_topic', 'Which topic in your field could you talk about for two hours without any preparation?', 'Vilket ämne inom ditt område skulle du kunna prata om i två timmar utan förberedelse?'),
      q('pos_client_words', 'What do your best clients say about working with you, in their exact words?', 'Vad säger dina bästa kunder om att jobba med dig, med deras exakta ord?'),
    ],
  },
  {
    id: 'brand',
    title: { en: 'Brand Identity', sv: 'Varumärkesidentitet' },
    description: { en: 'How the brand should look, sound and feel.', sv: 'Hur varumärket ska se ut, låta och kännas.' },
    questions: [
      q('brand_guidelines', 'Do you have an existing brand design or brand guidelines? (colours, fonts, tone; describe or upload)', 'Har du en befintlig varumärkesdesign eller grafisk profil? (färger, typsnitt, ton; beskriv eller ladda upp)'),
      q('brand_perception', 'How should your brand be perceived? (premium, approachable, expert, lifestyle, disruptive)', 'Hur ska ditt varumärke uppfattas? (premium, tillgängligt, expert, livsstil, utmanare)'),
      q('brand_voice', 'Describe your brand voice in 3 to 5 adjectives. How do you want to sound when you write or speak?', 'Beskriv din varumärkesröst med 3–5 adjektiv. Hur vill du låta när du skriver eller talar?'),
      q('brand_inspiration', 'Which brands or creators inspire you, and why?', 'Vilka varumärken eller kreatörer inspirerar dig, och varför?'),
      q('brand_avoid', 'Which visual styles, themes or messaging approaches do you want to avoid?', 'Vilka visuella stilar, teman eller budskap vill du undvika?'),
      q('brand_never', 'What should your brand never be associated with, in tone, message or style?', 'Vad ska ditt varumärke aldrig förknippas med, i ton, budskap eller stil?'),
    ],
  },
  {
    id: 'content',
    title: { en: 'Content and Channels', sv: 'Innehåll och kanaler' },
    description: { en: 'What exists, where it lives, and how much time you have.', sv: 'Vad som finns, var det bor, och hur mycket tid du har.' },
    questions: [
      q('content_platforms', 'Which platforms are you active on today, and what are the handles?', 'Vilka plattformar är du aktiv på idag, och vilka är kontonamnen?'),
      q('content_formats', 'Which content formats do you currently produce? (reels, talking-head videos, newsletters, blog posts, podcasts)', 'Vilka innehållsformat producerar ni idag? (reels, talking head-videor, nyhetsbrev, blogginlägg, poddar)'),
      q('content_best_leads', 'Through which channels or content formats do you currently get the best leads?', 'Via vilka kanaler eller innehållsformat får ni de bästa leadsen idag?'),
      q('content_camera', 'How comfortable are you on camera? Have you recorded video before, and in which format? (talking head, screen share, podcast, event)', 'Hur bekväm är du framför kameran? Har du spelat in video tidigare, och i vilket format? (talking head, skärminspelning, podd, event)'),
      q('content_time', 'How much time per week can you realistically dedicate to recording content (video, voice notes, photos)?', 'Hur mycket tid per vecka kan du realistiskt lägga på att spela in innehåll (video, röstmemon, foton)?'),
      q('content_archive', 'Do you already have an archive of content we can use? (videos, podcasts, talks, interviews, photos)', 'Har du redan ett arkiv med innehåll vi kan använda? (videor, poddar, föreläsningar, intervjuer, foton)'),
    ],
  },
  {
    id: 'proof',
    title: { en: 'Proof and Assets', sv: 'Bevis och material' },
    description: { en: 'Everything that makes a stranger trust you.', sv: 'Allt som får en främling att lita på dig.' },
    questions: [
      q('proof_testimonials', 'Do you have customer testimonials, reviews or video case studies? (link or describe them)', 'Har du kundomdömen, recensioner eller videocase? (länka eller beskriv)'),
      q('proof_results', 'Are there measurable results, reports or screenshots that prove what you deliver?', 'Finns det mätbara resultat, rapporter eller skärmdumpar som bevisar vad ni levererar?'),
      q('proof_assets', 'Which marketing assets exist already? (photos, videos, funnels, landing pages, email sequences)', 'Vilket marknadsföringsmaterial finns redan? (foton, videor, funnels, landningssidor, e-postsekvenser)'),
      q('proof_documents', 'Which internal documents should we review? (brand book, ICP, offer docs, pitch decks, scripts)', 'Vilka interna dokument bör vi gå igenom? (brand book, ICP, erbjudandedokument, pitch decks, manus)'),
      q('proof_authority', 'Any press, podcasts, speaking, awards or credentials that build your authority?', 'Finns det press, poddar, föreläsningar, utmärkelser eller meriter som bygger din auktoritet?'),
      q('proof_other', "Is there anything else that helps us judge your brand's credibility?", 'Finns det något annat som hjälper oss att bedöma ditt varumärkes trovärdighet?'),
    ],
  },
  {
    id: 'together',
    title: { en: 'Working Together', sv: 'Samarbetet' },
    description: { en: 'How decisions, feedback and communication will run.', sv: 'Hur beslut, återkoppling och kommunikation kommer att fungera.' },
    questions: [
      q('work_decisions', 'Who makes the final decisions on brand and marketing, and who else needs to be involved?', 'Vem fattar de slutgiltiga besluten kring varumärke och marknadsföring, och vilka fler behöver vara inblandade?'),
      q('work_comms', 'How do you prefer to communicate (WhatsApp, email, calls), and how often do you want updates?', 'Hur föredrar du att kommunicera (WhatsApp, e-post, samtal), och hur ofta vill du ha uppdateringar?'),
      q('work_approval', 'Who approves content before it goes live, and how fast can you realistically turn feedback around?', 'Vem godkänner innehåll innan det publiceras, och hur snabbt kan du realistiskt ge återkoppling?'),
      q('work_history', "Have you worked with an agency or freelancer before? What worked, and what didn't?", 'Har du jobbat med en byrå eller frilansare tidigare? Vad fungerade, och vad fungerade inte?'),
      q('work_invested', 'What have you invested in marketing before, and what did you get for it?', 'Vad har du investerat i marknadsföring tidigare, och vad fick du för det?'),
    ],
  },
  {
    id: 'final',
    title: { en: 'Final Thoughts', sv: 'Till sist' },
    description: { en: 'The things a form never asks.', sv: 'Sakerna ett formulär aldrig frågar om.' },
    questions: [
      q('final_best_decision', 'What would make you say, 12 months from now, that this was the best decision you made for your business?', 'Vad skulle få dig att säga, om 12 månader, att det här var det bästa beslutet du tog för ditt företag?'),
      q('final_nervous', "Is there anything you're nervous about or want to be clear on before we start?", 'Finns det något du är nervös över eller vill ha tydligt innan vi börjar?'),
      q('final_anything', 'Is there anything else we should know to build the best possible brand and content strategy for you?', 'Finns det något annat vi bör veta för att bygga bästa möjliga varumärkes- och innehållsstrategi för dig?'),
      q('final_three_words', 'Which three words do you want people to use when they describe your brand a year from now?', 'Vilka tre ord vill du att folk använder när de beskriver ditt varumärke om ett år?'),
    ],
  },
]

export const ALL_QUESTIONS: Question[] = SECTIONS.flatMap((s) => s.questions)
export const TOTAL_QUESTIONS = ALL_QUESTIONS.length

/**
 * Which questionnaire a link shows (accounts.onboarding_set, migration 0056).
 *   full  = everything above: the client onboarding, sales and delivery included.
 *   brand = only what the brand foundation and brand assets need (Emil, 29 Oct 2026): story,
 *           offer, audience, positioning, look and voice, channels, proof. No margins, revenue,
 *           team, ad spend, bottlenecks or "working with us".
 */
export type QuestionSet = 'full' | 'brand'

const BRAND_SET = new Set([
  'role_name', 'role_company', 'role_path', 'role_strengths',
  'story_journey', 'story_unknown', 'story_values', 'story_personality', 'story_stand',
  'biz_model', 'biz_offers', 'biz_bestseller',
  'goal_vision', 'goal_legacy',
  'icp_who', 'icp_pains', 'icp_desires', 'icp_best',
  'obj_common', 'obj_alternatives', 'obj_why_you',
  'pos_different', 'pos_pov', 'pos_myths', 'pos_topic', 'pos_client_words',
  'brand_guidelines', 'brand_perception', 'brand_voice', 'brand_inspiration', 'brand_avoid', 'brand_never',
  'content_platforms', 'content_formats', 'content_camera', 'content_archive',
  'proof_testimonials', 'proof_results', 'proof_authority',
  'final_anything', 'final_three_words',
])

export function asQuestionSet(v: unknown): QuestionSet {
  return v === 'brand' ? 'brand' : 'full'
}

/** The sections a link shows, empty sections dropped. */
export function sectionsFor(set: QuestionSet, skip?: Iterable<string>): Section[] {
  // `skip` = questions this person already answered before the sale (accounts.onboarding_prefill).
  const gone = new Set(skip ?? [])
  if (set === 'full' && gone.size === 0) return SECTIONS
  return SECTIONS.map((s) => ({ ...s, questions: s.questions.filter((q) => (set === 'full' || BRAND_SET.has(q.id)) && !gone.has(q.id)) }))
    .filter((s) => s.questions.length > 0)
}

// Global question number map — sequential across all sections (1-based)
export const QUESTION_NUMBER: Map<string, number> = new Map(
  ALL_QUESTIONS.map((q, i) => [q.id, i + 1])
)

/** Answer keys that are not questions: whole-questionnaire voice recordings, in order. */
export const RECORDING_KEY_PREFIX = 'recording_'
export function isRecordingKey(id: string): boolean {
  return id.startsWith(RECORDING_KEY_PREFIX)
}

/**
 * Flat plain-text render of a questionnaire's questions for use inside Claude prompts, numbered the
 * way the client saw them (a brand link shows 41, the full one all of them).
 * Emitted in the requested language; falls back to English.
 */
export function renderQuestionsForPrompt(lang: Lang, set: QuestionSet = 'full', skip?: Iterable<string>): string {
  const parts: string[] = []
  let idx = 1
  for (const section of sectionsFor(set, skip)) {
    parts.push(localize(section.title, lang))
    for (const q of section.questions) {
      parts.push(`${idx}. ${localize(q.text, lang)}`)
      idx += 1
    }
    parts.push('')
  }
  return parts.join('\n').trimEnd()
}
