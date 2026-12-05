import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { listVersions } from "@/lib/documents";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ versions: await listVersions((await ctx.params).id) });
}
