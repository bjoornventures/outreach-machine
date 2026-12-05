import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  getOnboarding, partyOf, patchOnboarding, renderAgreement, sha, stepsFor, type ClientDetails,
} from "@/lib/client-onboarding";
import { portalOnboardingFor } from "@/lib/portal-onboarding";
import { afterSigned, esignConfigured, startSigning } from "@/lib/esignatures";

// PUBLIC, token-gated: the client's own actions in their onboarding steps. The portal token is the
// credential (lib/portal.ts), a bad one gets the same plain 404 as everywhere else, and nothing
// here works until Adam has sent the onboarding (sent_at).
export const runtime = "nodejs";
export const maxDuration = 60;

const clean = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);

/** A step broke on the hub's side while the client was in it: an urgent to-do for Adam. Never throws. */
async function tellAdam(accountId: string, text: string): Promise<void> {
  try {
    const { ensureTodo } = await import("@/lib/path-todos");
    await ensureTodo(accountId, { text, dueInDays: 0, priority: "urgent" });
  } catch { /* the client's own message still goes out */ }
}

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  if (!token || token.length < 16 || token.length > 128 || !/^[A-Za-z0-9_-]+$/.test(token)) return NextResponse.json({ error: "not found" }, { status: 404 });
  const { data } = await db.from("accounts").select("id, name, email, language, kind").eq("portal_token", token).maybeSingle();
  const account = data as { id: string; name: string; email: string | null; language: string | null; kind: string } | null;
  if (!account || account.kind !== "client") return NextResponse.json({ error: "not found" }, { status: 404 });
  const row = await getOnboarding(account.id);
  if (!row?.sent_at) return NextResponse.json({ error: "not found" }, { status: 404 });

  const party = partyOf(account);
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const steps = stepsFor(row);
  const isOpen = (k: string) => steps.find((s) => s.key === k)?.open;

  try {
    switch (b.action) {
      case "details": {
        if (row.signed_at) throw new Error("Avtalet är redan signerat.");
        const d = (b.details ?? {}) as Record<string, unknown>;
        const details: ClientDetails = {
          company: clean(d.company), orgNo: clean(d.orgNo, 20), address: clean(d.address), postcode: clean(d.postcode, 10),
          city: clean(d.city, 80), vatRegistered: d.vatRegistered !== false, invoiceEmail: clean(d.invoiceEmail), signerName: clean(d.signerName, 120),
        };
        const missing = (["company", "orgNo", "address", "postcode", "city", "invoiceEmail", "signerName"] as const).filter((k) => !details[k]);
        if (missing.length) throw new Error("Fyll i alla fält.");
        if (!/^\S+@\S+\.\S+$/.test(details.invoiceEmail)) throw new Error("Mejladressen ser inte rätt ut.");
        await patchOnboarding(account.id, { details, details_at: new Date().toISOString() });
        // The drafts carry the buyer's name and address: rebuild them on the confirmed details.
        try {
          const { stripeConfigured, syncDraftInvoices } = await import("@/lib/stripe-invoices");
          if (stripeConfigured()) await syncDraftInvoices(account.id, account.name);
        } catch (e) { console.error("onboarding details → drafts:", (e as Error).message); }
        break;
      }
      case "sign": {
        if (!isOpen("sign")) throw new Error("Det här steget är inte öppet.");
        // With eSignatures on, the only way to sign is there: a typed name would skip the signed PDF.
        if (esignConfigured()) throw new Error("Signera med knappen i steg 2.");
        const name = clean(b.name, 120);
        if (!name || b.accept !== true) throw new Error("Skriv ditt namn och kryssa i rutan.");
        // What is signed is frozen here, byte for byte. The hash is what the signature binds to.
        const html = renderAgreement(row.terms, party, row.details);
        const hash = sha(html);
        const at = new Date().toISOString();
        const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || null;
        await patchOnboarding(account.id, {
          agreement_html: html, agreement_hash: hash, signed_at: at,
          signature: { name, at, ip, ua: (req.headers.get("user-agent") ?? "").slice(0, 300) || null, hash },
        });
        await afterSigned(account.id, account.name);
        break;
      }
      case "esign_start": {
        // Step 2 with eSignatures: the contract for the agreement as it stands, and its sign page.
        if (!isOpen("sign")) throw new Error("Det här steget är inte öppet.");
        if (!esignConfigured()) throw new Error("Signeringen är inte igång. Hör av dig till Adam.");
        try {
          return NextResponse.json({ signUrl: await startSigning(row, party, token) });
        } catch (e) {
          // startSigning's own refusals are written for the client. A failure at eSignatures is not: they get one
          // plain Swedish line, and Adam gets the real error on his list the same minute.
          const m = (e as Error).message;
          if (/^(Avtalet är redan signerat|Fyll i och spara)/.test(m)) throw e;
          await tellAdam(account.id, `${account.name} could not start signing in their portal: ${m.slice(0, 200)}`);
          throw new Error("Signeringen gick inte att starta just nu. Försök igen om en stund, eller hör av dig till Adam.");
        }
      }
      case "upload_start": {
        // One file, dropped on the page: open a Drive session for it in their upload folder and
        // let the browser send the bytes to Google itself.
        if (!isOpen("upload") && !row.uploads_done_at) throw new Error("Det här steget är inte öppet.");
        const name = clean(b.name, 180).replace(/[\\/]+/g, "_");
        const size = Number(b.size);
        const type = clean(b.type, 100) || "application/octet-stream";
        if (!name || !Number.isFinite(size) || size <= 0) throw new Error("Filen gick inte att läsa.");
        try {
          const { ensureUploadFolder } = await import("@/lib/client-uploads");
          const { ensureFolder, startResumableUpload } = await import("@/lib/onboarding/google-drive");
          const up = await ensureUploadFolder(account.id);
          const folder = type.startsWith("image/") ? up.subfolders["Photos of you"]
            : type.startsWith("video/") ? (await ensureFolder("Videos and B-roll", up.folderId)).id
            : up.subfolders["Documents"];
          const origin = req.headers.get("origin") || new URL(req.url).origin;
          return NextResponse.json({ uploadUrl: await startResumableUpload(name, type, size, folder ?? up.folderId, origin) });
        } catch (e) {
          // Google's and the hub's own errors are English and mean nothing to the client: one Swedish line for
          // them, the real error on Adam's list (once, while it is open).
          await tellAdam(account.id, `${account.name} could not upload a file in their portal: ${(e as Error).message.slice(0, 200)}`);
          throw new Error("Uppladdningen gick inte att starta. Lägg filen i din Google Drive-mapp i stället, eller hör av dig till Adam.");
        }
      }
      case "uploads_done": {
        if (!isOpen("upload")) throw new Error("Det här steget är inte öppet.");
        await patchOnboarding(account.id, { uploads_done_at: new Date().toISOString() });
        break;
      }
      case "booked": {
        if (!isOpen("book")) throw new Error("Det här steget är inte öppet.");
        await patchOnboarding(account.id, { call_booked_at: new Date().toISOString(), call_booking: (b.booking as Record<string, unknown>) ?? {} });
        break;
      }
      case "status":
        // The page asks now and then: this is also when we look at Cal.com for their booking.
        if (isOpen("book")) { const { syncOnboardingBooking } = await import("@/lib/client-onboarding"); await syncOnboardingBooking(row, party); }
        break;
      default:
        return NextResponse.json({ error: "bad request" }, { status: 400 });
    }
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
  return NextResponse.json(await portalOnboardingFor(account.id, party, false));
}
