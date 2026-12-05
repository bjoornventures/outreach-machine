import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";
import { ALESSANDRO_TRANSCRIPTS, listKbFiles, readKbFile } from "@/lib/meetings/alessandro";
import type { Meeting } from "@/lib/tracking-types";

/**
 * The Alessandro tab: his calls (meetings whose transcript sits in his vault folder) plus the
 * KB topic files on disk. `?file=Sales.md` returns one topic file's contents.
 */
export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const file = new URL(req.url).searchParams.get("file");
  if (file) {
    const content = readKbFile(file);
    if (content === null) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json({ name: file, content });
  }

  const { data, error } = await db
    .from("meetings")
    .select("*")
    .like("vault_path", `${ALESSANDRO_TRANSCRIPTS}/%`)
    .order("meeting_date", { ascending: false })
    .limit(200);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ meetings: (data ?? []) as Meeting[], kb_files: listKbFiles() });
}
