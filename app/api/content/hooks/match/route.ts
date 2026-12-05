import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import { matchHooks, type LibraryHook } from "@/lib/content/hooks-llm";

export const runtime = "nodejs";
export const maxDuration = 120;

// Rank the client's hook library by relevance to a specific source video / topic.
// Used by the scriptwriter so the opening hook FITS the video being adapted — not just
// whatever has the most views. Returns the hooks best-fit first.
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { account_id, client_name, source } = await req.json() as
    { account_id: string; client_name?: string; source?: string };
  if (!account_id) return NextResponse.json({ error: "account_id required" }, { status: 400 });

  // Only the curated SAVED library feeds the scriptwriter. Fall back to all hooks if the
  // `saved` column isn't there yet (migration pending).
  const cols = "id, text, source, views, handle";
  let { data, error } = await supabaseAdmin
    .from("hooks").select(cols)
    .eq("account_id", account_id).eq("saved", true).order("views", { ascending: false, nullsFirst: false });
  if (error) ({ data } = await supabaseAdmin
    .from("hooks").select(cols)
    .eq("account_id", account_id).order("views", { ascending: false, nullsFirst: false }));
  const hooks = (data ?? []) as LibraryHook[];
  if (hooks.length === 0) return NextResponse.json([]);

  const ranked = await matchHooks(source ?? "", hooks, client_name ?? "the creator");
  return NextResponse.json(ranked);
}
