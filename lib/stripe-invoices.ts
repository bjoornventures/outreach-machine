// The client's invoices in Stripe: drafts Adam reviews, finalised only after his approval.
//
// WHY DRAFTS: a Stripe draft is never sent, never charged and can be deleted. So the review screen
// shows the REAL invoice (Stripe's own PDF maths, numbering and layout), not a mock of it, and
// nothing can reach the client by accident. `auto_advance=false` on every invoice means Stripe
// will not finalise or email one by itself either.
//
// WHY A RESTRICTED KEY: it can create invoices and read payments and nothing else. It cannot move
// money out of the account. It lives in the macOS Keychain (bjoorn-outreach-dashboard) and in
// Vercel as a sensitive variable, never in a file.
//
// Swedish invoice contents (mervärdesskattelagen 17 kap. 24 §), and where each comes from:
//   date, sequential number ........ Stripe (account-level numbering, set in the dashboard)
//   seller name, address, VAT no ... Stripe account settings + the footer below
//   buyer name, address ............ the Stripe customer, from the client's details
//   what, how much, when ........... the line description (period + instalment)
//   amount before VAT, rate, VAT ... the 25 % tax rate, exclusive
//   F-skatt ........................ footer, only when SELLER.fSkatt is confirmed

import { createHmac, timingSafeEqual } from "node:crypto";
import {
  SELLER, getOnboarding, patchOnboarding, planInvoices,
  type ClientDetails, type OnboardingInvoice, type OnboardingRow, type Terms,
} from "@/lib/client-onboarding";

const key = () => process.env.STRIPE_RESTRICTED_KEY_LIVE || process.env.STRIPE_SECRET_KEY || "";
export const stripeConfigured = () => Boolean(key());

type Params = Record<string, string | number | boolean | null | undefined>;

async function stripe<T = Record<string, unknown>>(method: "GET" | "POST" | "DELETE", path: string, params?: Params): Promise<T> {
  if (!key()) throw new Error("Stripe is not configured on this host (STRIPE_RESTRICTED_KEY_LIVE)");
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) if (v !== undefined && v !== null) body.append(k, String(v));
  const qs = method === "GET" && [...body].length ? `?${body}` : "";
  const res = await fetch(`https://api.stripe.com/v1/${path}${qs}`, {
    method,
    headers: { Authorization: `Bearer ${key()}`, ...(method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
    body: method === "POST" ? body : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } } & T;
  if (!res.ok) throw new Error(`Stripe ${res.status}: ${json.error?.message ?? "request failed"}`);
  return json;
}

const minor = (n: number) => Math.round(n * 100);
const unix = (iso: string) => Math.floor(new Date(iso + "T12:00:00Z").getTime() / 1000);

export function invoiceFooter(t: Partial<Terms>): string {
  return [
    `${SELLER.company} · ${SELLER.person} (${SELLER.form}) · Momsreg.nr ${SELLER.vatNo}`,
    SELLER.fSkatt ? "Godkänd för F-skatt" : "",
    SELLER.bank ? `Betala med banköverföring: ${SELLER.bank}. Ange fakturanumret.` : "",
    `Betalningsvillkor ${t.paymentDays ?? 10} dagar. Dröjsmålsränta enligt räntelagen.`,
  ].filter(Boolean).join("\n");
}

async function ensureTaxRate(pct: number): Promise<string | null> {
  if (!pct) return null;
  const list = await stripe<{ data: { id: string; percentage: number; inclusive: boolean; active: boolean; country: string | null }[] }>("GET", "tax_rates", { active: true, limit: 100 });
  const hit = list.data.find((r) => r.percentage === pct && !r.inclusive && r.country === "SE");
  if (hit) return hit.id;
  const made = await stripe<{ id: string }>("POST", "tax_rates", { display_name: "Moms", percentage: pct, inclusive: false, country: "SE", description: `Svensk moms ${pct} %` });
  return made.id;
}

async function ensureCustomer(row: OnboardingRow, d: ClientDetails, accountName: string): Promise<string> {
  const params: Params = {
    name: d.company || accountName,
    email: d.invoiceEmail,
    "address[line1]": d.address,
    "address[postal_code]": d.postcode,
    "address[city]": d.city,
    "address[country]": "SE",
    "preferred_locales[0]": "sv",
    "metadata[account_id]": row.account_id,
    "metadata[org_no]": d.orgNo,
  };
  // One customer per client, kept on the row and updated in place (24 Nov 2026: the column was never read back, so
  // every rebuild of the drafts left another customer with the same name in Stripe).
  const existing = row.stripe_customer_id;
  if (existing) {
    try {
      await stripe("POST", `customers/${existing}`, params);
      return existing;
    } catch (e) {
      // Deleted in Stripe by hand: make a new one. Anything else is a real error.
      if (!/no such customer/i.test((e as Error).message)) throw e;
    }
  }
  const c = await stripe<{ id: string }>("POST", "customers", params);
  await patchOnboarding(row.account_id, { stripe_customer_id: c.id });
  return c.id;
}

/**
 * Create (or rebuild) the draft invoices the terms imply. Drafts that no longer match the plan are
 * deleted and made again; an invoice that is already open or paid is never touched.
 */
export async function syncDraftInvoices(accountId: string, accountName: string): Promise<OnboardingInvoice[]> {
  const row = await getOnboarding(accountId);
  if (!row) throw new Error("No onboarding row for this account");
  if (!row.details) throw new Error("The client's company details are needed before an invoice can be drafted");
  const t = row.terms;
  // The period runs from the signing day: once signed, the instalments count from that (Stockholm) date.
  const signedOn = row.signed_at ? new Date(row.signed_at).toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm" }) : null;
  const plan = planInvoices(t, signedOn ?? undefined);
  if (!plan.length) throw new Error("The terms are not complete enough to plan the invoices");

  const customer = await ensureCustomer(row, row.details, accountName);
  const taxRate = await ensureTaxRate(t.vatPct ?? 0);
  const currency = (t.currency ?? "SEK").toLowerCase();
  const out: OnboardingInvoice[] = [];

  for (const p of plan) {
    const old = (row.invoices ?? []).find((i) => i.n === p.n);
    if (old && (old.status === "open" || old.status === "paid")) { out.push(old); continue; }
    if (old?.stripeId) await stripe("DELETE", `invoices/${old.stripeId}`).catch(() => undefined);

    const inv = await stripe<{ id: string }>("POST", "invoices", {
      customer,
      collection_method: "send_invoice",
      due_date: Math.max(unix(p.dueOn), Math.floor(Date.now() / 1000) + 3600) + (t.paymentDays ?? 10) * 86400,
      auto_advance: false,
      "automatic_tax[enabled]": false,
      currency,
      footer: invoiceFooter(t),
      "custom_fields[0][name]": "Org.nr köpare",
      "custom_fields[0][value]": row.details.orgNo || "-",
      "custom_fields[1][name]": "Avser",
      "custom_fields[1][value]": `Betalning ${p.n} av ${plan.length}`,
      "metadata[account_id]": accountId,
      "metadata[instalment]": p.n,
      ...(taxRate ? { "default_tax_rates[0]": taxRate } : {}),
    });
    await stripe("POST", "invoiceitems", {
      customer,
      invoice: inv.id,
      amount: minor(p.amountExVat),
      currency,
      description: `Varumärke och marknadsföring, ${t.periodDays ?? 90} dagar från ${signedOn ? signedOn : "avtalets undertecknande"}. Betalning ${p.n} av ${plan.length}.`,
    });
    out.push({ ...p, status: "draft", stripeId: inv.id });
  }
  await patchOnboarding(accountId, { invoices: out });
  return out;
}

/** What Stripe itself says a draft will look like: totals, tax, seller name, and the PDF once finalised. */
export async function readInvoice(stripeId: string) {
  const i = await stripe<{
    id: string; status: string; number: string | null; total: number; subtotal: number; tax: number | null; currency: string;
    account_name: string | null; account_tax_ids: unknown[] | null; footer: string | null; due_date: number | null;
    hosted_invoice_url: string | null; invoice_pdf: string | null; customer_name: string | null; customer_address: Record<string, string | null> | null;
    total_tax_amounts?: { amount: number }[];
  }>("GET", `invoices/${stripeId}`);
  const tax = i.tax ?? (i.total_tax_amounts ?? []).reduce((s, x) => s + x.amount, 0);
  return {
    id: i.id, status: i.status, number: i.number, currency: i.currency.toUpperCase(),
    subtotal: i.subtotal / 100, tax: tax / 100, total: i.total / 100,
    sellerName: i.account_name, sellerHasTaxId: Boolean(i.account_tax_ids?.length),
    footer: i.footer, dueOn: i.due_date ? new Date(i.due_date * 1000).toISOString().slice(0, 10) : null,
    hostedUrl: i.hosted_invoice_url, pdfUrl: i.invoice_pdf,
    buyerName: i.customer_name, buyerAddress: i.customer_address,
  };
}

/** Everything a Swedish invoice must carry that this draft is still missing. Empty = it passes. */
export function invoiceProblems(inv: Awaited<ReturnType<typeof readInvoice>>, t: Partial<Terms>): string[] {
  const p: string[] = [];
  if (!inv.sellerName || /instagram/i.test(inv.sellerName)) p.push(`The seller name on the invoice is "${inv.sellerName ?? "empty"}": set the business name in Stripe (Settings → Business → Public details)`);
  // The footer prints "Momsreg.nr …" on every invoice, which is what the law asks for; Stripe's own tax-ID field is a second place.
  if (!inv.sellerHasTaxId && !(inv.footer ?? "").includes(SELLER.vatNo)) p.push("Your VAT number is not on the invoice: add it in Stripe (Settings → Business → Tax details)");
  if (!inv.buyerName) p.push("The buyer's name is missing");
  if (!inv.buyerAddress?.line1 || !inv.buyerAddress?.postal_code) p.push("The buyer's address is incomplete");
  if ((t.vatPct ?? 0) > 0 && Math.abs(inv.tax - (inv.subtotal * (t.vatPct ?? 0)) / 100) > 0.5) p.push(`VAT on the invoice is ${inv.tax}, expected ${(inv.subtotal * (t.vatPct ?? 0)) / 100}`);
  if (!SELLER.fSkatt) p.push("The F-skatt line is not printed (not confirmed yet)");
  return p;
}

/** Make one instalment payable: Stripe assigns the number and the pay page. Never emails by itself. */
export async function finalizeInstalment(accountId: string, n: number): Promise<OnboardingInvoice> {
  const row = await getOnboarding(accountId);
  const inv = row?.invoices?.find((i) => i.n === n);
  if (!row || !inv?.stripeId) throw new Error(`Instalment ${n} has no draft in Stripe`);
  if (inv.status === "open" || inv.status === "paid") return inv;
  const f = await stripe<{ number: string; hosted_invoice_url: string; invoice_pdf: string }>("POST", `invoices/${inv.stripeId}/finalize`, { auto_advance: false });
  const next: OnboardingInvoice = { ...inv, status: "open", number: f.number, hostedUrl: f.hosted_invoice_url, pdfUrl: f.invoice_pdf };
  await patchOnboarding(accountId, { invoices: row.invoices.map((i) => (i.n === n ? next : i)) });
  return next;
}

/** Adam saw the money land in Nordea: mark the invoice paid outside Stripe. */
export async function markPaidByBank(accountId: string, n: number): Promise<void> {
  const row = await getOnboarding(accountId);
  const inv = row?.invoices?.find((i) => i.n === n);
  if (!row || !inv?.stripeId) throw new Error(`Instalment ${n} has no invoice in Stripe`);
  if (inv.status !== "open") throw new Error(`Instalment ${n} is ${inv.status}, not open`);
  await stripe("POST", `invoices/${inv.stripeId}/pay`, { paid_out_of_band: true });
  await setPaid(accountId, n, "bank");
}

export async function setPaid(accountId: string, n: number, via: "card" | "bank"): Promise<void> {
  const row = await getOnboarding(accountId);
  if (!row) return;
  await patchOnboarding(accountId, {
    invoices: row.invoices.map((i) => (i.n === n ? { ...i, status: "paid", paidAt: new Date().toISOString(), paidVia: via } : i)),
  });
}

/** Instalments whose date has come are made payable. Called from the hourly cron. */
export async function finalizeDueInstalments(accountId: string): Promise<number[]> {
  const row = await getOnboarding(accountId);
  if (!row?.signed_at) return [];
  const today = new Date().toISOString().slice(0, 10);
  const due = row.invoices.filter((i) => i.status === "draft" && i.stripeId && i.dueOn <= today).map((i) => i.n);
  for (const n of due) {
    await finalizeInstalment(accountId, n);
    // Stripe emails nobody (auto_advance is off on purpose) and the client's steps are long done by now, so a later
    // instalment opened in silence: Adam is told, and their portal shows the pay button (OnboardingSteps).
    if (n > 1) {
      try {
        const { db } = await import("@/lib/db");
        const { data } = await db.from("accounts").select("name").eq("id", accountId).maybeSingle();
        const name = (data as { name: string } | null)?.name ?? "The client";
        const { ensureTodo } = await import("@/lib/path-todos");
        await ensureTodo(accountId, { text: `${name}: invoice ${n} of ${row.invoices.length} is payable now. Send them their portal link, the pay button is on it`, dueInDays: 0, priority: "urgent" });
      } catch { /* the to-do is a courtesy */ }
    }
  }
  return due;
}

/** Stripe's webhook signature (t=…,v1=…): HMAC-SHA256 of `${t}.${body}`, five-minute window. */
export function verifyWebhook(body: string, header: string | null, secret: string): boolean {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=") as [string, string]));
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > 300 || !parts.v1) return false;
  const want = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  const a = Buffer.from(want), b = Buffer.from(parts.v1);
  return a.length === b.length && timingSafeEqual(a, b);
}
