import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { importFromOutreach } from "@/lib/import-outreach";

export async function POST() {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const result = await importFromOutreach();
  if (result.error) return NextResponse.json(result, { status: 500 });
  return NextResponse.json(result);
}
