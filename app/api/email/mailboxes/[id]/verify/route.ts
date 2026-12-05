import { requireAuth, ok, fail } from "@/lib/api";
import { getMailbox, verifyMailbox } from "@/lib/email-send";

export const runtime = "nodejs";

// POST /api/email/mailboxes/[id]/verify — check the mailbox's SMTP login (no email sent).
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const unauth = await requireAuth(); if (unauth) return unauth;
  const { id } = await ctx.params;
  const m = await getMailbox(id);
  if (!m) return fail("mailbox not found", 404);
  const result = await verifyMailbox(m);
  return ok(result);
}
