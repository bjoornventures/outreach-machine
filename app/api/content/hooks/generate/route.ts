import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import { generateHooks, type LibraryHook } from "@/lib/content/hooks-llm";

export const runtime = "nodejs";
export const maxDuration = 120;

// Generate net-new hook IDEAS from the client's winning hooks + supplied formats, adapted to
// a topic. Persists them as source='generated' (tagged, promotable) and returns them.
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { account_id, client_name, topic } = await req.json() as
    { account_id: string; client_name?: string; topic?: string };
  if (!account_id) return NextResponse.json({ error: "account_id required" }, { status: 400 });

  const { data } = await supabaseAdmin
    .from("hooks").select("id, text, source, views").eq("account_id", account_id);
  const all = (data ?? []) as LibraryHook[];
  const winners = all
    .filter((h) => h.source === "own" || h.source === "competitor")
    .sort((a, b) => (b.views ?? 0) - (a.views ?? 0));
  const formats = all.filter((h) => h.source === "format");

  const ideas = await generateHooks(topic ?? "", winners, formats, client_name ?? "the creator");
  if (ideas.length === 0) return NextResponse.json({ error: "no ideas generated" }, { status: 502 });

  // Persist as 'generated' (upsert dedup). Dedupe WITHIN the batch first — mirror the DB's
  // text_norm expression (trim, lower, collapse whitespace): two ideas normalizing to the
  // same text would hit the same (account_id, text_norm) twice in one upsert and fail it.
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const seen = new Set<string>();
  const rows = ideas
    .filter((text) => { const n = norm(text); if (seen.has(n)) return false; seen.add(n); return true; })
    .map((text) => ({
      account_id, text, source: "generated", last_seen: new Date().toISOString(),
    }));
  const { data: saved, error } = await supabaseAdmin.from("hooks")
    .upsert(rows, { onConflict: "account_id,text_norm" }).select();
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json(saved ?? rows);
}
