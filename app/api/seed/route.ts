import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { seedClients } from "@/lib/seed";

export async function POST() {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const result = await seedClients();
  return NextResponse.json(result);
}
