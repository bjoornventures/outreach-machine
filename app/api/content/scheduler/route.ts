import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import { deleteZernioPost } from "@/lib/content/zernio";
import { resolveCategoryId } from "@/lib/content/resolve-category";
import { markCardsScheduled, unscheduleCard } from "@/lib/content/pipeline-card";

export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const accountId = searchParams.get("account_id");
  if (!accountId) return NextResponse.json({ error: "account_id required" }, { status: 400 });

  const { data } = await supabaseAdmin
    .from("scheduled_posts")
    .select("*")
    .eq("account_id", accountId)
    .order("created_at", { ascending: false });

  return NextResponse.json(data ?? []);
}

export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = await req.json() as {
    account_id: string;
    script_id?: string;
    pipeline_card_id?: string;
    mp4_url?: string;
    category_id?: string | null;
    platforms: string[];
    captions?: Record<string, string>;
    scheduled_at?: string;
  };

  const status = body.scheduled_at ? "scheduled" : "ready";

  // A video scheduled straight here (no ideation flow) should still show in the pipeline's
  // Scheduled column. If it isn't already linked to a card, create one now — it's later
  // advanced to Published by /api/publish via this pipeline_card_id. Queued-only posts (no
  // date) still create no card, so the Editing/Queue stays clean until something is scheduled.
  let cardId = body.pipeline_card_id ?? null;
  if (!cardId && status === "scheduled") {
    const c = body.captions ?? {};
    const title = (Object.values(c).find(Boolean) as string | undefined)?.split("\n").map(x => x.trim()).find(Boolean)?.slice(0, 80)
      || body.mp4_url?.split("/").pop()?.replace(/\.[^.]+$/, "") || "Scheduled post";
    const { data: card } = await supabaseAdmin.from("pipeline_cards").insert({
      account_id: body.account_id, title, stage: "scheduled", video_path: body.mp4_url ?? null,
      notes: JSON.stringify({ source: "scheduled", format: "short-form" }), position: 0,
    }).select("id").single();
    cardId = card?.id ?? null;
  }

  // Auto-assign a category from the filename when the caller didn't pick one (explicit wins).
  const categoryId = await resolveCategoryId(body.account_id, body.mp4_url, body.category_id);

  const { data, error } = await supabaseAdmin
    .from("scheduled_posts")
    .insert({
      account_id: body.account_id,
      script_id: body.script_id ?? null,
      pipeline_card_id: cardId,
      mp4_url: body.mp4_url ?? null,
      category_id: categoryId,
      platforms: body.platforms,
      captions: body.captions ?? {},
      scheduled_at: body.scheduled_at ? new Date(body.scheduled_at).toISOString() : null,
      status,
    })
    .select()
    .single();
  // Surface a failed insert — returning null with 200 makes the UI think it scheduled.
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  // Flag an already-linked card as Scheduled IN PLACE — it stays in its Recorded column with
  // the badge. (Do NOT move it to stage "scheduled": no board column renders that, so the card
  // would vanish.)
  if (body.pipeline_card_id && status === "scheduled") {
    await markCardsScheduled({ id: body.pipeline_card_id });
  }

  return NextResponse.json(data);
}

// Columns the UI actually PATCHes (caption editor + category picker). Everything else
// (status, zernio_post_ids, is_trial…) is managed by its own route and must not be
// writable through a raw column patch.
const PATCHABLE = ["captions", "category_id"] as const;

export async function PATCH(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id, ...body } = await req.json() as { id: string; [k: string]: unknown };

  const updates: Record<string, unknown> = {};
  for (const k of PATCHABLE) if (k in body) updates[k] = body[k];
  if (Object.keys(updates).length === 0) {
    return NextResponse.json({ error: "no updatable fields" }, { status: 400 });
  }

  // Merge captions server-side (incoming platforms over current) so two concurrent
  // caption writers (e.g. regenerate finishing while the modal saves) don't clobber
  // each other's platforms with a whole-value replace.
  if (updates.captions && typeof updates.captions === "object" && !Array.isArray(updates.captions)) {
    const { data: row } = await supabaseAdmin
      .from("scheduled_posts").select("captions").eq("id", id).single();
    const current = ((row as { captions: Record<string, string> | null } | null)?.captions) ?? {};
    updates.captions = { ...current, ...(updates.captions as Record<string, string>) };
  }

  const { data, error } = await supabaseAdmin
    .from("scheduled_posts")
    .update(updates)
    .eq("id", id)
    .select()
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json(data);
}

export async function DELETE(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await req.json() as { id: string };

  const { data: post } = await supabaseAdmin
    .from("scheduled_posts")
    .select("id, status, zernio_post_ids, pipeline_card_id")
    .eq("id", id)
    .single();

  // Safety net: deleting a SCHEDULED post UN-schedules it back to the queue
  // (status=ready) instead of destroying it — an accidental delete shouldn't
  // lose the video + captions. Its live Zernio posts are removed first so it
  // can't still fire while sitting unscheduled in the queue. Queue/failed/
  // posted rows are still hard-deleted (the explicit "remove this" action).
  if (post && post.status === "scheduled") {
    const zids = [...new Set(Object.values(post.zernio_post_ids ?? {}).filter(Boolean) as string[])];
    await Promise.all(zids.map((zid) => deleteZernioPost(zid)));
    await supabaseAdmin.from("scheduled_posts").update({
      status: "ready",
      scheduled_at: null,
      zernio_post_ids: null,
      failure_reason: null,
    }).eq("id", id);
    // Un-schedule the linked card: a throwaway auto-created card is dropped, but a REAL
    // Recorded card just loses its Scheduled badge and stays put (never destroy the user's card).
    if (post.pipeline_card_id) {
      await unscheduleCard(post.pipeline_card_id);
    }
    return NextResponse.json({ ok: true, movedToQueue: true });
  }

  await supabaseAdmin.from("scheduled_posts").delete().eq("id", id);
  return NextResponse.json({ ok: true });
}
