// The client signs the agreement in eSignatures (esignatures.com), not by typing a name in the portal.
// Adam, 19 Nov 2026: "it needs to be sent to both of us after". eSignatures emails the signed PDF to the
// client and, through cc_email_addresses, to Adam; the hub keeps its own copy in storage.
//
// The flow:
//   1 the client presses "Signera avtalet" in step 2 → startSigning() makes a template from the agreement
//     (Markdown, same sections and words as the page: agreementMarkdown) and a contract from it, and the
//     portal sends them to its sign page. The same contract is reused while the agreement is unchanged.
//   2 eSignatures POSTs contract-signed to /api/esignatures/webhook → recordSigned() sets signed_at, the
//     frozen agreement and the signature record, stores the PDF, and finalises invoice 1 (afterSigned).
//   3 declined or withdrawn → the open contract is dropped, so the next press makes a fresh one, and Adam
//     gets a to-do.
// Auth: the API token (ESIGNATURES_TOKEN, Keychain + Vercel) is the Basic-auth user. Webhooks carry
// X-Signature-SHA256, an HMAC-SHA256 of the raw body with that token.

import { createHmac, timingSafeEqual } from "node:crypto";
import { db } from "@/lib/db";
import {
  SELLER, agreementMarkdown, getOnboarding, patchOnboarding, renderAgreement, sha,
  type EsignState, type OnboardingRow, type Party,
} from "@/lib/client-onboarding";

const API = "https://esignatures.com/api";
const SITE = (process.env.NEXT_PUBLIC_SITE_URL || "https://hub.yourbrand.example").replace(/\/+$/, "");
/** Signed PDFs, private. Path: contracts/<accountId>/<contractId>.pdf */
const BUCKET = "onboarding-uploads";

export const esignConfigured = () => Boolean(process.env.ESIGNATURES_TOKEN);

async function api<T>(path: string, body?: unknown): Promise<T> {
  const token = process.env.ESIGNATURES_TOKEN;
  if (!token) throw new Error("ESIGNATURES_TOKEN is not set");
  const res = await fetch(`${API}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Basic ${Buffer.from(`${token}:`).toString("base64")}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`eSignatures ${res.status} on ${path}: ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

interface ContractResponse {
  data: { contract: { id: string; status?: string; signers: { id: string; name: string; email?: string; sign_page_url: string }[] } };
}

/**
 * The sign page for this client's current agreement. Makes the contract the first time, and again only
 * when the agreement changed since (other terms or details) or the old one was declined/withdrawn.
 */
export async function startSigning(row: OnboardingRow, party: Party, portalToken: string): Promise<string> {
  if (row.signed_at) throw new Error("Avtalet är redan signerat.");
  const d = row.details;
  if (!d) throw new Error("Fyll i och spara ”Dina uppgifter” i steg 1 först.");
  const html = renderAgreement(row.terms, party, d);
  const hash = sha(html);
  if (row.esign && row.esign.hash === hash) return row.esign.signUrl;
  if (row.esign) {
    // Forget the old contract BEFORE withdrawing it: its "contract-withdrawn" webhook then matches nothing, so it
    // can neither wipe the new contract saved below nor leave Adam a "was withdrawn: talk to them" to-do for a
    // client who only corrected their company details.
    await patchOnboarding(row.account_id, { esign: null });
    await withdraw(row.esign.contractId).catch(() => null);
  }

  const title = `Samarbetsavtal · ${SELLER.company} och ${d.company}`;
  const tpl = await api<{ data: { template_id: string }[] | { template_id: string } }>("/templates", {
    title, markdown: agreementMarkdown(row.terms, party, d), labels: ["hub", "onboarding"],
  });
  const templateId = Array.isArray(tpl.data) ? tpl.data[0]?.template_id : tpl.data?.template_id;
  if (!templateId) throw new Error("eSignatures returned no template id");

  const res = await api<ContractResponse>("/contracts", {
    template_id: templateId,
    title,
    locale: "sv",
    metadata: row.account_id,
    test: process.env.ESIGNATURES_TEST === "1" ? "yes" : "no",
    custom_webhook_url: `${SITE}/api/esignatures/webhook`,
    labels: ["hub", "onboarding"],
    signers: [{
      name: d.signerName,
      email: d.invoiceEmail,
      company_name: d.company,
      // The portal opens the sign page itself; the signed PDF goes out by email.
      signature_request_delivery_methods: [],
      signed_document_delivery_method: "email",
      redirect_url: `${SITE}/p/${portalToken}?signerat=1`,
    }],
    emails: {
      final_contract_subject: `Signerat avtal: ${SELLER.company} och ${d.company}`,
      final_contract_text: `Hej __FULL_NAME__!\n\nTack! Här är det signerade avtalet mellan ${SELLER.company} och ${d.company}. Spara det. Nästa steg hittar du i din portal.\n\nAdam`,
      cc_email_addresses: [SELLER.email],
      reply_to: SELLER.email,
    },
    custom_branding: { company_name: SELLER.company },
  });
  const c = res.data.contract;
  const signUrl = c.signers[0]?.sign_page_url;
  if (!c.id || !signUrl) throw new Error("eSignatures returned no sign page");
  const esign: EsignState = { contractId: c.id, templateId, signUrl, hash, html, startedAt: new Date().toISOString() };
  await patchOnboarding(row.account_id, { esign });
  return signUrl;
}

export async function withdraw(contractId: string): Promise<void> {
  await api(`/contracts/${contractId}/withdraw`, {});
}

/** X-Signature-SHA256 = HMAC-SHA256(raw body, token). Accepts hex or base64, compared in constant time. */
export function verifyEsignWebhook(raw: string, header: string | null): boolean {
  const token = process.env.ESIGNATURES_TOKEN;
  if (!token || !header) return false;
  const mac = createHmac("sha256", token).update(raw, "utf8").digest();
  const got = header.trim();
  for (const enc of ["hex", "base64"] as const) {
    const want = Buffer.from(mac.toString(enc), "utf8");
    const have = Buffer.from(got, "utf8");
    if (want.length === have.length && timingSafeEqual(want, have)) return true;
  }
  return false;
}

/** What happens once a signature is in, however it was made: invoice 1 is finalised and Adam gets a to-do. */
export async function afterSigned(accountId: string, accountName: string): Promise<void> {
  try {
    const { stripeConfigured, finalizeInstalment, syncDraftInvoices } = await import("@/lib/stripe-invoices");
    if (stripeConfigured()) {
      // Re-date the drafts from the signing day (the period starts when they sign), then make invoice 1 payable.
      await syncDraftInvoices(accountId, accountName).catch((e) => console.error("onboarding sign → re-date invoices:", (e as Error).message));
      await finalizeInstalment(accountId, 1);
    }
  } catch (e) { console.error("onboarding sign → invoice 1:", (e as Error).message); }
  try {
    const { ensureTodo } = await import("@/lib/path-todos");
    await ensureTodo(accountId, { text: `${accountName} signed the agreement: check that invoice 1 is open`, dueInDays: 0, priority: "urgent" });
  } catch { /* the to-do is a courtesy */ }
}

interface HookContract {
  id: string;
  metadata?: string | null;
  test?: string;
  contract_pdf_url?: string | null;
  signers?: { name?: string; email?: string }[];
}

async function rowFor(c: HookContract): Promise<{ row: OnboardingRow; name: string } | null> {
  const accountId = typeof c.metadata === "string" ? c.metadata.trim() : "";
  if (!/^[0-9a-f-]{36}$/i.test(accountId)) return null;
  const row = await getOnboarding(accountId);
  if (!row || row.esign?.contractId !== c.id) return null; // an old or unknown contract changes nothing
  const { data } = await db.from("accounts").select("name").eq("id", accountId).maybeSingle();
  return { row, name: (data as { name: string } | null)?.name ?? accountId };
}

/** contract-signed: the same record the portal's own signing wrote, plus the contract id and the stored PDF. */
export async function recordSigned(c: HookContract): Promise<boolean> {
  const hit = await rowFor(c);
  if (!hit) return false;
  const { row, name } = hit;
  if (row.signed_at) return true;
  const e = row.esign!;
  const at = new Date().toISOString();
  let pdfPath: string | null = null;
  if (c.contract_pdf_url) {
    try {
      const res = await fetch(c.contract_pdf_url);
      if (res.ok) {
        const key = `contracts/${row.account_id}/${c.id}.pdf`;
        const { error } = await db.storage.from(BUCKET).upload(key, Buffer.from(await res.arrayBuffer()), { upsert: true, contentType: "application/pdf" });
        if (!error) pdfPath = `${BUCKET}/${key}`;
        else console.error("esign pdf store:", error.message);
      }
    } catch (err) { console.error("esign pdf fetch:", (err as Error).message); }
  }
  const signer = c.signers?.[0]?.name || row.details?.signerName || name;
  await patchOnboarding(row.account_id, {
    agreement_html: e.html, agreement_hash: e.hash, signed_at: at,
    signature: { name: signer, at, ip: null, ua: null, hash: e.hash, via: "esignatures", contractId: c.id, pdfPath },
  });
  await afterSigned(row.account_id, name);
  return true;
}

/** Declined or withdrawn: drop the open contract so the client can start again, and tell Adam. */
export async function recordDropped(c: HookContract, why: string): Promise<boolean> {
  const hit = await rowFor(c);
  if (!hit || hit.row.signed_at) return false;
  await patchOnboarding(hit.row.account_id, { esign: null });
  try {
    const { ensureTodo } = await import("@/lib/path-todos");
    await ensureTodo(hit.row.account_id, { text: `${hit.name}'s agreement in eSignatures was ${why}: talk to them before it goes out again`, dueInDays: 0, priority: "urgent" });
  } catch { /* courtesy */ }
  return true;
}
