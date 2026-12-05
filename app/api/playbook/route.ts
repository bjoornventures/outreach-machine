import { route, ok, fail } from "@/lib/api";
import { db } from "@/lib/db";
import { STEPS, getPlaybook, saveStep, DEFAULT_NUMBERS, type StepKey } from "@/lib/playbook";
import { refreshUnsentWords } from "@/lib/value-actions";

export const runtime = "nodejs";
export const maxDuration = 300; // saving the follow-ups rewrites every card still in its rounds, about a minute

/** GET /api/playbook → { steps, rows, counts, defaults }: the Process page in one call. */
export const GET = route(async () => {
  const [rows, { data }] = await Promise.all([
    getPlaybook(),
    db.from("contacts").select("value_plan->>status, value_plan->>queued_at").eq("dream100", true),
  ]);
  const counts = { making: 0, ready: 0, sent: 0, replied: 0 };
  for (const r of (data ?? []) as { status: string | null; queued_at: string | null }[]) {
    if (r.status === "preparing" || r.status === "failed" || (r.status === "queued" && r.queued_at)) counts.making++;
    else if (r.status === "ready" || r.status === "approved") counts.ready++;
    else if (r.status === "sent") counts.sent++;
    else if (["yes", "loom_owed", "page_live", "booked"].includes(r.status ?? "")) counts.replied++;
  }
  return ok({ steps: STEPS, rows, counts, defaults: DEFAULT_NUMBERS });
});

/** PATCH /api/playbook { key, instructions?, examples?, sequence?, numbers? } → the saved row. */
export const PATCH = route(async (req) => {
  const b = (await req.json().catch(() => null)) as { key?: StepKey } & Record<string, unknown> | null;
  if (!b?.key || !STEPS.some((s) => s.key === b.key)) return fail("unknown step", 400);
  const saved = await saveStep(b.key, b as Parameters<typeof saveStep>[1]);
  // new words reach every card nothing has gone out on, so no message is left on an old template (2 Nov 2026)
  if ((b.key === "message" && b.templates) || (b.key === "followups" && b.sequence)) await refreshUnsentWords();
  return ok(saved);
});

/**
 * POST /api/playbook { action: "rewrite" } → every card in Ready to send gets its words written again with the
 * rules on the page (first message, after-yes, Loom pointers, email). Front of the Mac's queue: a rewrite takes a
 * minute, a clip twenty.
 */
export const POST = route(async (req) => {
  const b = (await req.json().catch(() => ({}))) as { action?: string };
  if (b.action !== "rewrite") return fail("unknown action", 400);
  const { data, error } = await db.from("contacts").select("id,full_name,value_plan->>status").eq("dream100", true);
  if (error) return fail(error.message);
  const ready = ((data ?? []) as { id: string; full_name: string | null; status: string | null }[]).filter((r) => r.status === "ready" || r.status === "approved" || r.status === "sent");
  const { data: open } = await db.from("work_orders").select("contact_id").ilike("title", "Rewrite words for %").eq("status", "running");
  const busy = new Set(((open ?? []) as { contact_id: string }[]).map((o) => o.contact_id));
  const rows = ready.filter((r) => !busy.has(r.id)).map((r, i) => ({
    contact_id: r.id, title: `Rewrite words for ${r.full_name ?? "this person"}`, steps: [{ label: "Write the message and the email again", done: false }],
    status: "running", needs: "worker", created_at: new Date(Date.UTC(2026, 8, 1, 0, 0, i)).toISOString(),
  }));
  if (rows.length) { const { error: e2 } = await db.from("work_orders").insert(rows); if (e2) return fail(e2.message); }
  return ok({ queued: rows.length, already: busy.size });
});
