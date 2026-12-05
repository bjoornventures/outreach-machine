import { route, ok } from "@/lib/api";
import { remindersDue } from "@/lib/call-reminders";

export const runtime = "nodejs";

/**
 * GET /api/reminders/due → { due: [{ key, person_id, name, kind: "day" | "hour", call_at, ch: "email" | "instagram" | "facebook" | "linkedin",
 * to?, href?, subject?, body }], notes: string[] }: the call reminders the Mac's sender sends now, one item per channel (lib/call-reminders.ts).
 * Each is answered with POST /api/reminders/sent { key, ok, why? } and is never listed again. A reminder log that can't be read is a 500,
 * so nothing goes rather than everything again.
 */
export const GET = route(async () => ok(await remindersDue()));
