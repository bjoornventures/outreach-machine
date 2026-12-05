import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { provisionClient } from "@/lib/provision-client";

// Provisioning makes the Drive tree with a handful of API calls; the default limit is too tight for it.
export const maxDuration = 60;

/**
 * POST /api/accounts/[id]/provision — run (or re-run) client provisioning by hand.
 *
 * The automatic trigger is the kind→client flip in PATCH /api/accounts/[id]. This endpoint exists
 * for the two cases that trigger can't cover: a client who predates the feature (the backfill in
 * scripts/provision-existing.mts calls the same function), and a run whose Drive step was skipped
 * because credentials were missing at the time. provisionClient() is idempotent, so pressing this
 * on an already-provisioned account is a no-op that just reports the current state back.
 */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const result = await provisionClient(id);
  return NextResponse.json(result, { status: result.ok ? 200 : 500 });
}
