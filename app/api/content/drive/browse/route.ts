import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { listDriveFolder } from "@/lib/onboarding/google-drive";

export const runtime = "nodejs";

// Browse a Google Drive folder (subfolders + video files) for the Editing-tab clip picker.
// Default folder is "root" (My Drive). The UI tracks its own breadcrumb as it descends.
export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const folderId = searchParams.get("folderId") || "root";
  try {
    const { name, parents, entries } = await listDriveFolder(folderId);
    return NextResponse.json({
      folderId,
      name,
      parent: parents[0] ?? (folderId === "root" ? null : "root"),
      folders: entries.filter(e => e.isFolder).map(e => ({ id: e.id, name: e.name })),
      files: entries.filter(e => !e.isFolder).map(e => ({ id: e.id, name: e.name, size: e.size })),
    });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
