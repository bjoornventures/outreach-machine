import { route, ok, fail } from "@/lib/api";
import { updateStep, deleteStep, moveStep, type ProcessStep } from "@/lib/processes";
import { refreshUnsentWords } from "@/lib/value-actions";

export const runtime = "nodejs";

const idOf = (req: Request) => new URL(req.url).pathname.match(/\/api\/process-steps\/([0-9a-f-]{36})/i)?.[1] ?? null;

/** PATCH /api/process-steps/:id { title?, who?, review?, how?, instructions?, examples?, sequence?, numbers?, templates? } */
export const PATCH = route(async (req) => {
  const id = idOf(req);
  if (!id) return fail("bad id", 400);
  const step = await updateStep(id, (await req.json().catch(() => ({}))) as Partial<ProcessStep>);
  // new words reach every card nothing has gone out on, so no message is left on an old template (2 Nov 2026)
  if (step.key === "message" || step.key === "followups") await refreshUnsentWords();
  return ok({ step });
});

/** POST /api/process-steps/:id { move: "up" | "down" } */
export const POST = route(async (req) => {
  const id = idOf(req);
  const b = (await req.json().catch(() => ({}))) as { move?: "up" | "down" };
  if (!id || (b.move !== "up" && b.move !== "down")) return fail("bad move", 400);
  await moveStep(id, b.move);
  return ok({ moved: b.move });
});

/** DELETE /api/process-steps/:id (never a step the machine reads) */
export const DELETE = route(async (req) => {
  const id = idOf(req);
  if (!id) return fail("bad id", 400);
  try { await deleteStep(id); return ok({ deleted: true }); }
  catch (e) { return fail(e instanceof Error ? e.message : String(e), 400); }
});
