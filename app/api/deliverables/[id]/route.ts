import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";
import type { Asset } from "@/lib/tracking-types";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const { data } = await db.from("deliverables").select("*").eq("id", id).single();
  if (!data) return NextResponse.json({ error: "not found" }, { status: 404 });

  const asset = data as Asset;
  const url = new URL(req.url);
  // ?raw=1 → serve the content directly (iframe preview for landing pages).
  if (url.searchParams.get("raw")) {
    return new Response(asset.content, {
      headers: {
        "Content-Type": asset.format === "html" ? "text/html; charset=utf-8" : "text/plain; charset=utf-8",
      },
    });
  }
  return NextResponse.json(asset);
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { status?: string; title?: string };
  const patch: Record<string, unknown> = {};
  if (body.status === "draft" || body.status === "sent") patch.status = body.status;
  if (body.title?.trim()) patch.title = body.title.trim();
  if (!Object.keys(patch).length) return NextResponse.json({ error: "nothing to update" }, { status: 400 });
  const { data, error } = await db.from("deliverables").update(patch).eq("id", id).select("*").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data);
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const { error } = await db.from("deliverables").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
