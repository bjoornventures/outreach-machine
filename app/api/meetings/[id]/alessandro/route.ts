import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { attachToAlessandro, detachFromAlessandro } from "@/lib/meetings/alessandro";

/** Attach a meeting to the Alessandro KB — moves its transcript into his vault folder. */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const res = await attachToAlessandro(id);
  return res.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: res.error }, { status: 400 });
}

/** Send it back to the Meetings inbox. */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const res = await detachFromAlessandro(id);
  return res.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: res.error }, { status: 400 });
}
