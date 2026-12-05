import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { loadIndexEntries, isPending, untaggedRawCount, noPunchRawCount, lastImport, type CuratePunch } from "@/lib/content/broll";

export const runtime = "nodejs";

// List library punches by status (pending | approved | trashed | all), plus counts.
export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const status = searchParams.get("status") || "pending";

  const entries = loadIndexEntries();
  const counts = {
    pending: entries.filter(isPending).length,
    approved: entries.filter(p => p.status === "approved").length,
    trashed: entries.filter(p => p.status === "trashed").length,
    total: entries.length,
    untagged: untaggedRawCount(),
    noPunch: noPunchRawCount(),
  };
  const match = (p: CuratePunch) =>
    status === "all" ? true
    : status === "pending" ? isPending(p)
    : p.status === status;

  const clips = entries.filter(match).map(p => ({
    id: p.id,
    tags: p.tags ?? [],
    description: p.description ?? "",
    folder: p.folder ?? "",
    duration: p.duration ?? 0,
    inSec: p.in_sec ?? 0,
    outSec: p.out_sec ?? (p.in_sec ?? 0) + (p.duration ?? 0),
    sourceDuration: p.source_duration ?? 0,
    status: isPending(p) ? "pending" : p.status,
    sourcePath: p.source_path ?? "",
    qualityNotes: p.quality_notes ?? "",
  }));

  return NextResponse.json({ clips, counts, lastImport: lastImport() });
}
