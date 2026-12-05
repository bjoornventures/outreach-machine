import { route, ok, fail } from "@/lib/api";
import { requestNextMove } from "@/lib/people";
export const runtime = "nodejs";
const idOf = (req: Request) => new URL(req.url).pathname.match(/\/api\/people\/([0-9a-f-]{36})/i)?.[1] ?? null;

/** POST /api/people/:id/next-move { hint? } → a work order the Mac worker drafts from. */
export const POST = route(async (req) => {
  const id = idOf(req);
  if (!id) return fail("bad id", 400);
  const b = await req.json().catch(() => ({})) as { hint?: string };
  return ok(await requestNextMove(id, b.hint));
});
