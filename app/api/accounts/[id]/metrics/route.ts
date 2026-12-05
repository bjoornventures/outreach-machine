import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";

/** Time-series for the Reach charts: all metric points for an account, oldest first. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const url = new URL(req.url);
  const days = Math.min(Number(url.searchParams.get("days") ?? 90), 365);
  const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

  const { data, error } = await db
    .from("metrics")
    .select("metric, value, captured_on, source_id")
    .eq("account_id", id)
    .gte("captured_on", since)
    .order("captured_on", { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data ?? []);
}
