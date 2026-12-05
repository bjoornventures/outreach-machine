import { queueValue } from "@/lib/value-actions";
import { route, ok, fail } from "@/lib/api";
import { getPerson, updatePerson } from "@/lib/people";
import { supabaseAdmin as db } from "@/lib/supabase";
import { getPersonTimeline } from "@/lib/person-timeline";
import { normalizeContactPatch } from "@/lib/contact-fields";

export const runtime = "nodejs";

const idOf = (req: Request) => new URL(req.url).pathname.match(/\/api\/people\/([0-9a-f-]{36})/i)?.[1] ?? null;

/** GET /api/people/:id → { person, timeline } */
export const GET = route(async (req) => {
  const id = idOf(req);
  if (!id) return fail("bad id", 400);
  const [person, timeline] = await Promise.all([getPerson(id), getPersonTimeline(id)]);
  if (!person) return fail("not found", 404);
  return ok({ person, timeline });
});

/** PATCH /api/people/:id { ...fields } */
export const PATCH = route(async (req) => {
  const id = idOf(req);
  if (!id) return fail("bad id", 400);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return fail("expected a JSON body", 400);
  const was = (body as { dream100?: unknown }).dream100 === true ? (await db.from("contacts").select("dream100,value_plan").eq("id", id).maybeSingle()).data : null;
  const p = await updatePerson(id, body);
  // The person card is the one place for their links (11 Nov 2026: the deal had its own second contact form). The deal
  // record keeps a copy because the call prep and the concept read it, so a change here goes there too.
  await mirrorToAccount(id, body as Record<string, unknown>).catch(() => {});
  // just put on the Dream 100 (a candidate's "Add to Dream 100", a toggle): straight into Create value (30 Oct 2026).
  // Only when nothing was made or sent yet: the star off and on again must not remake the clip of someone already in
  // Sent or Replied (31 Oct 2026 review).
  const vp = (was?.value_plan ?? {}) as { status?: string; asset_url?: string; sent_at?: string; queued_at?: string };
  const fresh = !vp.sent_at && !vp.asset_url && vp.status !== "preparing" && !(vp.status === "queued" && vp.queued_at);
  if (was && !was.dream100 && p.dream100 && fresh) await queueValue(id).catch(() => {});
  return ok(p);
});

/** Person column → deal (accounts) column, for the links both keep. */
const MIRROR: Record<string, string> = {
  email: "email", website: "website", linkedin_url: "linkedin_url", instagram_handle: "instagram_handle",
  facebook_url: "facebook_url", youtube_url: "youtube_handle", tiktok_handle: "tiktok_handle", whatsapp: "whatsapp", phone: "phone",
};

async function mirrorToAccount(id: string, body: Record<string, unknown>): Promise<void> {
  const patch: Record<string, unknown> = {};
  for (const [from, to] of Object.entries(MIRROR)) if (from in body) patch[to] = body[from] === "" ? null : body[from];
  if (!Object.keys(patch).length) return;
  await db.from("accounts").update(normalizeContactPatch(patch)).eq("contact_id", id).neq("kind", "client");
}

/** DELETE /api/people/:id — removes the person and, by cascade, their messages, touches and work orders. */
export const DELETE = route(async (req) => {
  const id = idOf(req);
  if (!id) return fail("bad id", 400);
  const { data: acc } = await db.from("accounts").select("id").eq("contact_id", id).limit(1);
  if (acc?.length) return fail("This person has an account (prospect or client). Close that first.", 409);
  const { error } = await db.from("contacts").delete().eq("id", id);
  if (error) return fail(error.message);
  return ok({ ok: true });
});
