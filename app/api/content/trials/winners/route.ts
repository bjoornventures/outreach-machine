import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import type { TrialWinner, TrialVariant } from "@/lib/content/supabase";

export const runtime = "nodejs";

// The recycle pool ("the good 10") plus, per winner, how many variants exist and how many
// are uploaded-ready to post. Variant bookkeeping is aggregated in JS — low row counts.
export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const accountId = new URL(req.url).searchParams.get("account_id");
  if (!accountId) return NextResponse.json({ error: "account_id required" }, { status: 400 });

  const { data: winners } = await supabaseAdmin
    .from("trial_winners").select("*").eq("account_id", accountId).order("created_at", { ascending: false });
  const { data: variants } = await supabaseAdmin
    .from("trial_variants").select("id, winner_id, variant_mp4_url, times_posted, last_posted_at").eq("account_id", accountId);

  const byWinner = new Map<string, { total: number; ready: number; posts: number }>();
  for (const v of (variants ?? []) as Partial<TrialVariant>[]) {
    const agg = byWinner.get(v.winner_id!) ?? { total: 0, ready: 0, posts: 0 };
    agg.total += 1;
    if (v.variant_mp4_url && /^https?:\/\//i.test(v.variant_mp4_url)) agg.ready += 1;
    agg.posts += v.times_posted ?? 0;
    byWinner.set(v.winner_id!, agg);
  }

  const out = ((winners ?? []) as TrialWinner[]).map((w) => ({
    ...w,
    variant_count: byWinner.get(w.id)?.total ?? 0,
    ready_count: byWinner.get(w.id)?.ready ?? 0,
    total_posts: byWinner.get(w.id)?.posts ?? 0,
  }));
  return NextResponse.json({ winners: out });
}

// Add a proven winner to the pool. source_mp4_url is a Zernio/Drive URL or a local path.
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const b = await req.json() as {
    account_id: string; label: string; source_mp4_url: string;
    caption?: string; source_scheduled_post_id?: string; followers_gained?: number;
  };
  if (!b.account_id || !b.label || !b.source_mp4_url) {
    return NextResponse.json({ error: "account_id, label, source_mp4_url required" }, { status: 400 });
  }
  const { data, error } = await supabaseAdmin.from("trial_winners").insert({
    account_id: b.account_id,
    label: b.label,
    source_mp4_url: b.source_mp4_url,
    caption: b.caption ?? null,
    source_scheduled_post_id: b.source_scheduled_post_id ?? null,
    followers_gained: b.followers_gained ?? null,
  }).select().single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ winner: data });
}

// Edit a winner (toggle is_active, rename, change caption / graduation strategy).
export async function PATCH(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id, ...patch } = await req.json() as { id: string } & Partial<TrialWinner>;
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const allowed: Partial<TrialWinner> = {};
  for (const k of ["label", "caption", "is_active", "graduation_strategy", "followers_gained"] as const) {
    if (k in patch) (allowed as Record<string, unknown>)[k] = (patch as Record<string, unknown>)[k];
  }
  const { error } = await supabaseAdmin.from("trial_winners").update(allowed).eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}

// Remove a winner (cascades to its variants).
export async function DELETE(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const { error } = await supabaseAdmin.from("trial_winners").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
