import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";

export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const accountId = searchParams.get("account_id");
  if (!accountId) return NextResponse.json({ error: "account_id required" }, { status: 400 });

  const { data: competitors } = await supabaseAdmin
    .from("competitors").select("*").eq("account_id", accountId).order("created_at");
  const { data: posts } = await supabaseAdmin
    .from("competitor_posts").select("*").eq("account_id", accountId)
    .order("outlier_score", { ascending: false, nullsFirst: false })
    .order("views", { ascending: false });

  return NextResponse.json({ competitors: competitors ?? [], posts: posts ?? [] });
}

export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = await req.json() as { account_id: string; platform: string; handle: string; label?: string };
  const { data } = await supabaseAdmin.from("competitors").insert({
    account_id: body.account_id,
    platform: body.platform,
    handle: body.handle.replace(/^@/, ""),
    label: body.label ?? null,
  }).select().single();
  return NextResponse.json(data);
}

export async function DELETE(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await req.json() as { id: string };
  await supabaseAdmin.from("competitors").delete().eq("id", id);
  return NextResponse.json({ ok: true });
}
