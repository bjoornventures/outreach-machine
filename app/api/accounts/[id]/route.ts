import { NextResponse } from "next/server";
import { normalizeContactPatch, cleanEmails, cleanLinks } from "@/lib/contact-fields";
import { todosOnConvert } from "@/lib/path-todos";
import { markContactClient } from "@/lib/account-contact";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";
import { getAccount, getAccountDeals, getAccountRevenue } from "@/lib/accounts";
import { computeMrr, collectedInMonth, pipelineValue, dominantCurrency } from "@/lib/money";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;

  const account = await getAccount(id);
  if (!account) return NextResponse.json({ error: "not found" }, { status: 404 });

  const [deals, revenue, meetingsRes] = await Promise.all([
    getAccountDeals(id),
    getAccountRevenue(id),
    // Processed meetings carry a happiness score → aggregate into a Stimmung reading.
    db.from("meetings")
      .select("happiness, summary, meeting_date")
      .eq("account_id", id)
      .eq("status", "processed")
      .not("happiness", "is", null)
      .order("meeting_date", { ascending: false }),
  ]);

  const scored = (meetingsRes.data ?? []) as { happiness: number; summary: string | null; meeting_date: string | null }[];
  const sentiment = scored.length
    ? {
        score: Math.round((scored.reduce((s, m) => s + Number(m.happiness), 0) / scored.length) * 10) / 10,
        count: scored.length,
        latest_summary: scored[0]?.summary ?? null,
      }
    : null;

  return NextResponse.json({
    account,
    deals,
    revenue,
    sentiment,
    money: {
      mrr: computeMrr(deals),
      collected_this_month: collectedInMonth(revenue),
      pipeline: pipelineValue(deals),
      lifetime: revenue.reduce((s, r) => s + Number(r.amount), 0),
      currency: dominantCurrency(deals),
    },
  });
}

const PATCHABLE = new Set([
  "name", "company", "email", "linkedin_url", "website", "instagram_handle",
  "telegram_channel", "whatsapp", "phone", "facebook_url", "youtube_handle", "tiktok_handle",
  // 0054: the addresses beyond `email` and the links with no field of their own (Skool, a community)
  "emails", "links",
  "vault_folder", "bjoorn_client_slug", "status", "kind",
  "notes", "last_touch_at",
  // Prospect pipeline (0012). `language` decides the language of the call prep, every brand document
  // and the concept site, so it has to be editable from the prospect page.
  "language",
]);

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    if (PATCHABLE.has(k)) patch[k] = v === "" ? null : v;
  }
  if (!Object.keys(patch).length) return NextResponse.json({ error: "nothing to update" }, { status: 400 });
  // A pasted Instagram link becomes the handle, "00 46…" becomes "+46…", whichever box it came from.
  Object.assign(patch, normalizeContactPatch(patch));
  if ("emails" in patch) patch.emails = cleanEmails(patch.emails, typeof patch.email === "string" ? patch.email : null);
  if ("links" in patch) patch.links = cleanLinks(patch.links);

  // Read the CURRENT kind before writing, so we can tell a genuine promotion from a re-save. Without
  // this, every PATCH on a client would look like "they just became a client" and re-run provisioning
  // on every field edit — harmless (it is idempotent) but a Drive round-trip per keystroke.
  const { data: before } = await db.from("accounts").select("kind").eq("id", id).single();
  const wasClient = (before as { kind: string } | null)?.kind === "client";

  const { data, error } = await db.from("accounts").update(patch).eq("id", id).select("*").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // ── prospect → client is one transition ────────────────────────────────────
  // Signing a client should not also be a checklist. The moment `kind` flips, the client's workspace
  // is provisioned: portal token, canonical Drive tree, vault folder (see lib/provision-client.ts).
  //
  // Deliberately AFTER the update and deliberately swallowing everything: the status change is the
  // user's actual intent and it has already committed. A Drive outage must never surface as "saving
  // failed" on a change that in fact succeeded — the outcome is reported alongside the account
  // instead, and POST /api/accounts/[id]/provision re-runs it once Drive is back.
  let provision: unknown = undefined;
  if (!wasClient && patch.kind === "client") {
    // The morning-after list: agreement, invoice, kick-off. And the person is a client now too.
    try {
      const row = data as { name?: string; contact_id?: string | null } | null;
      await todosOnConvert(id, row?.name ?? "the new client");
      await markContactClient(row?.contact_id ?? null);
    } catch (e) { console.error("convert todos:", (e as Error).message); }
    try {
      const { provisionClient } = await import("@/lib/provision-client");
      provision = await provisionClient(id);
    } catch (e) {
      provision = { ok: false, steps: {}, error: String(e instanceof Error ? e.message : e) };
    }
  }

  return NextResponse.json(provision ? { ...(data as object), provision } : data);
}

/**
 * DELETE /api/accounts/[id]?lead=unbook|disqualify|keep&force=1
 *
 * ── WHY THE LEAD HAS TO BE RESOLVED TOO ──────────────────────────────────────
 *
 * GET /api/prospects runs reconcileBookedProspects() on every load: every lead with
 * `leads.status = 'call_booked'` and no account gets one created. That sweep exists so a booked call
 * can never go missing — but it also means deleting the account alone is not a deletion. The row is
 * back on the next page load, which is exactly what kept happening with BMG TRADA: the account was
 * removed, the LEAD was still marked call_booked, and the sweep faithfully rebuilt it.
 *
 * So removing a prospect always says something about the lead they came from:
 *   unbook     — they never actually booked. Back to `message_sent`, stays in the LinkedIn funnel.
 *   disqualify — not a fit at all. Out of the funnel entirely, never sourced or worked again.
 *   keep       — leave the lead alone. Honest, but it WILL come back; only for a manual re-add.
 *
 * The lead is resolved BEFORE the account is deleted. If that write fails we stop with everything
 * still consistent, rather than deleting an account that's about to be resurrected.
 */
export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const url = new URL(req.url);
  const leadAction = url.searchParams.get("lead") ?? "unbook";
  const force = url.searchParams.get("force") === "1";

  const { data: acc } = await db
    .from("accounts").select("id, name, kind, outreach_lead_id, vault_folder").eq("id", id).single();
  const account = acc as
    { id: string; name: string; kind: string; outreach_lead_id: string | null; vault_folder: string | null } | null;
  if (!account) return NextResponse.json({ error: "account not found" }, { status: 404 });

  // Two things are never quietly destroyed: a client, and anything with money attached. Both are
  // recoverable only by hand, so they need a deliberate second click rather than a confirm dialog.
  if (!force) {
    const blockers: string[] = [];
    if (account.kind === "client") blockers.push("this is a CLIENT, not a prospect");
    const [{ count: deals }, { count: revenue }] = await Promise.all([
      db.from("deals").select("id", { count: "exact", head: true }).eq("account_id", id),
      db.from("revenue").select("id", { count: "exact", head: true }).eq("account_id", id),
    ]);
    if (deals) blockers.push(`${deals} deal${deals === 1 ? "" : "s"}`);
    if (revenue) blockers.push(`${revenue} revenue row${revenue === 1 ? "" : "s"}`);
    if (blockers.length) {
      return NextResponse.json(
        { error: `Not removed — ${blockers.join(" and ")} attached.`, blockers, needsForce: true },
        { status: 409 },
      );
    }
  }

  // The lead first. See the comment above: this is what makes the deletion stick.
  if (account.outreach_lead_id && leadAction !== "keep") {
    // `message_sent` is the same demotion resumeContact() uses when a booked call falls through —
    // one definition of "un-book", so the follow-up sequence treats them the way it always has.
    const status = leadAction === "disqualify" ? "disqualified" : "message_sent";
    const { error } = await db.from("leads").update({ status }).eq("id", account.outreach_lead_id);
    if (error) {
      return NextResponse.json(
        { error: `Couldn’t update the lead, so nothing was removed (it would just come back): ${error.message}` },
        { status: 500 },
      );
    }
  }

  // Release this account's meetings back to "unmatched" BEFORE deleting. The FK is ON DELETE SET NULL,
  // so otherwise they'd keep status="matched" with a null account_id — processPending picks them up
  // every hour, errors "meeting has no account", and they never re-match (matchUnmatched only looks at
  // "unmatched"). Resetting them makes them eligible for re-matching to another account instead.
  await db.from("meetings")
    .update({ status: "unmatched", account_id: null })
    .eq("account_id", id)
    .in("status", ["matched", "processed"]);

  const { error } = await db.from("accounts").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // The vault folder is left on disk on purpose — it may hold call notes, a plan, or brand documents
  // written by hand, and a CRM row is not worth deleting someone's writing over. Returned so the UI
  // can say where it is.
  return NextResponse.json({ ok: true, name: account.name, vault_folder: account.vault_folder });
}
