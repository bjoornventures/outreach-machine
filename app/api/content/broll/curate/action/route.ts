import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { loadIndexEntries, saveIndexEntries } from "@/lib/content/broll";

export const runtime = "nodejs";

// Approve / trash / reset a single library punch.
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({})) as { id?: string; action?: string };
  const { id, action } = body;
  if (!id || !action) return NextResponse.json({ error: "id + action required" }, { status: 400 });

  const entries = loadIndexEntries();
  const e = entries.find(x => x.id === id);
  if (!e) return NextResponse.json({ error: "not found" }, { status: 404 });

  if (action === "approve") e.status = "approved";
  else if (action === "trash") e.status = "trashed";
  else if (action === "reset") e.status = "pending";
  else return NextResponse.json({ error: "bad action" }, { status: 400 });

  if (!saveIndexEntries(entries)) return NextResponse.json({ error: "write failed" }, { status: 500 });
  return NextResponse.json({ ok: true, status: e.status });
}
