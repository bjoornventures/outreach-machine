import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";
import { getOnboarding, partyOf, renderAgreement } from "@/lib/client-onboarding";

// The agreement as its own page: what the client reads in the signing step and can print or save
// as PDF afterwards. Once signed it serves the frozen copy, never a re-render, with the signing
// record at the foot. Token-gated like the portal; ?preview=1 works with Adam's session only.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const notFound = () => new Response("Not found", { status: 404 });

export async function GET(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  if (!token || token.length < 16 || token.length > 128 || !/^[A-Za-z0-9_-]+$/.test(token)) return notFound();
  const { data } = await db.from("accounts").select("id, name, email, language, kind").eq("portal_token", token).maybeSingle();
  const account = data as { id: string; name: string; email: string | null; language: string | null; kind: string } | null;
  if (!account) return notFound();
  const preview = await isAuthed();
  const row = await getOnboarding(account.id);
  if (!row || (!preview && (account.kind !== "client" || !row.sent_at))) return notFound();

  let html = row.agreement_html ?? renderAgreement(row.terms, partyOf(account), row.details);
  if (row.signature) {
    const s = row.signature;
    const when = new Date(s.at).toLocaleString("sv-SE", { timeZone: "Europe/Stockholm", dateStyle: "long", timeStyle: "short" });
    const a = row.approvals?.agreement?.at;
    const approved = a ? new Date(a).toLocaleString("sv-SE", { timeZone: "Europe/Stockholm", dateStyle: "long", timeStyle: "short" }) : "";
    const record = `<div style="padding:0 44px 44px"><div class="doc"><p style="font-size:9pt;color:#555;border:1px solid #ddd;border-radius:6px;padding:12px 14px;margin:0">
      <b>Signerat elektroniskt</b>${s.via === "esignatures" ? " via eSignatures" : ""} av ${s.name.replace(/</g, "&lt;")} den ${when} (svensk tid).<br>
      ${s.contractId ? `eSignatures avtals-id: ${s.contractId.replace(/</g, "&lt;")}<br>` : ""}
      ${approved ? `Godkänt av Adam Bjöörn för Bjoorn Ventures den ${approved} (svensk tid).<br>` : ""}
      Dokumentets kontrollsumma (SHA-256): ${s.hash}${s.ip ? `<br>IP-adress: ${s.ip}` : ""}</p></div></div>`;
    html = html.replace("</body>", `${record}</body>`);
  }
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "no-store" },
  });
}
