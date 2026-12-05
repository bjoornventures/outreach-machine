import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";
import { CONNECTORS } from "@/lib/connectors";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const { data, error } = await db
    .from("data_sources")
    .select("*")
    .eq("account_id", id)
    .order("created_at", { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data ?? []);
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { type?: string; config?: Record<string, string> };

  if (!body.type || !CONNECTORS[body.type]) {
    return NextResponse.json({ error: `unknown connector type: ${body.type}` }, { status: 400 });
  }

  // One source per type per account — a second source of the same type emits a duplicate metric point
  // per day, which plots as a sawtooth. Update the existing config instead of inserting a duplicate.
  const { data: dup } = await db
    .from("data_sources").select("id").eq("account_id", id).eq("type", body.type).limit(1);
  if (dup && dup.length) {
    return NextResponse.json(
      { error: `A ${body.type} source already exists for this account — edit or remove it instead of adding another.` },
      { status: 409 },
    );
  }

  const { data, error } = await db
    .from("data_sources")
    .insert({ account_id: id, type: body.type, config: body.config ?? {} })
    .select("*")
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data);
}
