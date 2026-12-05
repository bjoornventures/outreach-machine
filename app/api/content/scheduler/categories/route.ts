import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";

export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const accountId = new URL(req.url).searchParams.get("account_id");
  if (!accountId) return NextResponse.json({ error: "account_id required" }, { status: 400 });
  const { data } = await supabaseAdmin
    .from("post_categories")
    .select("*")
    .eq("account_id", accountId)
    .order("position", { ascending: true })
    .order("created_at", { ascending: true });
  return NextResponse.json(data ?? []);
}

export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = await req.json() as { account_id: string; name: string; color: string; kind?: string | null };
  if (!body.account_id || !body.name?.trim() || !body.color) {
    return NextResponse.json({ error: "account_id, name, color required" }, { status: 400 });
  }
  // New categories append after the current max position.
  const { data: rows } = await supabaseAdmin
    .from("post_categories").select("position").eq("account_id", body.account_id)
    .order("position", { ascending: false }).limit(1);
  const nextPos = (rows?.[0]?.position ?? -1) + 1;
  const { data } = await supabaseAdmin
    .from("post_categories")
    .insert({ account_id: body.account_id, name: body.name.trim(), color: body.color, position: nextPos, kind: body.kind ?? null })
    .select().single();
  return NextResponse.json(data);
}

export async function PATCH(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id, ...updates } = await req.json() as { id: string; name?: string; color?: string; position?: number };
  const { data } = await supabaseAdmin
    .from("post_categories").update(updates).eq("id", id).select().single();
  return NextResponse.json(data);
}

export async function DELETE(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await req.json() as { id: string };
  // FK on scheduled_posts.category_id is ON DELETE SET NULL — posts survive, just un-tagged.
  await supabaseAdmin.from("post_categories").delete().eq("id", id);
  return NextResponse.json({ ok: true });
}
