import { route, ok } from "@/lib/api";
import { getAcceptMarker } from "@/lib/accept-import";
import { db } from "@/lib/db";

export const runtime = "nodejs";

// GET /api/outreach/accept-marker
//
// The "screenshot down to here" name. Adam's LinkedIn connections list is newest-first, so he
// screenshots from the top and stops when he reaches this name — everything above it accepted
// since the last import.
export const GET = route(async () => {
  const { marker, at } = await getAcceptMarker();
  // How many people are already through the door and waiting on a banner message.
  const { count } = await db.from("touches")
    .select("*, contacts!inner(hold)", { count: "exact", head: true })
    .eq("channel", "linkedin_dm").eq("status", "pending")
    .not("due_at", "is", null).lte("due_at", new Date().toISOString())
    .is("contacts.hold", null);
  return ok({ ok: true, marker, at, pending: count ?? 0 });
});
