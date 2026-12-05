import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";

const STATUSES = ["planned", "in_progress", "done", "blocked"];

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string; itemId: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id, itemId } = await ctx.params;
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;

  // Whitelisted, because this row is read by the CLIENT. An open patch would let a typo in a
  // caller write account_id and move an item onto someone else's portal.
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (typeof b.title === "string" && b.title.trim()) patch.title = b.title.trim();
  if (b.detail !== undefined) patch.detail = (b.detail as string)?.trim() || null;
  if (b.phase !== undefined) patch.phase = (b.phase as string)?.trim() || null;
  if (typeof b.status === "string" && STATUSES.includes(b.status)) patch.status = b.status;
  if (b.target_date !== undefined) {
    const d = b.target_date as string | null;
    patch.target_date = d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
  }
  if (typeof b.visible === "boolean") patch.visible = b.visible;
  if (typeof b.position === "number") patch.position = b.position;
  if (b.todo_id !== undefined) patch.todo_id = (b.todo_id as string) || null;

  // Scoped by account_id as well as id: an itemId from one account can never patch another's.
  const { data, error } = await db.from("roadmap_items")
    .update(patch).eq("id", itemId).eq("account_id", id).select("*").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data);
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string; itemId: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id, itemId } = await ctx.params;
  const { error } = await db.from("roadmap_items").delete().eq("id", itemId).eq("account_id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
