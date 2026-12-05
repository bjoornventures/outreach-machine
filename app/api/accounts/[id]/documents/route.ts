import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { getAccount } from "@/lib/accounts";
import { listDocuments, createDocument, type DocumentKind } from "@/lib/documents";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  if (!(await getAccount(id))) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ documents: await listDocuments(id) });
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  if (!(await getAccount(id))) return NextResponse.json({ error: "not found" }, { status: 404 });
  const body = (await req.json()) as { kind?: string; title?: string; body?: string; lang?: "sv" | "en" };
  if (!body.kind) return NextResponse.json({ error: "kind is required" }, { status: 400 });
  try {
    const doc = await createDocument({
      account_id: id, kind: body.kind as DocumentKind,
      title: body.title ?? "", body: body.body, lang: body.lang,
    });
    return NextResponse.json(doc, { status: 201 });
  } catch (e) {
    // createDocument turns the singleton-index violation into a sentence a human can act on;
    // 409 rather than 500 so the UI can show it inline instead of as a crash.
    return NextResponse.json({ error: String(e instanceof Error ? e.message : e) }, { status: 409 });
  }
}
