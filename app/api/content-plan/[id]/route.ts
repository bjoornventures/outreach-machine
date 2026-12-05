import { route, ok, fail } from "@/lib/api";
import { deleteItem, updateItem } from "@/lib/content-plan";

export const runtime = "nodejs";

const idOf = (req: Request) => new URL(req.url).pathname.match(/\/api\/content-plan\/([0-9a-f-]{36})/i)?.[1] ?? null;

/** PATCH /api/content-plan/:id { ...fields } → { item }. Unknown fields are dropped, empty text becomes null. */
export const PATCH = route(async (req) => {
  const id = idOf(req);
  if (!id) return fail("bad id", 400);
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return fail("bad body", 400);
  const item = await updateItem(id, b);
  return item ? ok({ item }) : fail("not found", 404);
});

/** DELETE /api/content-plan/:id → { ok }. Companions that never left Idea go with it. */
export const DELETE = route(async (req) => {
  const id = idOf(req);
  if (!id) return fail("bad id", 400);
  await deleteItem(id);
  return ok({ ok: true });
});
