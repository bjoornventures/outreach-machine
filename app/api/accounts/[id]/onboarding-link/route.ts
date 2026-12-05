import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { getQuestionnaireState, mintOnboardingLink, questionnaireUrl } from "@/lib/onboarding/questionnaire";
import { db } from "@/lib/db";

// Admin side of the questionnaire link. GET = where this account stands; POST = mint (idempotent).
// The URL comes from the server (PUBLIC_HUB_URL in lib/onboarding/questionnaire), so a link copied
// on the Mac is still the public one a prospect can open, never 127.0.0.1.

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const [state, kit] = await Promise.all([
    getQuestionnaireState(id),
    // The path strip's Brand kit step reads this too, so it ticks once the kit is built.
    db.from("brand_kits").select("status").eq("account_id", id).maybeSingle(),
  ]);
  if (!state) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({
    token: state.token,
    url: state.token ? questionnaireUrl(state.token) : null,
    linkCreatedAt: state.linkCreatedAt,
    submittedAt: state.submittedAt,
    submissionId: state.submissionId,
    brandKitStatus: (kit.data as { status?: string } | null)?.status ?? null,
  });
}

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  try {
    const minted = await mintOnboardingLink(id);
    if (!minted) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json({ ...minted, url: questionnaireUrl(minted.token) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
