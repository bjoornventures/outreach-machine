import { NextResponse } from "next/server";
import { setPaid, verifyWebhook } from "@/lib/stripe-invoices";

// Stripe tells the hub an invoice was paid, so the client's payment step ticks by itself.
// PUBLIC by necessity; the signature is the authentication. An unsigned or stale body gets a 400
// and changes nothing.
export const runtime = "nodejs";

export async function POST(req: Request) {
  const body = await req.text();
  const secret = process.env.STRIPE_WEBHOOK_SECRET ?? "";
  if (!verifyWebhook(body, req.headers.get("stripe-signature"), secret)) {
    return NextResponse.json({ error: "bad signature" }, { status: 400 });
  }
  const event = JSON.parse(body) as { type: string; data: { object: { metadata?: Record<string, string>; paid_out_of_band?: boolean } } };
  if (event.type === "invoice.paid") {
    const inv = event.data.object;
    const accountId = inv.metadata?.account_id;
    const n = Number(inv.metadata?.instalment);
    // An invoice Adam marked paid by hand arrives here too: keep "bank" as he recorded it.
    if (accountId && n && !inv.paid_out_of_band) await setPaid(accountId, n, "card");
  }
  return NextResponse.json({ received: true });
}
