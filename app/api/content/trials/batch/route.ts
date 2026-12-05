import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import { getClient } from "@/lib/content/clients";
import { publishPost, uploadPathToZernio } from "@/lib/content/zernio";
import type { TrialWinner, TrialVariant } from "@/lib/content/supabase";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

const isUrl = (s?: string | null) => !!s && /^https?:\/\//i.test(s);

// Clients with a batch currently posting (module-level, single process). A double click
// would run the same rotation twice — double-posting variants and racing the counters.
const batchInFlight = new Set<string>();

// Post today's trial-reel batch. Selects variants by rotation (least-recently / least-posted,
// spread across active winners so it "rinses the same 10"), uploads each to Zernio on first post,
// and publishes as an Instagram trial reel. Respects the advisory daily limit + 24h cooldown.
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { account_id, count } = await req.json() as { account_id: string; count?: number };
  if (!account_id) return NextResponse.json({ error: "account_id required" }, { status: 400 });

  if (batchInFlight.has(account_id)) {
    return NextResponse.json({ error: "a batch is already posting" }, { status: 409 });
  }
  batchInFlight.add(account_id);
  try {

  const client = await getClient(account_id);
  if (!client?.zernio_social_set_id) {
    return NextResponse.json({ error: "client has no Zernio profile configured" }, { status: 400 });
  }
  const limit = (client as { trial_daily_limit?: number }).trial_daily_limit ?? 10;

  // Daily allowance.
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const { data: todays } = await supabaseAdmin
    .from("scheduled_posts").select("posted_at")
    .eq("account_id", account_id).eq("is_trial", true).gte("posted_at", start.toISOString())
    .order("posted_at", { ascending: true });
  const postedToday = (todays ?? []).length;
  const remaining = Math.max(0, limit - postedToday);
  if (remaining === 0) {
    const first = todays?.[0] as { posted_at: string } | undefined;
    const cooldownUntil = first ? new Date(new Date(first.posted_at).getTime() + 24 * 3600 * 1000).toISOString() : null;
    return NextResponse.json({ error: "daily limit reached", postedToday, limit, cooldownUntil }, { status: 409 });
  }
  const howMany = Math.min(count ?? remaining, remaining);

  // Active winners + their variants (sorted least-used first).
  const { data: winnersData } = await supabaseAdmin
    .from("trial_winners").select("*").eq("account_id", account_id).eq("is_active", true);
  const winners = (winnersData ?? []) as TrialWinner[];
  if (!winners.length) return NextResponse.json({ error: "no active winners" }, { status: 400 });
  const winnerById = new Map(winners.map((w) => [w.id, w]));

  const { data: variantsData } = await supabaseAdmin
    .from("trial_variants").select("*")
    .in("winner_id", winners.map((w) => w.id))
    .order("times_posted", { ascending: true })
    .order("last_posted_at", { ascending: true, nullsFirst: true })
    .order("created_at", { ascending: true });
  const variants = ((variantsData ?? []) as TrialVariant[]).filter((v) => v.variant_mp4_url);
  if (!variants.length) return NextResponse.json({ error: "no variants generated yet" }, { status: 400 });

  // Round-robin across winners so we don't post 10 of the same winner while others sit idle.
  const groups = new Map<string, TrialVariant[]>();
  for (const v of variants) { (groups.get(v.winner_id) ?? groups.set(v.winner_id, []).get(v.winner_id)!).push(v); }
  const winnerOrder = [...groups.keys()].sort((a, b) => {
    const va = groups.get(a)![0], vb = groups.get(b)![0];
    return (va.times_posted - vb.times_posted) || ((va.last_posted_at ?? "") < (vb.last_posted_at ?? "") ? -1 : 1);
  });
  const picked: TrialVariant[] = [];
  for (let round = 0; picked.length < howMany; round++) {
    let advanced = false;
    for (const wid of winnerOrder) {
      const g = groups.get(wid)!;
      if (g[round]) { picked.push(g[round]); advanced = true; if (picked.length >= howMany) break; }
    }
    if (!advanced) break; // exhausted available variants
  }

  // Publish sequentially (heavy uploads, machine rule = no parallel fan-out).
  const results: Array<{ variant_id: string; ok: boolean; post_id?: string; error?: string }> = [];
  for (const v of picked) {
    const winner = winnerById.get(v.winner_id)!;
    try {
      // Upload to Zernio on first post; reuse the hosted URL forever after (survives scratch prune).
      let mp4 = v.variant_mp4_url!;
      if (!isUrl(mp4)) {
        mp4 = await uploadPathToZernio(mp4);
        await supabaseAdmin.from("trial_variants").update({ variant_mp4_url: mp4 }).eq("id", v.id);
      }
      const caption = winner.caption ?? "";
      const result = await publishPost({
        postId: `trial-${v.id}`,
        mp4Url: mp4,
        socialSetId: client.zernio_social_set_id!,
        platforms: ["instagram"],
        captionsByPlatform: { instagram: { body: caption, hashtags: [] } },
        trial: true,
        graduationStrategy: winner.graduation_strategy ?? "MANUAL",
      });

      const now = new Date().toISOString();
      // The insert needs the publish result (scheduled/post ids), so it can't move before
      // the Zernio call — instead surface any bookkeeping failure on the result row. A post
      // that published but wasn't recorded would otherwise silently skew the daily limit
      // and the rotation.
      const { data: row, error: insErr } = await supabaseAdmin.from("scheduled_posts").insert({
        account_id, platforms: ["instagram"], captions: { instagram: caption }, mp4_url: mp4,
        status: result.scheduled ? "scheduled" : "posted",
        posted_at: result.scheduled ? null : now,
        zernio_post_ids: result.zernioPostIds, is_trial: true, trial_variant_id: v.id,
      }).select("id").single();

      const { error: updErr } = await supabaseAdmin.from("trial_variants")
        .update({ times_posted: (v.times_posted ?? 0) + 1, last_posted_at: now }).eq("id", v.id);

      const dbErr = [
        insErr && `posted, but recording the scheduled_posts row failed: ${insErr.message}`,
        updErr && `posted, but updating the variant counters failed: ${updErr.message}`,
      ].filter(Boolean).join("; ");
      results.push({ variant_id: v.id, ok: true, post_id: (row as { id: string } | null)?.id, ...(dbErr ? { error: dbErr.slice(0, 300) } : {}) });
    } catch (e) {
      results.push({ variant_id: v.id, ok: false, error: String(e).slice(0, 200) });
    }
  }

  const posted = results.filter((r) => r.ok).length;
  return NextResponse.json({
    posted, requested: howMany, results,
    postedToday: postedToday + posted, limit, remaining: Math.max(0, limit - postedToday - posted),
  });

  } finally {
    batchInFlight.delete(account_id);
  }
}
