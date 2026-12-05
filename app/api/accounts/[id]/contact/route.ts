import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { db } from "@/lib/db";
import { ensureContactForAccount } from "@/lib/account-contact";

// "Start the conversation log" on a person's Notes tab: gives an account its contacts row.
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const { data } = await db.from("accounts").select("id, name, company, email, linkedin_url, website, instagram_handle, whatsapp, phone, youtube_handle, tiktok_handle, kind, contact_id").eq("id", id).maybeSingle();
  if (!data) return NextResponse.json({ error: "not found" }, { status: 404 });
  try {
    const r = await ensureContactForAccount(data as Parameters<typeof ensureContactForAccount>[0]);
    return NextResponse.json(r);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
