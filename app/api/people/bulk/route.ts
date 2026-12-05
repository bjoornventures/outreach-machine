import { route, ok, fail } from "@/lib/api";
import { bulkCreate, type Relationship } from "@/lib/people";
import { queueValue } from "@/lib/value-actions";
export const runtime = "nodejs";

/** POST /api/people/bulk { text, dream100?, relationship?, tags?, market? } — one person per line. */
export const POST = route(async (req) => {
  const body = await req.json().catch(() => null) as { text?: string; dream100?: boolean; relationship?: Relationship; tags?: string[]; market?: "sv" | "en" } | null;
  if (!body?.text?.trim()) return fail("paste at least one line", 400);
  const r = await bulkCreate(body.text, { dream100: body.dream100 ?? true, relationship: body.relationship, tags: body.tags ?? [], market: body.market });
  // Dream 100 adds go straight into Create value (30 Oct 2026)
  for (const p of r.created) if (p.dream100) await queueValue(p.id).catch(() => {});
  return ok(r);
});
