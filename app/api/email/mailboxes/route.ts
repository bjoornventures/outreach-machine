import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";

export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const email = String(body.email ?? "").trim().toLowerCase();
  if (!body.domain_id || !email) return NextResponse.json({ error: "domain_id and email are required" }, { status: 400 });

  const { data, error } = await db
    .from("email_mailboxes")
    .insert({
      domain_id: body.domain_id,
      email,
      sender_name: body.sender_name || null,
      status: ["pending", "warming", "active", "paused"].includes(String(body.status)) ? body.status : "pending",
      warmup_started_on: body.warmup_started_on || null,
      target_daily: Number(body.target_daily) || 40,
      notes: body.notes || null,
    })
    .select("*")
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data);
}
