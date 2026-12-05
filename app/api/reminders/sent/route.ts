import { route, ok, fail } from "@/lib/api";
import { markReminder, parseKey } from "@/lib/call-reminders";

export const runtime = "nodejs";

/**
 * POST /api/reminders/sent { key, ok: boolean, why?: string } → { key, recorded, state: "sent" | "failed", at }: the Mac's sender's answer for
 * one reminder on one channel (a key from GET /api/reminders/due). Sent or failed, it is never handed out again; a failed one is pushed to
 * Adam with the words at the next tick. Sending the same answer twice records nothing new (recorded: false).
 */
export const POST = route(async (req) => {
  const b = (await req.json().catch(() => null)) as { key?: unknown; ok?: unknown; why?: unknown } | null;
  if (typeof b?.key !== "string" || !parseKey(b.key)) return fail("key: a key from GET /api/reminders/due", 400);
  if (typeof b.ok !== "boolean") return fail("ok: true or false", 400);
  const why = typeof b.why === "string" && b.why.trim() ? b.why.trim().slice(0, 500) : null;
  return ok(await markReminder(b.key, b.ok, why));
});
