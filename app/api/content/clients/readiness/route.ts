import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import { clientReadiness } from "@/lib/content/provision-client";

export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const { data } = await supabaseAdmin.from("accounts").select("*").eq("id", id).single();
  if (!data) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json(await clientReadiness(data));
}
