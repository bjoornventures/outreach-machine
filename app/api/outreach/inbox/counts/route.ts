import { route, ok } from "@/lib/api";
import { contactInboxCounts } from "@/lib/outreach-inbox";

export const runtime = "nodejs";

/**
 * GET /api/outreach/inbox/counts — the two numbers the Topbar badge needs, over `contacts`.
 *
 * Replaces /api/email/inbox/counts for the badge. That route reads `email_prospects`, which since
 * the cutover stops growing: everyone contacted through the unified pipeline lives in `contacts`,
 * so the badge would have sat on a frozen number while real replies arrived.
 *
 * Head-only counts, deliberately NOT the full /api/outreach/replies payload — this is polled from
 * every page, and pulling reply bodies on a timer is how the egress cap went once before.
 */
export const GET = route(async () => ok(await contactInboxCounts()));
