import { route, ok, fail } from "@/lib/api";
import { addNote } from "@/lib/people";
export const runtime = "nodejs";
const idOf = (req: Request) => new URL(req.url).pathname.match(/\/api\/people\/([0-9a-f-]{36})/i)?.[1] ?? null;

/** POST /api/people/:id/notes { body, at? } */
export const POST = route(async (req) => {
  const id = idOf(req);
  if (!id) return fail("bad id", 400);
  const b = await req.json().catch(() => null) as { body?: string; at?: string } | null;
  if (!b?.body?.trim()) return fail("write something first", 400);
  return ok(await addNote(id, b.body, b.at));
});
