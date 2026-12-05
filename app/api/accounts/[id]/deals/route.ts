import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

  const amount = Number(body.amount);
  if (!body.title || !Number.isFinite(amount)) {
    return NextResponse.json({ error: "title and amount are required" }, { status: 400 });
  }

  // No status sent: a deal on a client is money already agreed (active, counts in MRR); on a
  // prospect it is still an offer (proposed).
  let status = ["proposed", "active", "ended"].includes(String(body.status)) ? String(body.status) : null;
  if (!status) {
    const { data: acc } = await db.from("accounts").select("kind").eq("id", id).maybeSingle();
    status = (acc as { kind?: string } | null)?.kind === "client" ? "active" : "proposed";
  }
  // Adam bills in dollars by default; SEK and EUR are the other two he uses.
  const currency = String(body.currency ?? "").trim().toUpperCase();

  const { data, error } = await db
    .from("deals")
    .insert({
      account_id: id,
      title: String(body.title),
      amount,
      currency: /^[A-Z]{3}$/.test(currency) ? currency : "USD",
      interval: body.interval === "monthly" ? "monthly" : "one_off",
      status,
      started_at: body.started_at || (status === "active" ? new Date().toISOString().slice(0, 10) : null),
      notes: body.notes || null,
    })
    .select("*")
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data);
}
