import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";
import { syncSource } from "@/lib/connectors";
import type { DataSource } from "@/lib/tracking-types";

export const maxDuration = 300;

/** Sync one source right now (the "Sync" button on a source chip). */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;

  const { data } = await db.from("data_sources").select("*").eq("id", id).single();
  if (!data) return NextResponse.json({ error: "source not found" }, { status: 404 });

  const outcome = await syncSource(data as DataSource);
  return NextResponse.json(outcome, { status: outcome.ok ? 200 : 500 });
}
