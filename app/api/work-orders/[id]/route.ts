import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";

/**
 * Dismiss a work order.
 *
 * The only mutation this route offers, because it is the only one missing. Every other transition
 * belongs to the loop that owns the row: /execute advances steps and marks done/failed, and a
 * to-do closing retires its order through the trigger in 0044.
 *
 * What had no owner at all was a FAILED order. lib/agency-today.ts renders them on purpose — a run
 * that stopped and left nothing behind is the loudest thing the loop can report — but nothing could
 * take one off the board, so the first failure became permanent furniture. The Cole row sat there
 * for 36 hours proposing to build a concept that had been live for a week.
 *
 * Dismissing is not completing. `status='dismissed'` keeps the steps and the failure reason in
 * history and simply stops the row being today.
 */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { status?: string; dismissed_reason?: string };

  if (body.status !== "dismissed") {
    return NextResponse.json({ error: "only status:'dismissed' is accepted here" }, { status: 400 });
  }

  const { data, error } = await db
    .from("work_orders")
    .update({
      status: "dismissed",
      dismissed_reason: body.dismissed_reason?.trim() || "dismissed by Adam",
      // The blocker goes with it. A dismissed row that still carries its question reads, in
      // history, as though the question was never answered.
      blocked_reason: null,
      needs: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .select("id")
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data);
}
