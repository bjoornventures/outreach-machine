import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { getDocument, updateDocument, deleteDocument } from "@/lib/documents";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const doc = await getDocument((await ctx.params).id);
  return doc ? NextResponse.json(doc) : NextResponse.json({ error: "not found" }, { status: 404 });
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const patch = (await req.json()) as { title?: string; body?: string; lang?: "sv" | "en"; status?: "draft" | "current" | "archived" };

  // ── THE SAME GUARD THE MIRROR NOW HAS, FROM THE OTHER SIDE ─────────────────
  //
  // A system-owned document (a transcript, a Client Context) is rebuilt from rows on the next
  // cron tick. Accepting an edit to one here would take Adam's typing, save it, show him a
  // success, and throw it away within the hour — which is precisely the failure that made
  // migration 0043 necessary, just pointed the other way. Refuse it with the reason instead.
  const current = await getDocument(id);
  if (!current) return NextResponse.json({ error: "not found" }, { status: 404 });
  const editsContent = patch.body !== undefined || patch.title !== undefined;
  if (current.owner === "system" && editsContent) {
    return NextResponse.json({
      error:
        `"${current.title}" is generated from the database and rebuilt every hour, so an edit here ` +
        `would be overwritten. Change what it is built FROM — the meeting, the to-dos, the account ` +
        `— and it will follow on the next rebuild.`,
    }, { status: 409 });
  }

  try {
    return NextResponse.json(await updateDocument(id, patch));
  } catch (e) {
    return NextResponse.json({ error: String(e instanceof Error ? e.message : e) }, { status: 400 });
  }
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  await deleteDocument((await ctx.params).id);
  return NextResponse.json({ ok: true });
}
