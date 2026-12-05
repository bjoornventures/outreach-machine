import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";

export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const accountId = searchParams.get("account_id");
  if (!accountId) return NextResponse.json({ error: "account_id required" }, { status: 400 });

  const { data, error } = await supabaseAdmin
    .from("pipeline_cards")
    .select("*")
    .eq("account_id", accountId)
    .order("position");
  // A swallowed error here returned 200 [] — the board then rendered an "empty"
  // pipeline as if the cards were deleted. Fail loudly so the client keeps its state.
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data ?? []);
}

export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = await req.json() as {
    account_id: string; title: string; stage: string; notes?: string; script_id?: string;
  };
  // Talking-head SCRIPTS added straight into Record/Recorded (e.g. a ready script) land at the TOP
  // — newest ready-to-record/edit first — matching the board's move behaviour. Everything else
  // (new Ideas, b-roll) appends to the bottom of its stage.
  let isBrollType = false;
  try { isBrollType = JSON.parse(body.notes ?? "{}")?.type === "b-roll"; } catch {}
  const toTop = !isBrollType && (body.stage === "scripting" || body.stage === "editing");

  const { data: edge } = await supabaseAdmin
    .from("pipeline_cards")
    .select("position")
    .eq("account_id", body.account_id)
    .eq("stage", body.stage)
    .order("position", { ascending: toTop }) // toTop → smallest first; else largest first
    .limit(1)
    .single();
  const edgePos = (edge as { position: number } | null)?.position;
  const position = edgePos == null ? 0 : (toTop ? edgePos - 1 : edgePos + 1);

  const { data, error } = await supabaseAdmin
    .from("pipeline_cards")
    .insert({ ...body, position })
    .select()
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json(data);
}

export async function PATCH(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = await req.json() as {
    id: string; stage?: string; position?: number; title?: string; notes?: string; script_id?: string;
    client_status?: string; client_feedback?: string | null;
  };
  const { id, ...updates } = body;

  // `notes` is a JSON blob written by many callers (UI modals, long-running generate/
  // shotlist jobs) that each hold their own snapshot — a whole-value replace lets a stale
  // snapshot clobber keys written in the meantime. Merge incoming keys over the row's
  // CURRENT notes instead; a key explicitly set to null is deleted from the result, so
  // callers can still remove flags.
  if (typeof updates.notes === "string") {
    try {
      const incoming = JSON.parse(updates.notes) as Record<string, unknown>;
      if (incoming && typeof incoming === "object" && !Array.isArray(incoming)) {
        const { data: row, error: readErr } = await supabaseAdmin
          .from("pipeline_cards").select("notes").eq("id", id).single();
        // If the pre-read fails, "merge" would silently degrade to a whole-replace
        // over {} — the exact clobber this merge exists to prevent. Refuse instead.
        if (readErr) return NextResponse.json({ error: `couldn't read current notes: ${readErr.message}` }, { status: 500 });
        let current: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse((row as { notes: string | null } | null)?.notes ?? "{}");
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) current = parsed;
        } catch {}
        const merged: Record<string, unknown> = { ...current };
        for (const [k, v] of Object.entries(incoming)) {
          if (v === null) delete merged[k];
          else merged[k] = v;
        }
        updates.notes = JSON.stringify(merged);
      }
    } catch {} // non-JSON notes — write as-is
  }

  const { data, error } = await supabaseAdmin
    .from("pipeline_cards")
    .update(updates)
    .eq("id", id)
    .select()
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json(data);
}

export async function DELETE(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await req.json() as { id: string };
  const { error } = await supabaseAdmin.from("pipeline_cards").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ ok: true });
}
