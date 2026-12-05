import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { readSalesBook } from "@/lib/sales-book";

/** The Sales Book tab: the full call playbook, read live from the vault. */
export async function GET() {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const book = readSalesBook();
  if (!book) return NextResponse.json({ error: "playbook not found in vault" }, { status: 404 });
  return NextResponse.json(book);
}
