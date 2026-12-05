import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";

const STATUSES = ["planned", "in_progress", "done", "blocked"];

/** GET the account's roadmap, internal view — hidden items included. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const { data, error } = await db
    .from("roadmap_items").select("*").eq("account_id", id)
    .order("position", { ascending: true })
    .order("target_date", { ascending: true, nullsFirst: false });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data ?? []);
}

/** Append an item. Position is sparse (10, 20, 30…) so a row can later be slotted between two. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const b = (await req.json().catch(() => ({}))) as {
    title?: string; detail?: string; phase?: string; status?: string;
    target_date?: string | null; visible?: boolean; todo_id?: string | null;
  };
  if (!b.title?.trim()) return NextResponse.json({ error: "title is required" }, { status: 400 });

  const { data: last } = await db
    .from("roadmap_items").select("position").eq("account_id", id)
    .order("position", { ascending: false }).limit(1).maybeSingle();
  const position = ((last as { position: number } | null)?.position ?? 0) + 10;

  const { data, error } = await db.from("roadmap_items").insert({
    account_id: id,
    title: b.title.trim(),
    detail: b.detail?.trim() || null,
    phase: b.phase?.trim() || null,
    status: b.status && STATUSES.includes(b.status) ? b.status : "planned",
    target_date: b.target_date && /^\d{4}-\d{2}-\d{2}$/.test(b.target_date) ? b.target_date : null,
    visible: b.visible !== false,
    todo_id: b.todo_id || null,
    position,
  }).select("*").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data);
}
