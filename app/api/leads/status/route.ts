import { route, ok, fail } from "@/lib/api";
import { setStatus, logEvent, listLeads } from "@/lib/leads";
import type { LeadStatus } from "@/lib/types";

// Manual status moves (e.g. clearing the manual-fallback queue): mark a lead you connected by hand
// as connect_sent, or set aside one you couldn't invite (needs email) as disqualified.
const ALLOWED = new Set<LeadStatus>(["sourced", "connect_queued", "connect_sent", "accepted", "disqualified"]);

export const runtime = "nodejs";

// POST /api/leads/status { id?, ids?, fromStatus?, status } — single, batch, or whole-queue.
//
// `fromStatus` moves EVERYONE currently at that status. It exists for the Today brief's "Mark all
// sent" button: the LinkedIn queues are worked by hand on linkedin.com, so the database never learns
// that the 8 queued invites went out and the task sat there reading 8 for days.
export const POST = route(async (req) => {
  const body = (await req.json().catch(() => ({}))) as
    { id?: string; ids?: string[]; fromStatus?: LeadStatus; status?: LeadStatus };
  let ids = body.ids?.length ? body.ids : body.id ? [body.id] : [];
  if (!ids.length && body.fromStatus) {
    if (!ALLOWED.has(body.fromStatus)) return fail("fromStatus not allowed", 400);
    const rows = await listLeads({ status: [body.fromStatus] });
    ids = rows.map((l) => l.id);
    if (!ids.length) return ok({ updated: 0 });
  }
  if (!ids.length || !body.status || !ALLOWED.has(body.status)) return fail("id(s) + valid status required", 400);
  const now = new Date().toISOString();
  const extra =
    body.status === "connect_sent" ? { connect_sent_at: now }
    : body.status === "accepted" ? { accepted_at: now, degree: "1st" }
    : {};
  for (const id of ids) {
    await setStatus(id, body.status, extra);
    if (body.status === "connect_sent") await logEvent(id, "connect_sent", { reason: "manual" });
    if (body.status === "accepted") await logEvent(id, "accepted", { reason: "manual" });
  }
  return ok({ updated: ids.length });
});
