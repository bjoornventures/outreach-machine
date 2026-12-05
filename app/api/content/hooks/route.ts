import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";

export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const accountId = searchParams.get("account_id");
  if (!accountId) return NextResponse.json({ error: "account_id required" }, { status: 400 });
  const { data } = await supabaseAdmin
    .from("hooks").select("*").eq("account_id", accountId).order("views", { ascending: false, nullsFirst: false });
  return NextResponse.json(data ?? []);
}

// Add a hook by hand — primarily Adam-supplied hook FORMATS (templates) pulled from his
// research, but works for any source. Upserts so duplicates just refresh, never stack.
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { account_id, text, source } = await req.json() as { account_id: string; text: string; source?: string };
  if (!account_id || !text?.trim()) return NextResponse.json({ error: "account_id and text required" }, { status: 400 });
  // A hand-added hook is a deliberate keep — it lands directly in the Saved library.
  // Fall back to an insert without `saved` if that column doesn't exist yet (migration not run).
  const base = { account_id, text: text.trim(), source: source ?? "format", last_seen: new Date().toISOString() };
  let { data, error } = await supabaseAdmin.from("hooks")
    .upsert({ ...base, saved: true }, { onConflict: "account_id,text_norm" }).select().single();
  if (error) ({ data, error } = await supabaseAdmin.from("hooks")
    .upsert(base, { onConflict: "account_id,text_norm" }).select().single());
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data);
}

// Toggle a hook between Unsaved and Saved (curation).
export async function PATCH(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id, saved } = await req.json() as { id: string; saved: boolean };
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const { error } = await supabaseAdmin.from("hooks").update({ saved }).eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const { error } = await supabaseAdmin.from("hooks").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
