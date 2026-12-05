"use client";

// Adam's review before anything reaches a new client: terms → agreement → invoices → payment →
// portal → message. Each part is approved by itself; Send stays locked until all six are, and a
// change after an approval withdraws it (the server compares hashes, not this screen).

import { useCallback, useEffect, useState } from "react";
import { Check, Copy, ExternalLink, Lock } from "lucide-react";
import { jget, jpost } from "@/lib/clientapi";
import type { ClientDetails, OnboardingInvoice, ReviewPart, ReviewState, Step, Terms } from "@/lib/client-onboarding";

interface InvoiceCheck { n: number; status: string; number: string | null; subtotal: number; tax: number; total: number; currency: string; sellerName: string | null; sellerHasTaxId: boolean; buyerName: string | null; dueOn: string | null; hostedUrl: string | null; pdfUrl: string | null; problems: string[] }
interface View {
  account: { id: string; name: string; kind: string; email: string | null };
  terms: Partial<Terms>; termsGaps: string[]; details: ClientDetails | null;
  plan: OnboardingInvoice[]; invoices: OnboardingInvoice[]; invoiceChecks: InvoiceCheck[];
  stripe: { configured: boolean; error: string | null };
  agreementHtml: string; message: string; portalUrl: string; previewUrl: string; weeklyCallLink: string; questions: { asked: number; skipped: { question: string; answer: string }[] };
  seller: { fSkatt: boolean; bank: boolean; vatNo: string };
  review: ReviewState[]; allApproved: boolean; sentAt: string | null; signedAt: string | null;
  signature: { name: string; at: string } | null; steps: Step[];
}

const LISTS: [keyof Terms, string][] = [
  ["scope", "What you do (one per line)"], ["outOfScope", "Not included"], ["clientDuties", "What they do"], ["adamDuties", "What you commit to"], ["other", "Other things agreed"],
];
const PART_TITLE: Record<ReviewPart, string> = { terms: "1 · Terms", agreement: "2 · Agreement", invoices: "3 · Invoices", payment: "4 · Payment", portal: "5 · Portal", message: "6 · Message" };
const STEP_NAME: Record<string, string> = { details: "Details", sign: "Signed", questions: "Questions answered", pay: "Paid", upload: "Uploaded", book: "Call booked" };
// Öre are kept when there are any, so "amount + VAT = total" adds up on screen (79 000 in three is 26 333 + 6 583,25).
const kr = (n: number, c = "SEK") => `${(Math.abs(n - Math.round(n)) < 0.005 ? Math.round(n).toLocaleString("sv-SE") : n.toLocaleString("sv-SE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }))} ${c === "SEK" ? "kr" : c}`;

export default function OnboardingReview({ accountId }: { accountId: string }) {
  const [v, setV] = useState<View | null>(null);
  const [t, setT] = useState<Partial<Terms>>({});
  const [d, setD] = useState<ClientDetails>({ company: "", orgNo: "", address: "", postcode: "", city: "", vatRegistered: true, invoiceEmail: "", signerName: "" });
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const url = `/api/accounts/${accountId}/onboarding-flow`;

  const take = useCallback((x: View) => { setV(x); setT(x.terms); setMsg(x.message); if (x.details) setD(x.details); }, []);
  useEffect(() => { jget<View>(url).then(take).catch((e) => setErr(String(e.message ?? e))); }, [url, take]);

  const run = async (action: string, body: Record<string, unknown> = {}) => {
    setBusy(action + (body.part ?? "")); setErr(null);
    try { take(await jpost<View>(url, { action, ...body })); } catch (e) { setErr(String((e as Error).message ?? e)); } finally { setBusy(null); }
  };

  if (!v) return <p className="p-6 text-[13px] text-[var(--faint)]">{err ?? "Loading…"}</p>;
  const st = (p: ReviewPart) => v.review.find((r) => r.part === p)!;
  const src = (k: string) => v.terms.sources?.[k];
  const input = "w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-2.5 py-2 text-[13px] text-[var(--text)] outline-none focus:border-[var(--text)]";
  const btn = "inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] px-3 py-1.5 text-[12px] text-[var(--text)] hover:border-[var(--text)] disabled:opacity-40";
  const primary = "inline-flex items-center gap-1.5 rounded-md bg-[var(--text)] px-3.5 py-2 text-[12px] font-medium [color:var(--bg)]! disabled:opacity-40";

  const num = (k: keyof Terms, label: string, suffix = "") => (
    <label className="block">
      <span className="mb-1 block text-[11px] text-[var(--faint)]">{label}{suffix && ` (${suffix})`}</span>
      <input className={input} type={k === "startDate" ? "date" : "number"} value={(t[k] as string | number | undefined) ?? ""} onChange={(e) => setT({ ...t, [k]: k === "startDate" ? e.target.value : e.target.value === "" ? undefined : Number(e.target.value) })} />
      {src(k) && <span className="mt-1 block text-[11px] italic text-[var(--dim)]">“{src(k)!.quote}” {src(k)!.at ?? ""}</span>}
    </label>
  );
  const text = (k: keyof Terms, label: string) => (
    <label className="block sm:col-span-3">
      <span className="mb-1 block text-[11px] text-[var(--faint)]">{label}</span>
      <textarea className={input} rows={2} value={(t[k] as string | undefined) ?? ""} onChange={(e) => setT({ ...t, [k]: e.target.value })} />
      {src(k) && <span className="mt-1 block text-[11px] italic text-[var(--dim)]">“{src(k)!.quote}” {src(k)!.at ?? ""}</span>}
    </label>
  );

  // A function, not a component: a component declared in here would remount on every keystroke.
  const renderPart = (part: ReviewPart, children: React.ReactNode) => {
    const s = st(part);
    return (
      <section key={part} className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="flex-1 text-[14px] font-semibold">{PART_TITLE[part]}</h2>
          {s.approved
            ? <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--good)]"><Check size={13} /> Approved</span>
            : <button className={primary} disabled={Boolean(busy) || s.blockers.length > 0} onClick={() => void run("approve", { part })}>Approve</button>}
        </div>
        {s.blockers.length > 0 && <ul className="mt-2 space-y-0.5 text-[12px] text-[var(--ember)]">{s.blockers.map((b) => <li key={b}>· {b}</li>)}</ul>}
        <div className="mt-4">{children}</div>
      </section>
    );
  };

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-6">
      <div>
        <h1 className="text-[20px] font-semibold tracking-tight">Onboarding · {v.account.name}</h1>
        <p className="mt-1 text-[13px] text-[var(--muted)]">Nothing reaches {v.account.name.split(" ")[0]} until all six parts are approved. Changing a part after approving it removes the approval.</p>
      </div>
      {err && <p className="rounded-md border border-[var(--bad)]/40 bg-[var(--bad-soft)] px-3 py-2 text-[13px]">{err}</p>}

      {v.sentAt && (
        <section className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-5">
          <h2 className="text-[14px] font-semibold">Where they are</h2>
          <div className="mt-3 flex flex-wrap gap-2">
            {v.steps.map((s) => <span key={s.key} className={`rounded-full border px-3 py-1 text-[12px] ${s.done ? "border-[var(--good)] text-[var(--good)]" : s.open ? "border-[var(--text)]" : "border-[var(--line)] text-[var(--faint)]"}`}>{s.done ? "✓ " : ""}{STEP_NAME[s.key]}</span>)}
          </div>
          {v.signature && <p className="mt-3 text-[12px] text-[var(--muted)]">Signed by {v.signature.name}, {new Date(v.signature.at).toLocaleString("sv-SE")}.</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            {v.invoices.filter((i) => i.status === "open").map((i) => <button key={i.n} className={btn} disabled={Boolean(busy)} onClick={() => void run("paid_bank", { n: i.n })}>Instalment {i.n} arrived by bank transfer</button>)}
            {!v.signedAt && <button className={btn} disabled={Boolean(busy)} onClick={() => void run("unsend")}>Withdraw</button>}
          </div>
        </section>
      )}

      {renderPart("terms", <>
        <div className="grid gap-3 sm:grid-cols-3">
          {num("feeExVat", "Fee for the period, excl. VAT")}{num("vatPct", "VAT %")}{num("instalments", "Instalments")}
          {num("periodDays", "Period", "days")}{num("startDate", "Start date")}{num("paymentDays", "Payment terms", "days")}
          {num("commissionPct", "Commission %")}{num("revisionRounds", "Change rounds per piece")}{num("responseHours", "You answer within", "hours")}
          {text("commissionBase", "Commission is taken on")}{text("commissionWhen", "When it is counted and invoiced")}
          {LISTS.map(([k, label]) => (
            <label key={k} className="block sm:col-span-3">
              <span className="mb-1 block text-[11px] text-[var(--faint)]">{label}</span>
              <textarea className={input} rows={Math.max(2, ((t[k] as string[] | undefined) ?? []).length)} value={((t[k] as string[] | undefined) ?? []).join("\n")} onChange={(e) => setT({ ...t, [k]: e.target.value.split("\n").map((x) => x.trim()).filter(Boolean) })} />
            </label>
          ))}
          <label className="flex items-center gap-2 text-[12px] text-[var(--muted)] sm:col-span-3">
            <input type="checkbox" checked={Boolean(t.preliminary)} onChange={(e) => setT({ ...t, preliminary: e.target.checked })} /> Preliminary: a call that can change these is still ahead
          </label>
        </div>
        <button className={`${btn} mt-3`} disabled={Boolean(busy)} onClick={() => void run("terms", { terms: t })}>Save terms</button>

        <h3 className="mt-6 text-[12px] font-semibold uppercase tracking-wider text-[var(--dim)]">Their company (for the agreement and the invoice)</h3>
        <p className="mt-1 text-[12px] text-[var(--faint)]">They confirm these in step 1. Fill them in here to see the real draft invoices before sending.</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          {([["company", "Company"], ["orgNo", "Org. number"], ["invoiceEmail", "Invoice email"], ["address", "Address"], ["postcode", "Postcode"], ["city", "City"], ["signerName", "Signer"]] as const).map(([k, label]) => (
            <label key={k} className="block"><span className="mb-1 block text-[11px] text-[var(--faint)]">{label}</span><input className={input} value={d[k]} onChange={(e) => setD({ ...d, [k]: e.target.value })} /></label>
          ))}
        </div>
        <button className={`${btn} mt-3`} disabled={Boolean(busy)} onClick={() => void run("details", { details: d })}>Save company details</button>
      </>)}

      {renderPart("agreement", <>
        <p className="mb-2 text-[12px] text-[var(--ember)]">Your template has not been read by a lawyer yet. Have it read once before the first client signs.</p>
        <iframe title="Agreement" srcDoc={v.agreementHtml} className="h-[560px] w-full rounded-lg border border-[var(--line)] bg-white" />
      </>)}

      {renderPart("invoices", <>
        <table className="w-full text-[13px]">
          <tbody>
            {v.plan.map((p) => {
              const c = v.invoiceChecks.find((x) => x.n === p.n);
              return (
                <tr key={p.n} className="border-b border-[var(--line)] align-top">
                  <td className="py-2 pr-3">Instalment {p.n}</td>
                  <td className="py-2 pr-3 tabular-nums">{kr(p.amountExVat, t.currency)} + VAT {kr(p.vat, t.currency)} = <b>{kr(p.total, t.currency)}</b></td>
                  <td className="py-2 pr-3 text-[var(--faint)]">invoiced {p.dueOn}</td>
                  <td className="py-2 text-[12px]">
                    {c ? (<>
                      <div>Stripe: {c.status}{c.number ? ` · ${c.number}` : ""} · seller “{c.sellerName ?? "—"}” · total {kr(c.total, c.currency)}</div>
                      {c.problems.map((x) => <div key={x} className="text-[var(--ember)]">· {x}</div>)}
                      {c.pdfUrl && <a className="underline" href={c.pdfUrl} target="_blank" rel="noreferrer">PDF</a>}
                    </>) : <span className="text-[var(--faint)]">no draft yet</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {v.stripe.error && <p className="mt-2 text-[12px] text-[var(--ember)]">Stripe: {v.stripe.error}</p>}
        <button className={`${btn} mt-3`} disabled={Boolean(busy) || !v.stripe.configured || !v.details} onClick={() => void run("drafts")}>
          {busy === "drafts" ? "Creating…" : v.invoices.some((i) => i.stripeId) ? "Rebuild the drafts in Stripe" : "Create the draft invoices in Stripe"}
        </button>
        <p className="mt-2 text-[12px] text-[var(--faint)]">Drafts are never sent or charged. Instalment 1 becomes payable when they sign; the others on their dates.</p>
      </>)}

      {renderPart("payment", <>
        <ul className="space-y-1 text-[13px] text-[var(--muted)]">
          <li>✓ By card: the client pays from the invoice link in their portal, and the step ticks by itself.</li>
          <li>{v.seller.bank ? "✓ By bank transfer: your bank line is printed on the invoice and in their portal. Stripe cannot see a transfer, so when the money has arrived you press “arrived by bank transfer” at the top of this page." : "✗ No bank line (SELLER_BANK_LINE): the client can only pay by card."}</li>
          <li>{v.seller.fSkatt ? "✓" : "✗"} “Godkänd för F-skatt” printed on the invoice</li>
          <li>{v.stripe.configured ? "✓" : "✗"} Card payment through Stripe (the pay page opens when the invoice becomes payable)</li>
          <li>VAT number on your side: {v.seller.vatNo}</li>
        </ul>
      </>)}

      {renderPart("portal", <>
        <a className={btn} href={v.previewUrl} target="_blank" rel="noreferrer">View as client <ExternalLink size={12} /></a>
        <p className="mt-2 text-[12px] text-[var(--faint)]">Onboarding call (one hour): cal.com/{v.weeklyCallLink}</p>
        <p className="mt-2 text-[12px] text-[var(--faint)]">Questionnaire: {v.questions.asked} questions.{v.questions.skipped.length ? ` ${v.questions.skipped.length} left out because they already answered them:` : " None left out."}</p>
        {v.questions.skipped.length > 0 && (
          <ul className="mt-1 space-y-1 text-[12px] text-[var(--faint)]">
            {v.questions.skipped.map((q) => <li key={q.question}>· {q.question} <span className="text-[var(--dim)]">→ “{q.answer}{q.answer.length >= 220 ? "…" : ""}”</span></li>)}
          </ul>
        )}
      </>)}

      {renderPart("message", <>
        <textarea className={input} rows={9} value={msg} onChange={(e) => setMsg(e.target.value)} />
        <div className="mt-2 flex gap-2">
          <button className={btn} disabled={Boolean(busy)} onClick={() => void run("message", { message: msg })}>Save message</button>
          <button className={btn} onClick={() => void navigator.clipboard.writeText(msg)}><Copy size={12} /> Copy</button>
        </div>
      </>)}

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[var(--line)] p-5">
        <button className={primary} disabled={Boolean(busy) || !v.allApproved || Boolean(v.sentAt)} onClick={() => void run("send")}>
          {v.allApproved ? null : <Lock size={12} />} {v.sentAt ? "Opened for the client" : "Open the portal for the client"}
        </button>
        <span className="text-[12px] text-[var(--faint)]">
          {v.sentAt ? `Opened ${new Date(v.sentAt).toLocaleString("sv-SE")}. Send them the message yourself.` : v.allApproved ? "This opens the steps in their portal. You send the message yourself." : `Still to approve: ${v.review.filter((r) => !r.approved).map((r) => r.part).join(", ")}`}
        </span>
      </div>
    </div>
  );
}
