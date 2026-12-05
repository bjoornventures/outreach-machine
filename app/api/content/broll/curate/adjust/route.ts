import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { RECUT_PUNCH, BROLL_LIBRARY, ENV_FILE, FULL_PATH } from "@/lib/content/broll";
import { spawn } from "child_process";

export const runtime = "nodejs";
export const maxDuration = 120;

// Re-cut a punch's in/out (+ proxy) via recut_punch.py, then mark it approved.
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({})) as { id?: string; inSec?: number; outSec?: number };
  if (!body.id || body.inSec == null || body.outSec == null) {
    return NextResponse.json({ error: "id + inSec + outSec required" }, { status: 400 });
  }

  const out = await new Promise<{ code: number; text: string }>((resolve) => {
    const child = spawn("python3", [
      RECUT_PUNCH, "--library", BROLL_LIBRARY, "--id", body.id!,
      "--in", String(body.inSec), "--out", String(body.outSec),
    ], { env: { ...process.env, ENV_FILE, PATH: FULL_PATH } });
    let text = "";
    child.stdout.on("data", d => (text += d.toString()));
    child.stderr.on("data", d => (text += d.toString()));
    child.on("close", code => resolve({ code: code ?? 0, text }));
    child.on("error", e => resolve({ code: 1, text: String(e) }));
  });

  if (out.code !== 0) return NextResponse.json({ error: out.text.trim().split("\n").slice(-2).join(" ") || "recut failed" }, { status: 500 });
  return NextResponse.json({ ok: true });
}
