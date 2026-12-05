import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import { claudeSem } from "@/lib/content/concurrency";
import { spawn } from "child_process";
import os from "os";
import { HOME } from "@/lib/runtime";

export const runtime = "nodejs";
export const maxDuration = 300;

const CLAUDE = `${HOME}/.local/bin/claude`;

/** Generate a numbered shot list for a pipeline idea card from its script + viral breakdown. */
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { cardId } = await req.json() as { cardId: string };

  const { data: card } = await supabaseAdmin.from("pipeline_cards").select("*").eq("id", cardId).single();
  if (!card) return NextResponse.json({ error: "card not found" }, { status: 404 });

  let meta: Record<string, unknown> = {};
  try { meta = JSON.parse((card as { notes: string | null }).notes ?? "{}"); } catch {}

  const title = (card as { title: string }).title;
  const script = (meta.generatedScript as string) || "";
  const analysis = (meta.sourceAnalysis as string) || "";
  const source = (meta.source as string) || "";

  const prompt = `You are a short-form video director. Produce a concise SHOT LIST for filming the talking-head reel below — the sequence of shots/scenes the creator needs to capture.

Return ONLY a JSON array of short strings (no preamble, no markdown fence, do not address anyone). Each string is one shot, in filming order, e.g. "Hook line — tight face-to-camera, eye contact". 5-10 shots. Cover the hook, the main beats, any B-roll/cutaway moments, and the closing.

VIDEO IDEA: ${title}
${analysis ? `\nVIRAL STRUCTURE IT'S MODELLED ON:\n${analysis}` : ""}
${script ? `\nSCRIPT:\n${script.slice(0, 4000)}` : source ? `\nSOURCE NOTES:\n${source.slice(0, 2000)}` : ""}`;

  const { ANTHROPIC_API_KEY: _s, ...rest } = process.env;
  const env = { ...rest, PATH: `${os.homedir()}/.local/bin:${os.homedir()}/miniconda3/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${rest.PATH ?? ""}` };

  // Through claudeSem (like every other claude spawn) with a hard timeout — dev never
  // enforces maxDuration, so an unguarded stall here would hang the request forever.
  // A non-zero exit resolves to "" (never the CLI's error text — the line-split fallback
  // below would happily persist "You've hit your session limit" as a shot list).
  const out: string = await claudeSem.run(() => new Promise((resolve) => {
    const child = spawn(CLAUDE, ["-p"], { stdio: ["pipe", "pipe", "pipe"], env, cwd: `${HOME}/Documents/Claude` });
    let settled = false;
    const finish = (val: string) => { if (!settled) { settled = true; clearTimeout(timer); resolve(val); } };
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} finish(""); }, 180_000);
    child.stdin.on("error", () => {});
    child.stdin.write(prompt); child.stdin.end();
    let buf = "";
    child.stdout.on("data", d => buf += d.toString());
    child.on("close", (code) => finish(code === 0 ? buf : ""));
    child.on("error", () => finish(""));
  }));

  // Parse a JSON array; fall back to splitting non-empty lines.
  let shots: string[] = [];
  try {
    const match = out.match(/\[[\s\S]*\]/);
    if (match) shots = (JSON.parse(match[0]) as unknown[]).map(s => String(s).trim()).filter(Boolean);
  } catch {}
  if (shots.length === 0) {
    shots = out.split("\n").map(l => l.replace(/^[\s\-*\d.)]+/, "").trim()).filter(l => l.length > 4).slice(0, 10);
  }
  if (shots.length === 0) return NextResponse.json({ error: "empty shot list" }, { status: 500 });

  const shotList = shots.map(text => ({ text, done: false }));
  // Merge into the card's CURRENT notes — the LLM call above runs long enough for the card
  // to have been edited meanwhile; writing the stale `meta` snapshot would clobber those edits.
  let currentMeta = meta;
  try {
    const { data: fresh } = await supabaseAdmin.from("pipeline_cards").select("notes").eq("id", cardId).single();
    const parsed = JSON.parse((fresh as { notes: string | null } | null)?.notes ?? "");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) currentMeta = parsed as Record<string, unknown>;
  } catch {}
  const updatedNotes = JSON.stringify({ ...currentMeta, shotList });
  const { error: saveErr } = await supabaseAdmin.from("pipeline_cards").update({ notes: updatedNotes }).eq("id", cardId);
  // An ignored save error returned ok:true while the list evaporated on reload.
  if (saveErr) return NextResponse.json({ error: `generated, but saving failed: ${saveErr.message}` }, { status: 500 });

  return NextResponse.json({ ok: true, shotList });
}
