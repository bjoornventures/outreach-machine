// From "yes" to the onboarding call: the terms sheet, the agreement made from it, the review
// Adam does before anything reaches the client, and the steps the client walks in their portal.
//
// THE ONE RULE: the agreement, the invoices and the portal steps are all DERIVED from `terms`.
// Nobody types a price into an agreement. A wrong number is fixed in one place, and fixing it
// withdraws every approval that covered it (approvals store the hash of what they approved).
//
// Order for the client (16 Nov 2026, as Alessandro runs it: agreement, questionnaire, payment,
// material, onboarding call):
//   1 details → 2 sign → 3 questions → 4 pay → 5 upload → 6 book the onboarding call (one hour).
// The questions never hold up the payment: both open the moment the agreement is signed.
// Details come first because both the agreement and a legal Swedish invoice need the buyer's
// company name, organisation number and address.

import { createHash } from "node:crypto";
import { db } from "@/lib/db";

export interface TermSource { quote: string; at?: string; call?: string }

export interface Terms {
  /** What Adam is paid for the period, excluding VAT, in whole currency units. */
  feeExVat: number;
  currency: "SEK" | "USD" | "EUR";
  /** 25 for a Swedish company buyer; 0 outside Sweden (reverse charge / export). */
  vatPct: number;
  /** How many equal instalments the fee is split into. */
  instalments: number;
  periodDays: number;
  /** yyyy-mm-dd */
  startDate: string;
  commissionPct: number;
  /** What the percentage is taken on, in plain words. */
  commissionBase: string;
  /** When and how it is counted and invoiced. */
  commissionWhen: string;
  scope: string[];
  outOfScope: string[];
  clientDuties: string[];
  adamDuties: string[];
  revisionRounds: number;
  responseHours: number;
  paymentDays: number;
  /** Anything agreed on the call that fits nowhere else. Printed under "Övrigt". */
  other: string[];
  /** Field name → the line from the call it rests on. Shown to Adam in the review, never printed. */
  sources: Record<string, TermSource>;
  /** True while a call that can change the terms is still ahead (Tage: 17 Nov). Blocks approval. */
  preliminary: boolean;
}

export interface ClientDetails {
  company: string;
  orgNo: string;
  address: string;
  postcode: string;
  city: string;
  vatRegistered: boolean;
  invoiceEmail: string;
  signerName: string;
}

export interface OnboardingInvoice {
  n: number;
  amountExVat: number;
  vat: number;
  total: number;
  dueOn: string;
  status: "planned" | "draft" | "open" | "paid";
  stripeId?: string | null;
  number?: string | null;
  hostedUrl?: string | null;
  pdfUrl?: string | null;
  paidAt?: string | null;
  paidVia?: "card" | "bank" | null;
}

export interface OnboardingRow {
  account_id: string;
  terms: Partial<Terms>;
  approvals: Record<string, { at: string; hash: string }>;
  message: string | null;
  sent_at: string | null;
  details: ClientDetails | null;
  details_at: string | null;
  agreement_html: string | null;
  agreement_hash: string | null;
  signed_at: string | null;
  signature: { name: string; at: string; ip: string | null; ua: string | null; hash: string; via?: "esignatures"; contractId?: string; pdfPath?: string | null } | null;
  /** The eSignatures contract waiting for the client's signature (lib/esignatures.ts). Null until they press Sign. */
  esign: EsignState | null;
  invoices: OnboardingInvoice[];
  /** The one Stripe customer this client's invoices sit on (lib/stripe-invoices.ts). */
  stripe_customer_id?: string | null;
  uploads_done_at: string | null;
  call_booked_at: string | null;
  call_booking: Record<string, unknown> | null;
  /** Read from the account, not stored here: the questionnaire link and whether it is answered. */
  questions_token?: string | null;
  questions_submitted_at?: string | null;
  questions_prefill?: Record<string, string>;
}

export interface EsignState {
  contractId: string;
  templateId: string;
  signUrl: string;
  /** SHA-256 of the agreement HTML it was made from: a change in terms or details makes a new contract. */
  hash: string;
  /** The agreement page as it was when the contract was made. Becomes agreement_html when it is signed. */
  html: string;
  startedAt: string;
}

export interface Party { name: string; firstName: string; email: string | null; language: "sv" | "en" }

/** The seller. One place, so the agreement, the invoice footer and the portal never disagree. */
export const SELLER = {
  company: "Bjoorn Ventures",
  person: "Adam Bjöörn",
  form: "enskild firma",
  vatNo: process.env.SELLER_VAT_NO || "SE010326107901",
  address: process.env.SELLER_ADDRESS || "Basunvägen 33, Kungsbacka",
  email: "you@yourbrand.example",
  /** Printed only when Adam has confirmed the approval at Skatteverket. Never assumed. */
  fSkatt: process.env.SELLER_F_SKATT === "1",
  bank: process.env.SELLER_BANK_LINE || "",
};

export const REVIEW_PARTS = ["terms", "agreement", "invoices", "payment", "portal", "message"] as const;
export type ReviewPart = (typeof REVIEW_PARTS)[number];

/** The one-hour onboarding call: answers gone through, logins and accounts set up, recording days set. */
export const ONBOARDING_CALL_LINK = process.env.NEXT_PUBLIC_CALCOM_ONBOARDING_LINK || "bjoornventures/onboarding";
/** Days from a finished onboarding to the first content. Printed in the agreement and the portal. */
export const FIRST_CONTENT_DAYS = 7;
/** The Cal.com event type behind ONBOARDING_CALL_LINK: bookings on it are how we know step 6 is done. */
export const ONBOARDING_EVENT_TYPE_ID = Number(process.env.CALCOM_ONBOARDING_EVENT_TYPE_ID || 7926358);

/**
 * Step 6 without anyone pressing "I have booked": ask Cal.com whether they have a booking on the
 * onboarding call, and record it. The page hears a finished booking from the embedded calendar
 * too; this covers a booking made on another device or a message the page missed.
 */
export async function syncOnboardingBooking(row: OnboardingRow, party: Party): Promise<boolean> {
  if (row.call_booked_at || !row.sent_at) return false;
  try {
    const { findOnboardingBooking } = await import("@/lib/account-calls");
    const b = await findOnboardingBooking(ONBOARDING_EVENT_TYPE_ID, [party.email, row.details?.invoiceEmail], party.name, row.sent_at);
    if (!b) return false;
    await patchOnboarding(row.account_id, { call_booked_at: new Date().toISOString(), call_booking: { ...b, source: "cal.com" } });
    return true;
  } catch (e) {
    console.error("onboarding booking check:", (e as Error).message);
    return false;
  }
}

export const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

const esc = (s: unknown) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Whole amounts print without decimals ("79 000 kr"); anything else keeps its öre ("6 583,25 kr"), so a sum the client adds up is right. */
export const money = (n: number, currency = "SEK") => {
  const whole = Math.abs(n - Math.round(n)) < 0.005;
  const s = whole ? Math.round(n).toLocaleString("sv-SE") : n.toLocaleString("sv-SE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${s.replace(/ /g, " ")} ${currency === "SEK" ? "kr" : currency}`;
};

const longDate = (iso: string, lang: "sv" | "en" = "sv") =>
  new Date(iso + "T12:00:00Z").toLocaleDateString(lang === "sv" ? "sv-SE" : "en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

const addDays = (iso: string, days: number) => {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** What is still missing before the terms can be approved. Empty = complete. */
export function termsGaps(t: Partial<Terms>): string[] {
  const gaps: string[] = [];
  if (!t.feeExVat || t.feeExVat <= 0) gaps.push("the fee");
  if (!t.instalments || t.instalments < 1) gaps.push("the number of instalments");
  if (!t.periodDays) gaps.push("the period");
  if (!t.startDate || !/^\d{4}-\d{2}-\d{2}$/.test(t.startDate)) gaps.push("the start date");
  if (t.vatPct == null) gaps.push("the VAT rate");
  if (t.commissionPct == null) gaps.push("the commission");
  if ((t.commissionPct ?? 0) > 0 && !t.commissionBase?.trim()) gaps.push("what the commission is taken on");
  if ((t.commissionPct ?? 0) > 0 && !t.commissionWhen?.trim()) gaps.push("when the commission is counted and invoiced");
  if (!t.scope?.length) gaps.push("the scope");
  if (!t.clientDuties?.length) gaps.push("what the client does");
  // Without it the agreement prints "Leverantören åtar sig att:" over an empty list and the portal an empty "Det jag gör".
  if (!t.adamDuties?.length) gaps.push("what you commit to");
  if (t.preliminary) gaps.push("the terms are marked preliminary (a call that can change them is still ahead)");
  return gaps;
}

/**
 * The instalment plan the terms imply. Invoice 1 at signing, the rest every 30 days. The period runs from the
 * day the client signs (Adam, 20 Nov 2026), so once signed the plan counts from that date (`from`); before
 * that, terms.startDate is only the expected signing day.
 */
export function planInvoices(t: Partial<Terms>, from?: string): OnboardingInvoice[] {
  const start = from ?? t.startDate;
  if (!t.feeExVat || !t.instalments || !start) return [];
  // Whole kronor per instalment, the remainder on the last one, so the instalments always add up to the fee
  // (24 Nov 2026: 79 000 in three was printed as 3 × 26 333 = 78 999 in the agreement and on the invoices).
  const count = t.instalments;
  const each = Math.floor(t.feeExVat / count);
  const cents = (x: number) => Math.round(x * 100) / 100;
  return Array.from({ length: count }, (_, i) => {
    const amountExVat = i === count - 1 ? cents(t.feeExVat! - each * (count - 1)) : each;
    const vat = Math.round(amountExVat * (t.vatPct ?? 0)) / 100;
    return { n: i + 1, amountExVat, vat, total: cents(amountExVat + vat), dueOn: addDays(start, i * 30), status: "planned" as const };
  });
}

/**
 * The agreement, in Swedish, as one self-contained HTML document. Deterministic: the same terms
 * and details always give the same bytes, so its hash is what a signature binds to.
 *
 * ⚠ This is Adam's template, not legal advice. It has not been read by a lawyer yet; the review
 * screen says so until SELLER agreement review is recorded.
 */
/** The agreement's numbered sections as [heading, HTML body]. One source for the page and for eSignatures. */
export function agreementSections(t: Partial<Terms>, details: ClientDetails | null): [string, string][] {
  const cur = t.currency ?? "SEK";
  const plan = planInvoices(t);
  const buyer = details
    ? `${esc(details.company)}, org.nr ${esc(details.orgNo)}, ${esc(details.address)}, ${esc(details.postcode)} ${esc(details.city)}`
    : `<span class="fill">Företagets namn, organisationsnummer och adress saknas: fyll i och spara ”Dina uppgifter” i steg 1</span>`;
  const li = (xs?: string[]) => (xs ?? []).map((x) => `<li>${esc(x)}</li>`).join("");
  const days = t.paymentDays ?? 10;
  const vatLine = (t.vatPct ?? 0) > 0
    ? `Moms (${t.vatPct} %) tillkommer på samtliga belopp.`
    : `Svensk moms debiteras inte.`;

  const sections: [string, string][] = [
    ["Parter", `<p>Detta samarbetsavtal (”Avtalet”) har ingåtts mellan:</p>
      <p><b>${esc(SELLER.company)}</b>, ${esc(SELLER.person)}, ${esc(SELLER.form)}, momsregistreringsnummer ${esc(SELLER.vatNo)}, ${esc(SELLER.address)} (”Leverantören”), och</p>
      <p><b>${buyer}</b> (”Kunden”).</p>
      <p>Leverantören och Kunden benämns nedan gemensamt ”Parterna” och var för sig ”Part”. Kunden ingår Avtalet i egenskap av näringsidkare. Konsumentskyddande lagstiftning, däribland ångerrätten enligt distansavtalslagen, är därför inte tillämplig.</p>`],
    ["Uppdraget", `<p>Leverantören åtar sig att under Avtalsperioden utföra följande (”Uppdraget”):</p><ul>${li(t.scope)}</ul>
      <p>Leverantören ska utföra Uppdraget fackmannamässigt och med den omsorg som kan förväntas av en professionell leverantör av motsvarande tjänster.</p>`],
    ...((t.outOfScope?.length ? [["Avgränsningar", `<p>Följande ingår inte i Uppdraget. Parterna kan avtala om dessa tjänster efter Avtalsperiodens slut:</p><ul>${li(t.outOfScope)}</ul>`]] : []) as [string, string][]),
    ["Avtalsperiod", `<p>Avtalet träder i kraft den dag Kunden undertecknar det och gäller i ${t.periodDays ?? "–"} dagar från och med den dagen (”Avtalsperioden”).</p>
      <p>Avtalet är tidsbegränsat och upphör vid Avtalsperiodens slut utan föregående uppsägning. Det kan inte sägas upp i förtid annat än enligt punkten ”Förtida upphörande”.</p>
      <p>Senast fjorton (14) dagar före Avtalsperiodens slut utvärderar Parterna gemensamt resultatet och tar ställning till en eventuell fortsättning. En fortsättning förutsätter ett nytt skriftligt avtal.</p>`],
    ["Arvode och betalning", `<p>För Uppdraget betalar Kunden ett fast arvode om <b>${money(t.feeExVat ?? 0, cur)}</b> exklusive mervärdesskatt (moms) för hela Avtalsperioden. Arvodet betalas i ${t.instalments ?? "–"} delbetalningar och faktureras enligt följande:</p>
      <table>${plan.map((p) => `<tr><td>Delbetalning ${p.n}</td><td>${money(p.amountExVat, cur)} exkl. moms</td><td>${p.n === 1 ? "faktureras vid undertecknandet" : `faktureras ${(p.n - 1) * 30} dagar efter undertecknandet`}</td></tr>`).join("")}</table>
      <p>${vatLine} Betalningsvillkoret är ${days} dagar netto från fakturadatum. Arbetet påbörjas när den första delbetalningen har kommit Leverantören till handa.</p>
      <p>Vid försenad betalning utgår dröjsmålsränta enligt räntelagen (1975:635) samt ersättning enligt lagen (1981:739) om ersättning för inkassokostnader m.m. Är en betalning mer än ${days} dagar försenad har Leverantören rätt att avbryta arbetet till dess att full betalning har skett. Avtalsperioden förlängs inte på grund av ett sådant avbrott.</p>
      <p>Arvodet avser tjänster som inte kan återlämnas när de har utförts. Erlagt arvode återbetalas därför inte, utom i den mån Leverantören väsentligt har brutit mot Avtalet. Kunden förbinder sig att inte bestrida korrekt debiterade betalningar hos kortutgivare eller bank.</p>`],
    ...(((t.commissionPct ?? 0) > 0 ? [["Provision", `<p>Utöver det fasta arvodet har Leverantören rätt till provision om <b>${t.commissionPct} %</b> på ${esc(t.commissionBase)}.</p><p>${esc(t.commissionWhen)}</p>
      <p>Kunden ger Leverantören läsbehörighet till de system där försäljningen redovisas, så att provisionen kan stämmas av. Återbetalar Kunden en köpeskilling till en köpare minskas provisionsunderlaget med motsvarande belopp.</p>
      <p>Provision på försäljning som har betalats in under Avtalsperioden ska betalas även om Avtalet har upphört.</p>`]] : []) as [string, string][]),
    ["Kundens åtaganden", `<p>Kunden åtar sig att:</p><ul>${li(t.clientDuties)}</ul>
      <p>Kunden ansvarar för att material som Kunden tillhandahåller inte gör intrång i tredje mans rättigheter, och för att de uppgifter om Kundens produkter och tjänster som Kunden lämnar till Leverantören är korrekta.</p>
      <p>Försenas Kundens medverkan förskjuts Leverantörens leveranser i motsvarande mån. Avtalsperioden och arvodet påverkas inte av en sådan försening.</p>`],
    ["Leverantörens åtaganden", `<p>Leverantören åtar sig att:</p><ul>${li(t.adamDuties)}</ul>
      <p>Det första innehållet ska vara klart för publicering inom ${FIRST_CONTENT_DAYS} dagar från att Kunden har slutfört samtliga steg i uppstarten: uppgifter, frågeformulär, betalning, material och onboardingsamtal.</p>
      <p>Leverantören besvarar Kundens frågor inom ${t.responseHours ?? 24} timmar på vardagar.</p>`],
    ["Resultat", `<p>Leverantören utför Uppdraget med målet att ge Kunden bästa möjliga resultat. Leverantören följer upp resultatet varje vecka, håller sig uppdaterad om plattformarnas utveckling och anpassar arbetet efter det som ger effekt.</p>`],
    ["Immateriella rättigheter", `<p>Äganderätten och, i den utsträckning den kan överlåtas, upphovsrätten till det material som Leverantören tar fram specifikt för Kunden inom Uppdraget, såsom videor, texter, grafik och webbsidor, övergår till Kunden när materialet har betalats i sin helhet. Konton som skapas för Kundens räkning registreras i Kundens namn och tillhör Kunden. Material som Kunden tillhandahåller förblir Kundens.</p>
      <p>Leverantören behåller samtliga rättigheter till sina egna metoder, mallar, system, verktyg och sitt kunnande som används i Uppdraget. Kunden förvärvar ingen rätt till dessa.</p>`],
    ["Referens och marknadsföring", `<p>Leverantören har rätt att dokumentera Uppdraget och dess resultat, bland annat genom jämförelser före och efter, statistik från Kundens konton och skärmdumpar, och att använda materialet i sin egen marknadsföring med angivande av Kundens namn, bild och varumärke. Rätten gäller även efter Avtalets upphörande.</p>
      <p>Leverantören får i sin marknadsföring redovisa de resultat som har uppnåtts inom Uppdraget, inklusive siffror för räckvidd, leads och försäljning.</p>
      <p>Kunden åtar sig att vid Avtalsperiodens slut spela in en kort videoreferens om samarbetet. Innehållet bestämmer Kunden själv.</p>
      <p>Kunden kan skriftligen återkalla rätten att använda Kundens namn och bild i nytt marknadsföringsmaterial. Leverantören ska då upphöra med sådan användning inom trettio (30) dagar. Redan publicerat material behöver inte avpubliceras.</p>`],
    ["Konton och behörigheter", `<p>Kunden ger Leverantören de behörigheter till Kundens konton som krävs för att utföra Uppdraget. Kunden har alltid rätt att ta bort publicerat innehåll som Kunden inte vill ha i sina kanaler och meddelar i så fall Leverantören. I övrigt ska Kunden inte ändra eller pausa inställningar, flöden eller annat som Leverantören driver utan föregående avstämning med Leverantören, eftersom det påverkar det resultat som mäts.</p>
      <p>Leverantören förvarar inloggningsuppgifter krypterat. När Avtalet upphör ska Leverantören återlämna eller radera dem och avsluta sina behörigheter.</p>`],
    ["Sekretess", `<p>Part får inte för tredje man röja konfidentiell information om den andra Partens verksamhet som Parten har tagit del av med anledning av Avtalet. Sekretessen gäller under Avtalsperioden och i tre (3) år därefter.</p>
      <p>Sekretessen omfattar inte information som är eller blir allmänt känd på annat sätt än genom brott mot Avtalet, eller som Part är skyldig att lämna ut enligt lag eller myndighetsbeslut. Användning enligt punkten ”Referens och marknadsföring” utgör inte brott mot sekretessen.</p>`],
    ["Personuppgifter", `<p>Vardera Parten ansvarar för sin egen behandling av personuppgifter enligt dataskyddsförordningen (EU) 2016/679. I den mån Leverantören behandlar personuppgifter för Kundens räkning, till exempel om Kundens kunder eller deltagare, sker det endast för att utföra Uppdraget och enligt Kundens dokumenterade instruktioner. Parterna ska i så fall ingå ett personuppgiftsbiträdesavtal innan behandlingen påbörjas.</p>`],
    ["Ansvarsbegränsning", `<p>Leverantörens sammanlagda ansvar enligt Avtalet är begränsat till ett belopp som motsvarar det arvode, exklusive moms, som Kunden har betalat under Avtalsperioden. Leverantören ansvarar inte för indirekt skada, såsom utebliven vinst, förlorad omsättning eller förlust av data.</p>
      <p>Begränsningarna gäller inte om Leverantören har orsakat skadan uppsåtligen eller genom grov vårdslöshet. Krav ska framställas skriftligen senast tre (3) månader efter att Kunden upptäckte, eller borde ha upptäckt, den omständighet som ligger till grund för kravet.</p>`],
    ["Force majeure", `<p>Part är befriad från påföljd för underlåtenhet att fullgöra en förpliktelse enligt Avtalet om underlåtenheten beror på en omständighet utanför Partens kontroll som Parten inte skäligen kunde förutse, såsom krig, myndighetsbeslut, naturkatastrof, omfattande avbrott i el, internet eller plattformstjänster, eller allvarlig sjukdom. Part som vill åberopa en sådan omständighet ska utan dröjsmål underrätta den andra Parten skriftligen. Befrielsen omfattar inte skyldigheten att betala förfallna belopp.</p>`],
    ["Förtida upphörande", `<p>Part har rätt att säga upp Avtalet till omedelbart upphörande om den andra Parten väsentligt bryter mot Avtalet och inte vidtar rättelse inom fjorton (14) dagar från skriftligt påpekande, eller om den andra Parten försätts i konkurs, inleder företagsrekonstruktion, ställer in sina betalningar eller annars kan antas vara på obestånd. Betalningsdröjsmål som överstiger trettio (30) dagar utgör alltid ett väsentligt avtalsbrott.</p>
      <p>Avbryter Kunden samarbetet i förtid utan rätt enligt denna punkt ska Kunden ändå betala samtliga delbetalningar enligt Avtalet. Vid förtida upphörande ska förfallna belopp och upparbetad provision betalas.</p>`],
    ...((t.other?.length ? [["Övrigt", `<ul>${li(t.other)}</ul>`]] : []) as [string, string][]),
    ["Avtalets ingående och ändringar", `<p>Avtalet undertecknas elektroniskt. Leverantören har godkänt Avtalet genom att tillhandahålla det för undertecknande, och Avtalet träder i kraft när Kunden har undertecknat det. Båda Parter erhåller ett undertecknat exemplar.</p>
      <p>Avtalet utgör Parternas fullständiga reglering av Uppdraget och ersätter samtliga tidigare skriftliga och muntliga åtaganden i frågan. Ändringar och tillägg är giltiga endast om de har gjorts skriftligen och godkänts av båda Parter. Part får inte överlåta sina rättigheter eller skyldigheter enligt Avtalet utan den andra Partens skriftliga samtycke.</p>`],
    ["Tillämplig lag och tvister", `<p>Svensk lag ska tillämpas på Avtalet. Tvister ska i första hand lösas genom förhandling mellan Parterna. Kan Parterna inte enas ska tvisten avgöras av svensk allmän domstol.</p>`],
  ];
  return sections;
}

/** HTML from agreementSections() as Markdown: what eSignatures takes. Only the few tags the sections use. */
function sectionMarkdown(html: string): string {
  return html
    .replace(/\s*\n\s*/g, " ")
    .replace(/<table>(.*?)<\/table>/g, (_m, rows: string) => "\n\n" + [...rows.matchAll(/<tr>(.*?)<\/tr>/g)]
      .map((r) => `- ${[...r[1].matchAll(/<td>(.*?)<\/td>/g)].map((c) => c[1].trim()).join(", ")}`).join("\n") + "\n\n")
    .replace(/<ul>(.*?)<\/ul>/g, (_m, items: string) => "\n\n" + [...items.matchAll(/<li>(.*?)<\/li>/g)].map((m) => `- ${m[1].trim()}`).join("\n") + "\n\n")
    .replace(/<p>(.*?)<\/p>/g, (_m, x: string) => `\n\n${x.trim()}\n\n`)
    .replace(/<\/?b>/g, "**")
    .replace(/<[^>]+>/g, "")
    .replace(/`/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&")
    .split("\n").map((l) => l.trim()).join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The agreement as Markdown for eSignatures: the same sections and words as the page, no styling. */
export function agreementMarkdown(t: Partial<Terms>, party: Party, details: ClientDetails | null): string {
  const cur = t.currency ?? "SEK";
  const buyer = details?.company || party.name;
  const head = [
    "# Samarbetsavtal",
    `Mellan ${SELLER.company} och ${buyer}`,
    `Period: ${t.periodDays ?? "–"} dagar · Start: vid undertecknandet · Arvode: ${money(t.feeExVat ?? 0, cur)} exkl. moms`,
  ];
  const body = agreementSections(t, details).map(([h, html], i) => `## ${i + 1}. ${h}\n\n${sectionMarkdown(html)}`);
  const parties = `**Leverantör:** ${SELLER.company}, ${SELLER.person}\n\n**Kund:** ${buyer}, ${details?.signerName || party.name}`;
  return [...head, ...body, parties].join("\n\n");
}

export function renderAgreement(t: Partial<Terms>, party: Party, details: ClientDetails | null): string {
  const cur = t.currency ?? "SEK";
  const sections = agreementSections(t, details);

  const mark = `<svg viewBox="0 0 32 32" aria-hidden="true"><g fill="#F2F2F5"><rect x="0" y="8" width="8" height="8"/><rect x="16" y="8" width="8" height="8"/><rect x="8" y="16" width="8" height="8"/><rect x="0" y="24" width="8" height="8"/><rect x="16" y="24" width="8" height="8"/></g><rect x="24" y="0" width="8" height="8" fill="#8ECDF7"/></svg>`;
  const lockup = `<div class="logo">${mark}<span>BJRN—VNTRS<sup>™</sup></span></div>`;
  const facts: [string, string][] = [
    ["Period", `${t.periodDays ?? "–"} dagar`],
    ["Start", "Vid undertecknandet"],
    ["Arvode", `${money(t.feeExVat ?? 0, cur)} exkl. moms`],
  ];

  // The Bjoorn Ventures kit (projects/brand-kits/bjoorn-ventures/brand.json): ink cover with the
  // pixel mark, Archivo ExtraBold caps, JetBrains Mono labels, one blue. The body stays on white so
  // it reads and prints like a contract.
  return `<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Avtal · ${esc(SELLER.company)} och ${esc(details?.company || party.name)}</title>
<style>
@font-face{font-family:"Archivo";src:url("/fonts/archivo-latin.woff2") format("woff2");font-weight:100 900;font-display:swap}
@font-face{font-family:"JetBrains Mono";src:url("/fonts/jetbrains-mono-latin.woff2") format("woff2");font-weight:100 800;font-display:swap}
@page{size:A4;margin:0}
*{box-sizing:border-box}
body{font:10.5pt/1.6 "Archivo","Helvetica Neue",Helvetica,Arial,sans-serif;color:#08080B;margin:0;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.mono{font-family:"JetBrains Mono",ui-monospace,Menlo,monospace;font-size:7.5pt;letter-spacing:.16em;text-transform:uppercase}
.cover{background:#08080B;color:#F2F2F5;padding:40px 44px 36px}
.cover-in,.doc{max-width:720px;margin:0 auto}
.top{display:flex;justify-content:space-between;align-items:center;gap:16px}
.logo{display:flex;align-items:center;gap:10px;font-size:12pt;letter-spacing:.04em}
.logo svg{width:22px;height:22px}.logo sup{font-size:.5em;margin-left:1px}
.top .mono{color:#6E6E78}
h1{font-size:34pt;line-height:.95;font-weight:800;letter-spacing:-.02em;text-transform:uppercase;margin:56px 0 12px}
h1 i{font-style:normal;color:#8ECDF7}
.sub{color:#B9B9C2;font-size:10.5pt;margin:0}
.facts{display:grid;grid-template-columns:repeat(3,1fr);gap:18px;margin-top:34px;padding-top:16px;border-top:1px solid #2A2A33}
.facts .mono{color:#6E6E78;display:block;margin-bottom:4px}
.facts b{font-weight:500;font-size:10.5pt}
.body{padding:14px 44px 44px}
h2{display:flex;align-items:baseline;gap:12px;font-size:11pt;font-weight:800;letter-spacing:.01em;text-transform:uppercase;margin:26px 0 8px;padding-top:16px;border-top:1px solid #E3E3E8;break-after:avoid}
h2 span{font-family:"JetBrains Mono",ui-monospace,Menlo,monospace;font-size:7.5pt;font-weight:500;letter-spacing:.12em;color:#3F9FE3}
p{margin:0 0 8px}ul{margin:0 0 8px;padding-left:18px}li{margin:0 0 3px}
li::marker{color:#3F9FE3}
table{border-collapse:collapse;width:100%;margin:4px 0 10px}td{padding:7px 10px 7px 0;border-bottom:1px solid #E3E3E8;font-size:10pt}
.fill{color:#D92D20;font-weight:700}
.need{margin:22px 0 0;padding:12px 14px;border:1.5px solid #D92D20;border-radius:6px;color:#D92D20;font-weight:600;font-size:10.5pt}
.sign{display:grid;grid-template-columns:1fr 1fr;gap:28px;margin-top:36px;padding-top:18px;border-top:2px solid #08080B;font-size:10pt}
.sign .mono{color:#6E6E78;display:block;margin-bottom:6px}
.sign b{display:block;font-weight:800;text-transform:uppercase;letter-spacing:.01em;margin-bottom:2px}
.foot{margin-top:40px;padding-top:14px;border-top:1px solid #E3E3E8;color:#6E6E78}
@media (max-width:560px){.cover{padding:28px 22px}.body{padding:8px 22px 32px}h1{font-size:24pt;margin-top:40px}.facts,.sign{grid-template-columns:1fr;gap:12px}}
@media print{.cover{padding:22mm 20mm 14mm}.body{padding:4mm 20mm 20mm}}
</style></head><body>
<div class="cover"><div class="cover-in">
<div class="top">${lockup}<span class="mono">Avtal · ${esc((t.startDate ?? "").slice(0, 4))}</span></div>
<h1>Samarbets<i>avtal</i></h1>
<p class="sub">Mellan ${esc(SELLER.company)} och ${esc(details?.company || party.name)}</p>
<div class="facts">${facts.map(([k, v]) => `<div><span class="mono">${esc(k)}</span><b>${esc(v)}</b></div>`).join("")}</div>
</div></div>
<div class="body"><div class="doc">
${details ? "" : `<p class="need">Företagets uppgifter saknas i avtalet. Fyll i och spara ”Dina uppgifter” i steg 1. Först därefter går avtalet att signera.</p>`}
${sections.map(([h, body], i) => `<h2><span>${String(i + 1).padStart(2, "0")}</span>${esc(h)}</h2>${body}`).join("\n")}
<div class="sign"><div><span class="mono">Leverantör</span><b>${esc(SELLER.company)}</b>${esc(SELLER.person)}</div><div><span class="mono">Kund</span><b>${esc(details?.company || party.name)}</b>${esc(details?.signerName || party.name)}</div></div>
<p class="foot mono">${esc(SELLER.company)} · Profitable (personal) brands · ${esc(SELLER.email)}</p>
</div></div></body></html>`;
}

/** What the client reads right after paying. No numbers promised; both sides' part in plain words. */
export function welcomeCopy(t: Partial<Terms>, party: Party) {
  return {
    title: `Välkommen, ${party.firstName}.`,
    lead: "Avtalet är klart och vi är igång. Här är vad som händer nu, och allt vi gör tillsammans samlas på den här sidan.",
    next: [
      "Svara på frågorna. De är grunden för allt jag skriver och gör åt dig.",
      "Ladda upp bilder, filmer och material du redan har.",
      "Boka onboardingsamtalet, en timme. Där går vi igenom dina svar och ordnar inloggningar och konton.",
      `Det första innehållet är klart att posta inom ${FIRST_CONTENT_DAYS} dagar från att alla steg är klara.`,
    ],
    you: t.clientDuties ?? [],
    me: t.adamDuties ?? [],
    contact: `Skriv till mig på WhatsApp eller ${SELLER.email}. Jag svarar inom ${t.responseHours ?? 24} timmar på vardagar.`,
    judged: "Resultatet bedömer vi tillsammans vid avstämningen i slutet av perioden, på siffrorna vi mäter varje vecka.",
  };
}

export const DEFAULT_MESSAGE = (party: Party, url: string) =>
  `Hej ${party.firstName}!\n\nHär är din sida. Allt ligger där i ordning: dina uppgifter, avtalet, frågorna, betalningen, uppladdning av ditt material och bokningen av vårt onboardingsamtal. Avtalet och betalningen tar tio minuter. Frågorna tar 30 till 45 minuter och går att svara på med rösten.\n\n${url}\n\nHör av dig om något är oklart.\n\nAdam`;

// ── content hashes: what an approval binds to ──────────────────────────────────

export function partHashes(row: OnboardingRow, party: Party, portalUrl: string): Record<ReviewPart, string> {
  const { sources: _s, ...printed } = (row.terms ?? {}) as Terms;
  void _s;
  const terms = sha(JSON.stringify(printed));
  const invoices = sha(JSON.stringify(planInvoices(row.terms)) + "|" + JSON.stringify((row.invoices ?? []).map((i) => [i.n, i.stripeId ?? null, i.total])));
  return {
    terms,
    agreement: sha(renderAgreement(row.terms, party, null)),
    invoices,
    payment: sha(invoices + "|" + SELLER.bank + "|" + (SELLER.fSkatt ? "f" : "-")),
    portal: sha(terms + "|" + JSON.stringify(welcomeCopy(row.terms, party)) + "|" + Object.keys(row.questions_prefill ?? {}).sort().join(",")),
    message: sha(row.message ?? DEFAULT_MESSAGE(party, portalUrl)),
  };
}

export interface ReviewState {
  part: ReviewPart;
  approved: boolean;
  approvedAt: string | null;
  /** Why it cannot be approved yet. Empty = it can. */
  blockers: string[];
}

export function reviewState(row: OnboardingRow, party: Party, portalUrl: string): ReviewState[] {
  const hashes = partHashes(row, party, portalUrl);
  const gaps = termsGaps(row.terms);
  const drafts = (row.invoices ?? []).filter((i) => i.stripeId);
  // The agreement and the six steps exist in Swedish only. An English account would get a Swedish contract and
  // Swedish steps inside an English portal, so it is stopped here, before anything can reach them.
  const swedishOnly = party.language === "en" ? ["This account is set to English, and the agreement and the client's steps exist in Swedish only: they need an English version first"] : [];
  const blockers: Record<ReviewPart, string[]> = {
    terms: gaps.length ? [`Missing: ${gaps.join(", ")}`] : [],
    agreement: [...(gaps.length ? ["The terms are not complete"] : []), ...swedishOnly],
    invoices: [
      ...(gaps.length ? ["The terms are not complete"] : []),
      ...(drafts.length === 0 ? ["No draft invoices in Stripe yet: fill in their company under Terms, save it, then press Create the draft invoices (they confirm the details in step 1)"] : []),
    ],
    payment: [
      ...(SELLER.fSkatt ? [] : ["F-skatt is not confirmed (SELLER_F_SKATT=1 once Skatteverket shows the approval)"]),
    ],
    portal: gaps.length ? ["The terms are not complete"] : [],
    message: [],
  };
  return REVIEW_PARTS.map((part) => {
    const a = row.approvals?.[part];
    const approved = Boolean(a && a.hash === hashes[part]) && blockers[part].length === 0;
    return { part, approved, approvedAt: approved ? a!.at : null, blockers: blockers[part] };
  });
}

// ── the client's steps ─────────────────────────────────────────────────────────

export type StepKey = "details" | "sign" | "questions" | "pay" | "upload" | "book";
export interface Step { key: StepKey; done: boolean; open: boolean }

export function stepsFor(row: OnboardingRow): Step[] {
  const first = (row.invoices ?? []).find((i) => i.n === 1);
  const done: Record<StepKey, boolean> = {
    details: Boolean(row.details_at),
    sign: Boolean(row.signed_at),
    questions: Boolean(row.questions_submitted_at),
    pay: first?.status === "paid",
    upload: Boolean(row.uploads_done_at),
    book: Boolean(row.call_booked_at),
  };
  const order: StepKey[] = ["details", "sign", "questions", "pay", "upload", "book"];
  // Sign and pay are gates. The questions and the payment both open at signing, so 45 minutes of
  // questions never stand between a signed agreement and the first payment. Upload and booking
  // open in either order once the first payment is in.
  const gate = (k: StepKey) =>
    k === "details" ? true : k === "sign" ? done.details : k === "questions" || k === "pay" ? done.sign : done.pay;
  return order.map((key) => ({ key, done: done[key], open: !done[key] && gate(key) }));
}

// ── row access ─────────────────────────────────────────────────────────────────

const COLUMNS =
  "account_id, terms, approvals, message, sent_at, details, details_at, agreement_html, agreement_hash, signed_at, signature, invoices, stripe_customer_id, uploads_done_at, call_booked_at, call_booking, esign";

export async function getOnboarding(accountId: string): Promise<OnboardingRow | null> {
  const { data, error } = await db.from("client_onboarding").select(COLUMNS).eq("account_id", accountId).maybeSingle();
  if (error) throw new Error(`getOnboarding: ${error.message}`);
  if (!data) return null;
  const row = data as unknown as OnboardingRow;
  // The questionnaire lives on the account (it predates this flow and prospects can get it too).
  const { data: a } = await db.from("accounts").select("onboarding_token, onboarding_submitted_at, onboarding_prefill").eq("id", accountId).maybeSingle();
  const acct = a as { onboarding_token: string | null; onboarding_submitted_at: string | null; onboarding_prefill: Record<string, string> | null } | null;
  row.questions_token = acct?.onboarding_token ?? null;
  row.questions_submitted_at = acct?.onboarding_submitted_at ?? null;
  row.questions_prefill = acct?.onboarding_prefill ?? {};
  return row;
}

export async function ensureOnboarding(accountId: string): Promise<OnboardingRow> {
  const existing = await getOnboarding(accountId);
  if (existing) return existing;
  const { error } = await db.from("client_onboarding").insert({ account_id: accountId });
  if (error && !/duplicate/i.test(error.message)) throw new Error(`ensureOnboarding: ${error.message}`);
  return (await getOnboarding(accountId))!;
}

export async function patchOnboarding(accountId: string, patch: Record<string, unknown>): Promise<void> {
  const { error } = await db.from("client_onboarding").update({ ...patch, updated_at: new Date().toISOString() }).eq("account_id", accountId);
  if (error) throw new Error(`patchOnboarding: ${error.message}`);
}

export function partyOf(a: { name: string; email?: string | null; language?: string | null }): Party {
  return { name: a.name, firstName: a.name.trim().split(/\s+/)[0], email: a.email ?? null, language: a.language === "en" ? "en" : "sv" };
}
