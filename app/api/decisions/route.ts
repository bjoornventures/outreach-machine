import { route, ok, fail } from "@/lib/api";
import { db } from "@/lib/db";

export const runtime = "nodejs";

export interface Decision {
  key: string; question: string; why: string | null; options: { key: string; label: string; what?: string | null }[]; recommended: string | null;
  answer: string | null; note: string | null; asked_at: string; answered_at: string | null; applied_at: string | null; applied_note: string | null;
}

/**
 * The decisions that are Adam's, on Today (table `decisions`, migration 0073).
 *   GET                              → the open ones (oldest first) and the ones answered in the last three days, with what was done about them
 *   POST { key, answer, note? }      → he pressed a choice (answer must be one of the row's option keys)
 *   POST { key, answer: null }       → changed his mind: open again (only while nothing has been done with the answer)
 */
export const GET = route(async () => {
  const since = new Date(Date.now() - 3 * 86_400_000).toISOString();
  const { data, error } = await db.from("decisions").select("*").or(`answered_at.is.null,answered_at.gte.${since}`).order("asked_at", { ascending: true }).limit(100);
  if (error) return fail(error.message);
  const rows = (data ?? []) as Decision[];
  return ok({ open: rows.filter((d) => !d.answered_at), answered: rows.filter((d) => !!d.answered_at) });
});

export const POST = route(async (req) => {
  const b = (await req.json().catch(() => null)) as { key?: string; answer?: string | null; note?: string } | null;
  if (!b?.key) return fail("Which decision?", 400);
  const { data: row, error } = await db.from("decisions").select("key,options,applied_at").eq("key", b.key).maybeSingle();
  if (error) return fail(error.message);
  if (!row) return fail("That question is gone.", 404);
  if (b.answer === null) {
    if (row.applied_at) return fail("This one has already been acted on. Tell me what to change instead.", 409);
    await db.from("decisions").update({ answer: null, note: null, answered_at: null }).eq("key", b.key);
    return ok({ ok: true });
  }
  const options = (row.options ?? []) as { key: string }[];
  if (!b.answer || !options.some((o) => o.key === b.answer)) return fail("Pick one of the choices.", 400);
  await db.from("decisions").update({ answer: b.answer, note: b.note?.trim().slice(0, 2000) || null, answered_at: new Date().toISOString() }).eq("key", b.key);
  return ok({ ok: true });
});
