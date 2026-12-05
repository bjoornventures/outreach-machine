import { route, ok, fail } from "@/lib/api";
import { db } from "@/lib/db";
import { getProcess, updateProcess, deleteProcess } from "@/lib/processes";

export const runtime = "nodejs";

const slugOf = (req: Request) => decodeURIComponent(new URL(req.url).pathname.split("/")[3] ?? "");

/** How many people sit at each client-acquisition step now (the Pipeline's columns). */
async function pipelineCounts() {
  const { data } = await db.from("contacts").select("value_plan->>status, value_plan->>queued_at").eq("dream100", true);
  const c = { making: 0, ready: 0, sent: 0, replied: 0 };
  for (const r of (data ?? []) as { status: string | null; queued_at: string | null }[]) {
    if (r.status === "preparing" || r.status === "failed" || (r.status === "queued" && r.queued_at)) c.making++;
    else if (r.status === "ready" || r.status === "approved") c.ready++;
    else if (r.status === "sent") c.sent++;
    else if (["yes", "loom_owed", "page_live", "booked"].includes(r.status ?? "")) c.replied++;
  }
  return c;
}

/** GET /api/processes/:slug → { process, steps, counts? } */
export const GET = route(async (req) => {
  const got = await getProcess(slugOf(req));
  if (!got) return fail("no such process", 404);
  return ok({ ...got, counts: got.steps.some((s) => s.key) ? await pipelineCounts() : null });
});

/** PATCH /api/processes/:slug { title?, summary?, knowledge? } */
export const PATCH = route(async (req) => {
  const b = (await req.json().catch(() => ({}))) as { title?: string; summary?: string; knowledge?: string[] };
  return ok({ process: await updateProcess(slugOf(req), b) });
});

/** DELETE /api/processes/:slug (never one whose steps run the machine) */
export const DELETE = route(async (req) => {
  try { await deleteProcess(slugOf(req)); return ok({ deleted: true }); }
  catch (e) { return fail(e instanceof Error ? e.message : String(e), 400); }
});
