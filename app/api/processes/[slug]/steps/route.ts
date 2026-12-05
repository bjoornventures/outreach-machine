import { route, ok, fail } from "@/lib/api";
import { addStep, type Who } from "@/lib/processes";

export const runtime = "nodejs";

/** POST /api/processes/:slug/steps { after: stepId | null, title, who? } → the new step, right after `after`. */
export const POST = route(async (req) => {
  const slug = decodeURIComponent(new URL(req.url).pathname.split("/")[3] ?? "");
  const b = (await req.json().catch(() => ({}))) as { after?: string | null; title?: string; who?: Who };
  try { return ok({ step: await addStep(slug, b.after ?? null, b.title ?? "New step", b.who) }); }
  catch (e) { return fail(e instanceof Error ? e.message : String(e), 400); }
});
