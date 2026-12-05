// What the client's portal shows of the onboarding: the steps and exactly the fields they need.
// Whitelisted like everything else in lib/portal.ts: the terms sheet's `sources` (quotes from the
// sales calls) and the approvals are Adam's working notes and never leave the server.

import {
  FIRST_CONTENT_DAYS, SELLER, ONBOARDING_CALL_LINK, getOnboarding, money, stepsFor, welcomeCopy,
  type ClientDetails, type OnboardingRow, type Party, type Step,
} from "@/lib/client-onboarding";

export interface PortalOnboarding {
  steps: Step[];
  allDone: boolean;
  details: ClientDetails | null;
  signed: { at: string; name: string } | null;
  /** True when step 2 signs in eSignatures (ESIGNATURES_TOKEN set) instead of a typed name. */
  esign: boolean;
  /** A contract is open in eSignatures: the client may be signing right now. */
  esignOpen: boolean;
  /** dueOn = the day it is invoiced; payBy = that day plus the payment terms, the date the invoice itself says. */
  invoices: { n: number; of: number; total: string; exVat: string; vat: string; dueOn: string; payBy: string; status: string; number: string | null; hostedUrl: string | null; pdfUrl: string | null }[];
  bankLine: string;
  welcome: ReturnType<typeof welcomeCopy>;
  uploadUrl: string | null;
  calLink: string;
  /** The questionnaire, on its own page. Null until the link exists. */
  questionsUrl: string | null;
  questionsSkipped: number;
  firstContentDays: number;
  prefill: { name: string; email: string | null };
  callBookedAt: string | null;
  /** True when Adam is looking at it before sending. Nothing can be submitted in a preview. */
  preview: boolean;
}

export function toPortalOnboarding(row: OnboardingRow, party: Party, uploadUrl: string | null, preview: boolean): PortalOnboarding {
  const cur = row.terms.currency ?? "SEK";
  const invs = row.invoices ?? [];
  const steps = stepsFor(row);
  const payBy = (iso: string) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + (row.terms.paymentDays ?? 10)); return d.toISOString().slice(0, 10); };
  return {
    steps,
    allDone: steps.every((s) => s.done),
    details: row.details,
    signed: row.signature ? { at: row.signature.at, name: row.signature.name } : null,
    esign: Boolean(process.env.ESIGNATURES_TOKEN),
    esignOpen: Boolean(row.esign && !row.signed_at),
    invoices: invs.map((i) => ({
      n: i.n, of: invs.length, total: money(i.total, cur), exVat: money(i.amountExVat, cur), vat: money(i.vat, cur),
      dueOn: i.dueOn, payBy: payBy(i.dueOn), status: i.status, number: i.number ?? null, hostedUrl: i.hostedUrl ?? null, pdfUrl: i.pdfUrl ?? null,
    })),
    bankLine: SELLER.bank,
    welcome: welcomeCopy(row.terms, party),
    uploadUrl,
    calLink: ONBOARDING_CALL_LINK,
    questionsUrl: row.questions_token ? `/q/${row.questions_token}` : null,
    questionsSkipped: Object.keys(row.questions_prefill ?? {}).length,
    firstContentDays: FIRST_CONTENT_DAYS,
    prefill: { name: party.name, email: party.email },
    callBookedAt: row.call_booked_at,
    preview,
  };
}

/** The onboarding block for a portal, or null when nothing has been sent (and it is not a preview). */
export async function portalOnboardingFor(accountId: string, party: Party, preview: boolean): Promise<PortalOnboarding | null> {
  const row = await getOnboarding(accountId);
  if (!row) return null;
  if (!row.sent_at && !preview) return null;
  let uploadUrl: string | null = null;
  try {
    const { getUploadFolder } = await import("@/lib/client-uploads");
    uploadUrl = (await getUploadFolder(accountId))?.folderUrl ?? null;
  } catch { /* no folder yet: the step says so */ }
  return toPortalOnboarding(row, party, uploadUrl, preview);
}
