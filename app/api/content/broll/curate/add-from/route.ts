import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { ADD_RAW_PUNCHES, BROLL_LIBRARY, spawnEnv } from "@/lib/content/broll";
import { spawn } from "child_process";
import { HOME } from "@/lib/runtime";

export const runtime = "nodejs";
export const maxDuration = 120;

// Add another punch from the SAME source clip as an existing punch (for clips
// with 2+ b-roll moments). Fast (one ffmpeg cut) so it runs synchronously.
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({})) as { id?: string };
  if (!body.id) return NextResponse.json({ error: "id required" }, { status: 400 });

  const out = await new Promise<{ code: number; text: string }>((resolve) => {
    const child = spawn("python3", [ADD_RAW_PUNCHES, "--library", BROLL_LIBRARY, "--from-punch", body.id!], {
      env: spawnEnv(), cwd: `${HOME}/Documents/Claude`,
    });
    let text = "";
    child.stdout.on("data", d => (text += d.toString()));
    child.stderr.on("data", d => (text += d.toString()));
    child.on("close", code => resolve({ code: code ?? 0, text }));
    child.on("error", e => resolve({ code: 1, text: String(e) }));
  });

  if (out.code !== 0) return NextResponse.json({ error: out.text.trim().split("\n").slice(-2).join(" ") || "add failed" }, { status: 500 });
  // Parse the {"added":[...]} line the script prints last.
  let added: string[] = [];
  for (const line of out.text.split("\n")) {
    try { const o = JSON.parse(line); if (Array.isArray(o.added)) added = o.added; } catch {}
  }
  return NextResponse.json({ ok: true, added });
}
