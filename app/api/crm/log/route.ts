import { route, ok, fail } from "@/lib/api";
import { db } from "@/lib/db";
import { logWhatHappened } from "@/lib/crm-log";

export const runtime = "nodejs";

/** POST /api/crm/log {person_id? | name?, text} — "tell me what happened": the note on their page now, the Mac files it. */
export const POST = route(async (req) => {
  const body = (await req.json().catch(() => null)) as { person_id?: string; name?: string; text?: string } | null;
  if (!body?.text?.trim()) return fail("Say what happened first.", 400);
  try {
    return ok(await logWhatHappened({ person_id: body.person_id, name: body.name, text: body.text }));
  } catch (e) {
    return fail(e instanceof Error ? e.message : "Could not save it", 400);
  }
});

/** GET /api/crm/log?order=<id> — has the Mac filed it yet, and what did it do. */
export const GET = route(async (req) => {
  const id = new URL(req.url).searchParams.get("order");
  if (!id) return fail("order required", 400);
  const { data } = await db.from("work_orders").select("status,blocked_reason").eq("id", id).maybeSingle();
  const o = data as { status: string; blocked_reason: string | null } | null;
  if (!o) return fail("not found", 404);
  return ok({ status: o.status, line: o.status === "running" ? null : o.blocked_reason });
});
