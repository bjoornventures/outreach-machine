import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";

export const runtime = "nodejs";

// Today's advisory counter for the trial-reel batch button. IG's real daily limit is unstated,
// so `limit` is the per-client trial_daily_limit Adam tunes from real in-app warnings.
export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const accountId = new URL(req.url).searchParams.get("account_id");
  if (!accountId) return NextResponse.json({ error: "account_id required" }, { status: 400 });

  const { data: client } = await supabaseAdmin
    .from("accounts").select("trial_daily_limit").eq("id", accountId).single();
  const limit = (client as { trial_daily_limit?: number } | null)?.trial_daily_limit ?? 10;

  // Local-day boundary (server runs on Adam's Mac, so local midnight is correct).
  const start = new Date(); start.setHours(0, 0, 0, 0);

  const { data: todays } = await supabaseAdmin
    .from("scheduled_posts").select("posted_at")
    .eq("account_id", accountId).eq("is_trial", true).gte("posted_at", start.toISOString())
    .order("posted_at", { ascending: true });
  const postedToday = (todays ?? []).length;
  const firstPostedToday = postedToday ? (todays![0] as { posted_at: string }).posted_at : null;

  // Cooldown = 24h from the day's first trial post, only once the limit is reached.
  let cooldownUntil: string | null = null;
  if (postedToday >= limit && firstPostedToday) {
    cooldownUntil = new Date(new Date(firstPostedToday).getTime() + 24 * 3600 * 1000).toISOString();
  }

  // Variants available across ACTIVE winners (local ones get uploaded to Zernio at post time).
  const { data: activeWinners } = await supabaseAdmin
    .from("trial_winners").select("id").eq("account_id", accountId).eq("is_active", true);
  const activeIds = (activeWinners ?? []).map((w) => (w as { id: string }).id);
  let availableVariants = 0;
  if (activeIds.length) {
    const { count } = await supabaseAdmin
      .from("trial_variants").select("id", { count: "exact", head: true }).in("winner_id", activeIds);
    availableVariants = count ?? 0;
  }

  return NextResponse.json({
    limit,
    postedToday,
    remaining: Math.max(0, limit - postedToday),
    cooldownUntil,
    firstPostedToday,
    activeWinners: activeIds.length,
    availableVariants,
    nearLimit: postedToday >= Math.max(1, limit - 2) && postedToday < limit,
  });
}

// Update the advisory daily limit (Adam tunes it from real IG warnings).
export async function PATCH(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { account_id, trial_daily_limit } = await req.json() as { account_id: string; trial_daily_limit: number };
  if (!account_id || typeof trial_daily_limit !== "number") {
    return NextResponse.json({ error: "account_id and trial_daily_limit required" }, { status: 400 });
  }
  const limit = Math.min(Math.max(Math.round(trial_daily_limit), 1), 100);
  const { error } = await supabaseAdmin.from("accounts").update({ trial_daily_limit: limit }).eq("id", account_id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, trial_daily_limit: limit });
}
