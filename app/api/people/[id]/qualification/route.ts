import { route, ok, fail } from "@/lib/api";
import { saveQualification } from "@/lib/people";
export const runtime = "nodejs";
const idOf = (req: Request) => new URL(req.url).pathname.match(/\/api\/people\/([0-9a-f-]{36})/i)?.[1] ?? null;

/** PATCH /api/people/:id/qualification { answers: { key: 'yes'|'no'|null } } → fit */
export const PATCH = route(async (req) => {
  const id = idOf(req);
  if (!id) return fail("bad id", 400);
  const b = await req.json().catch(() => null) as { answers?: unknown } | null;
  return ok(await saveQualification(id, b?.answers ?? {}));
});
