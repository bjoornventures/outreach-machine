import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";

/** Attach / ignore / un-ignore a meeting. */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { account_id?: string | null; status?: string };

  const patch: Record<string, unknown> = {};
  if (body.account_id !== undefined) {
    patch.account_id = body.account_id;
    patch.status = body.account_id ? "matched" : "unmatched";
  }
  if (body.status === "ignored") patch.status = "ignored";
  if (body.status === "unmatched") { patch.status = "unmatched"; patch.account_id = null; }
  if (!Object.keys(patch).length) return NextResponse.json({ error: "nothing to update" }, { status: 400 });

  const { data, error } = await db.from("meetings").update(patch).eq("id", id).select("*").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data);
}
