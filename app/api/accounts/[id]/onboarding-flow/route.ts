import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";
import { PUBLIC_HUB_URL } from "@/lib/onboarding/questionnaire";
import {
  DEFAULT_MESSAGE, ONBOARDING_CALL_LINK, REVIEW_PARTS, SELLER, ensureOnboarding, partHashes, partyOf, patchOnboarding,
  planInvoices, renderAgreement, reviewState, stepsFor, termsGaps, welcomeCopy,
  type ClientDetails, type ReviewPart, type Terms,
} from "@/lib/client-onboarding";

// Adam's side of the path from "yes" to the first weekly call: the terms sheet, the agreement and
// invoices made from it, and the review that has to be complete before the client gets the link.
export const runtime = "nodejs";
export const maxDuration = 60;

type Acct = { id: string; name: string; email: string | null; language: string | null; kind: string; portal_token: string | null };

async function load(id: string) {
  const { data } = await db.from("accounts").select("id, name, email, language, kind, portal_token").eq("id", id).maybeSingle();
  let account = data as Acct | null;
  if (!account) return null;
  if (!account.portal_token) {
    // Safe on a prospect too: it mints the token and files the Drive folder under Leads.
    const { provisionClient } = await import("@/lib/provision-client");
    await provisionClient(id).catch(() => undefined);
    const again = await db.from("accounts").select("id, name, email, language, kind, portal_token").eq("id", id).maybeSingle();
    account = (again.data as Acct | null) ?? account;
  }
  // Their questionnaire link is part of the steps: make sure it exists before anything is shown.
  const { mintOnboardingLink } = await import("@/lib/onboarding/questionnaire");
  await mintOnboardingLink(id).catch(() => undefined);
  const row = await ensureOnboarding(id);
  const party = partyOf(account);
  const portalUrl = account.portal_token ? `${PUBLIC_HUB_URL}/p/${account.portal_token}` : "";
  return { account, row, party, portalUrl };
}

/** What the review shows about the questionnaire: how many questions they get, and which are left out. */
async function questionsInfo(prefill: Record<string, string>, lang: "sv" | "en", accountId: string) {
  const { ALL_QUESTIONS, asQuestionSet, sectionsFor, localize } = await import("@/lib/onboarding/questions");
  const { data } = await db.from("accounts").select("onboarding_set").eq("id", accountId).maybeSingle();
  const set = asQuestionSet((data as { onboarding_set?: string } | null)?.onboarding_set);
  const skip = Object.keys(prefill);
  return {
    asked: sectionsFor(set, skip).reduce((n, s) => n + s.questions.length, 0),
    skipped: ALL_QUESTIONS.filter((q) => skip.includes(q.id)).map((q) => ({ question: localize(q.text, lang), answer: prefill[q.id].slice(0, 220) })),
  };
}

async function view(id: string) {
  const ctx = await load(id);
  if (!ctx) return null;
  const { account, party, portalUrl } = ctx;
  let row = ctx.row;
  // Adam opening the review is another moment to notice a booking the client's page never reported.
  const { syncOnboardingBooking } = await import("@/lib/client-onboarding");
  if (await syncOnboardingBooking(row, party)) row = await ensureOnboarding(id);
  const review = reviewState(row, party, portalUrl);

  // Stripe's own reading of each draft: the review shows the real invoice, not our idea of it.
  let invoiceChecks: unknown[] = [];
  let stripeError: string | null = null;
  const { stripeConfigured, readInvoice, invoiceProblems } = await import("@/lib/stripe-invoices");
  if (stripeConfigured()) {
    try {
      invoiceChecks = await Promise.all(
        (row.invoices ?? []).filter((i) => i.stripeId).map(async (i) => {
          const inv = await readInvoice(i.stripeId!);
          return { n: i.n, ...inv, problems: invoiceProblems(inv, row.terms) };
        }),
      );
    } catch (e) { stripeError = (e as Error).message; }
  }

  return {
    account: { id: account.id, name: account.name, kind: account.kind, email: account.email },
    terms: row.terms,
    termsGaps: termsGaps(row.terms),
    details: row.details,
    plan: planInvoices(row.terms),
    invoices: row.invoices ?? [],
    invoiceChecks,
    stripe: { configured: stripeConfigured(), error: stripeError },
    agreementHtml: row.agreement_html ?? renderAgreement(row.terms, party, row.details),
    welcome: welcomeCopy(row.terms, party),
    message: row.message ?? DEFAULT_MESSAGE(party, portalUrl),
    portalUrl,
    previewUrl: portalUrl ? `${portalUrl.replace(PUBLIC_HUB_URL, "")}?preview=1` : "",
    weeklyCallLink: ONBOARDING_CALL_LINK,
    questions: await questionsInfo(row.questions_prefill ?? {}, account.language === "en" ? "en" : "sv", id),
    seller: { fSkatt: SELLER.fSkatt, bank: Boolean(SELLER.bank), vatNo: SELLER.vatNo },
    review,
    allApproved: review.every((r) => r.approved),
    sentAt: row.sent_at,
    signedAt: row.signed_at,
    signature: row.signature,
    steps: stepsFor(row),
  };
}

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const v = await view(id);
  return v ? NextResponse.json(v) : NextResponse.json({ error: "not found" }, { status: 404 });
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const c = await load(id);
  if (!c) return NextResponse.json({ error: "not found" }, { status: 404 });
  const { account, row, party, portalUrl } = c;
  const b = (await req.json().catch(() => ({}))) as {
    action?: string; terms?: Partial<Terms>; details?: ClientDetails; message?: string; part?: ReviewPart; n?: number;
  };

  try {
    switch (b.action) {
      case "terms": {
        if (row.signed_at) throw new Error("The agreement is signed: the terms can no longer change here");
        await patchOnboarding(id, { terms: { ...row.terms, ...(b.terms ?? {}) } });
        break;
      }
      case "details": {
        if (!b.details) throw new Error("details missing");
        await patchOnboarding(id, { details: b.details });
        break;
      }
      case "message": {
        await patchOnboarding(id, { message: (b.message ?? "").trim() || null });
        break;
      }
      case "drafts": {
        const { syncDraftInvoices } = await import("@/lib/stripe-invoices");
        await syncDraftInvoices(id, account.name);
        break;
      }
      case "approve": {
        if (!b.part || !REVIEW_PARTS.includes(b.part)) throw new Error("unknown part");
        const state = reviewState(row, party, portalUrl).find((r) => r.part === b.part)!;
        if (state.blockers.length) throw new Error(state.blockers.join(" · "));
        const hash = partHashes(row, party, portalUrl)[b.part];
        await patchOnboarding(id, { approvals: { ...row.approvals, [b.part]: { at: new Date().toISOString(), hash } } });
        break;
      }
      case "send": {
        const review = reviewState(row, party, portalUrl);
        const open = review.filter((r) => !r.approved).map((r) => r.part);
        if (open.length) throw new Error(`Not approved yet: ${open.join(", ")}`);
        if (account.kind !== "client") throw new Error("Convert them to a client first: the portal only opens for clients");
        // Their Drive folder has to exist before they reach the upload step. The video folder is
        // made here and kept out of UPLOAD_GROUPS on purpose: the brand intake pulls those groups
        // down to the Mac, and raw footage must stay in Drive.
        try {
          const { ensureUploadFolder } = await import("@/lib/client-uploads");
          const up = await ensureUploadFolder(id);
          const { ensureFolder } = await import("@/lib/onboarding/google-drive");
          await ensureFolder("Videos and B-roll", up.folderId);
        } catch (e) {
          // No folder, no send: step 4 would be a dead end for the client.
          throw new Error(`Their Drive upload folder could not be made, so the portal was not opened: ${(e as Error).message}`);
        }
        await patchOnboarding(id, { sent_at: new Date().toISOString() });
        break;
      }
      case "unsend": {
        if (row.signed_at) throw new Error("Already signed: it cannot be withdrawn");
        await patchOnboarding(id, { sent_at: null });
        break;
      }
      case "paid_bank": {
        const { markPaidByBank } = await import("@/lib/stripe-invoices");
        await markPaidByBank(id, Number(b.n));
        break;
      }
      default:
        return NextResponse.json({ error: "unknown action" }, { status: 400 });
    }
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
  return NextResponse.json(await view(id));
}
