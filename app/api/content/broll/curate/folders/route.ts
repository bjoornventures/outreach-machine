import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { BROLL_LIBRARY } from "@/lib/content/broll";
import fs from "fs";

export const runtime = "nodejs";

// List the library's category folders (where curated clips get filed).
export async function GET() {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const skip = new Set(["_new-raw"]);
  let folders: string[] = [];
  try {
    folders = fs.readdirSync(BROLL_LIBRARY, { withFileTypes: true })
      .filter(d => d.isDirectory() && !d.name.startsWith(".") && !skip.has(d.name))
      .map(d => d.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {}
  return NextResponse.json({ folders });
}
