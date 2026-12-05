import { NextResponse } from "next/server";
import { recordDropped, recordSigned, verifyEsignWebhook } from "@/lib/esignatures";

// eSignatures tells the hub what happened to a client's agreement (lib/esignatures.ts). PUBLIC by
// necessity; the X-Signature-SHA256 HMAC is the authentication. An unsigned body changes nothing.
// A non-2xx is retried by eSignatures every hour, six times, so a failure here is not lost.
export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyEsignWebhook(raw, req.headers.get("x-signature-sha256"))) {
    console.error(`esignatures webhook: bad signature (header ${req.headers.get("x-signature-sha256")?.length ?? 0} chars)`);
    return NextResponse.json({ error: "bad signature" }, { status: 400 });
  }
  const event = JSON.parse(raw) as { status?: string; data?: { contract?: { id: string } & Record<string, unknown> } };
  const c = event.data?.contract as Parameters<typeof recordSigned>[0] | undefined;
  console.log(`esignatures webhook: ${event.status} ${c?.id ?? "-"} (signature ok)`);
  if (!c?.id) return NextResponse.json({ received: true });
  try {
    if (event.status === "contract-signed") await recordSigned(c);
    else if (event.status === "signer-declined") await recordDropped(c, "declined");
    else if (event.status === "contract-withdrawn") await recordDropped(c, "withdrawn");
  } catch (e) {
    console.error("esignatures webhook:", (e as Error).message);
    return NextResponse.json({ error: "failed" }, { status: 500 });
  }
  return NextResponse.json({ received: true });
}
