import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || !body.received_on) {
    return NextResponse.json({ error: "amount and received_on are required" }, { status: 400 });
  }

  const { data, error } = await db
    .from("revenue_entries")
    .insert({
      account_id: id,
      deal_id: body.deal_id || null,
      amount,
      received_on: String(body.received_on),
      note: body.note || null,
    })
    .select("*")
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data);
}
