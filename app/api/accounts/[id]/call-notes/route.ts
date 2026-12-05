// Live call notes for one prospect: start, autosave, end.
//
// Deliberately small and fast — this is written to while a call is in progress, so every handler is
// one read and one write on a single row. No generation, no scraping, no vault work except on end.

import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { getAccount } from "@/lib/accounts";
import { activeSession, endSession, getSessions, patchSession, startSession } from "@/lib/call-notes";

export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const sessions = await getSessions(id);
  return NextResponse.json({ sessions, active: activeSession(sessions) });
}

/** POST { action: "start", title? } | { action: "end", id } */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { action?: string; title?: string; id?: string };

  if (body.action === "end") {
    const account = await getAccount(id);
    if (!account) return NextResponse.json({ error: "account not found" }, { status: 404 });
    const ended = await endSession(account, String(body.id ?? ""));
    if (!ended) return NextResponse.json({ error: "no such call" }, { status: 404 });
    return NextResponse.json(ended);
  }

  return NextResponse.json(await startSession(id, String(body.title ?? "Discovery call")));
}

/** PATCH { id, title?, notes?, asked? } — the autosave. `notes` merges key by key. */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as {
    id?: string; title?: string; notes?: Record<string, string>; asked?: string[];
  };
  if (!body.id) return NextResponse.json({ error: "id is required" }, { status: 400 });

  const updated = await patchSession(id, body.id, {
    title: body.title,
    notes: body.notes,
    asked: Array.isArray(body.asked) ? body.asked.map(String) : undefined,
  });
  if (!updated) return NextResponse.json({ error: "no such call" }, { status: 404 });
  return NextResponse.json(updated);
}
