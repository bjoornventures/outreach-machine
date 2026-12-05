import { route, ok, fail } from "@/lib/api";
import { db } from "@/lib/db";
import {
  waMessage, waStepLabel, waAdvance, waAttachment, WA_NAMED_STEPS, type WaLanguage,
} from "@/lib/whatsapp-followup";

export const runtime = "nodejs";

interface WaRow {
  id: string; full_name: string; company: string | null; headline: string | null;
  language: string | null; whatsapp: string; whatsapp_at: string | null;
  wa_step: number; wa_status: string | null; wa_next_at: string | null;
  wa_page_url: string | null; wa_note: string | null; linkedin_url: string | null;
}

/**
 * GET /api/whatsapp — the nurture queue.
 *
 * `?due=1` (the default) is the work: everyone whose next check-in has come due. `?all=1` is the
 * roster, because the roster is itself the point — Alessandro's mechanic is "if you have 20 or 30
 * people on WhatsApp", so the count of active numbers is a number Adam should be able to see
 * going up, not a side effect of a filter.
 */
export const GET = route(async (req) => {
  const p = new URL(req.url).searchParams;
  const all = p.get("all") === "1";

  let q = db.from("contacts")
    .select("id, full_name, company, headline, language, whatsapp, whatsapp_at, wa_step, wa_status, wa_next_at, wa_page_url, wa_note, linkedin_url")
    .not("whatsapp", "is", null)
    .order("wa_next_at", { ascending: true, nullsFirst: false });

  if (!all) q = q.eq("wa_status", "active").lte("wa_next_at", new Date().toISOString());

  const { data, error } = await q;
  if (error) return fail(error.message, 500);

  const rows = (data ?? []) as WaRow[];
  return ok({
    count: rows.length,
    // The roster size, always — see the note above. Counted separately so the due list can be
    // empty without the number he is actually building disappearing off the screen.
    roster: all ? rows.filter((r) => r.wa_status === "active").length : undefined,
    people: rows.map((r) => {
      const lang: WaLanguage = r.language === "sv" ? "sv" : "en";
      // Step 0 is the one step with a prerequisite: there is nothing to send until the page
      // exists. Say so on the card rather than handing over a message with an empty link in it.
      const blocked = r.wa_step === 0 && !r.wa_page_url;
      return {
        id: r.id, full_name: r.full_name, company: r.company, headline: r.headline,
        whatsapp: r.whatsapp, linkedin_url: r.linkedin_url,
        step: r.wa_step, status: r.wa_status, next_at: r.wa_next_at,
        page_url: r.wa_page_url, note: r.wa_note, language: lang,
        label: waStepLabel(r.wa_step, lang),
        nurturing: r.wa_step >= WA_NAMED_STEPS,
        blocked,
        message: blocked ? null : waMessage(r.wa_step, r.full_name, lang, r.wa_page_url),
        // Set when the step is a GIF rather than text. The card shows what to search for in
        // WhatsApp's own GIF picker; there is nothing to copy and nothing for this app to host.
        attach: blocked ? null : waAttachment(r.wa_step),
      };
    }),
  });
});

/**
 * POST /api/whatsapp — the two things that happen to a person in the nurture.
 *
 *   { id, action: "sent" }                  → advance a step, schedule the next check-in
 *   { id, status: "replied"|"booked"|"stopped"|"active" }
 *   { id, page_url }                        → record the page so step 0 can go out
 *   { id, note }
 *
 * "sent" advances rather than setting a date directly, so the gap can never be applied in two
 * places and drift — waAdvance is the single definition of what happens after a message goes out.
 */
export const POST = route(async (req) => {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const id = typeof body.id === "string" ? body.id : "";
  if (!id) return fail("id is required", 400);

  const patch: Record<string, unknown> = {};

  if (body.action === "sent") {
    const { data: cur, error } = await db
      .from("contacts").select("wa_step, wa_page_url").eq("id", id).single();
    if (error) return fail(error.message, 500);
    const step = (cur as { wa_step: number }).wa_step ?? 0;
    if (step === 0 && !(cur as { wa_page_url: string | null }).wa_page_url) {
      return fail("There is no page to send yet — add the link first.", 400);
    }
    Object.assign(patch, waAdvance(step));
    patch.last_outbound_at = new Date().toISOString();
  }

  if (typeof body.status === "string") {
    if (!["active", "replied", "booked", "stopped"].includes(body.status)) {
      return fail("unknown status", 400);
    }
    patch.wa_status = body.status;
    // A reply is inbound, and it is the whole point of the weekly check-in — record it so the
    // funnel can attribute a booking to WhatsApp rather than to whatever touched them last.
    if (body.status === "replied") patch.last_inbound_at = new Date().toISOString();
    // Booked and stopped both leave the queue; neither should keep coming due.
    if (body.status === "booked" || body.status === "stopped") patch.wa_next_at = null;
  }

  if (body.page_url !== undefined) patch.wa_page_url = (body.page_url as string | null) || null;
  if (body.note !== undefined) patch.wa_note = (body.note as string | null) || null;

  if (!Object.keys(patch).length) return fail("nothing to update", 400);

  const { data, error } = await db.from("contacts").update(patch).eq("id", id).select().single();
  if (error) return fail(error.message, 500);
  return ok({ ok: true, contact: data });
});
