import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { loadIndexEntries, saveIndexEntries } from "@/lib/content/broll";

export const runtime = "nodejs";

// Edit a punch's tags and/or description.
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({})) as { id?: string; tags?: string[]; description?: string };
  if (!body.id) return NextResponse.json({ error: "id required" }, { status: 400 });

  const entries = loadIndexEntries();
  const e = entries.find(x => x.id === body.id);
  if (!e) return NextResponse.json({ error: "not found" }, { status: 404 });

  if (Array.isArray(body.tags)) {
    const tags = body.tags.map(t => String(t).trim().toLowerCase()).filter(Boolean);
    if (tags.length) e.tags = tags;
  }
  if (typeof body.description === "string") {
    const d = body.description.trim();
    if (d) e.description = d;
  }

  if (!saveIndexEntries(entries)) return NextResponse.json({ error: "write failed" }, { status: 500 });
  return NextResponse.json({ ok: true, tags: e.tags, description: e.description });
}
