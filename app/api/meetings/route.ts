import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";

export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const url = new URL(req.url);
  const status = url.searchParams.get("status");
  const accountId = url.searchParams.get("account_id");
  const limit = Math.min(Number(url.searchParams.get("limit") ?? 100), 500);

  let q = db.from("meetings").select("*").order("meeting_date", { ascending: false }).limit(limit);
  if (status) q = q.eq("status", status);
  if (accountId) q = q.eq("account_id", accountId);

  const { data, error } = await q;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data ?? []);
}
