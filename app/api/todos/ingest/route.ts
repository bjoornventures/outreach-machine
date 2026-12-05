import { NextResponse } from "next/server";
import { extractCommitments } from "@/lib/commitments";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";
import type { TodoOwner, TodoPriority } from "@/lib/tracking-types";

export const runtime = "nodejs";
export const maxDuration = 120;


/**
 * POST /api/todos/ingest — turn any blob of text into owner-tagged to-dos.
 *
 * WHY this exists: to-do extraction only ever ran on Fathom meetings, and Adam's own objection on
 * the 6 Sept call was that the list is therefore never complete — "if I met that guy in person, or
 * if I just did it on email... not everything automatically goes into the to-do list", so he
 * stopped using it. A to-do list you know is partial is worse than none, because you keep the real
 * one in your head anyway.
 *
 * The fix is one endpoint that accepts every other channel: a WhatsApp chat export, a voice-memo
 * transcript, a pasted email thread, notes from a coffee. Same commitment filter as
 * lib/meetings/process.ts so a to-do means the same thing wherever it came from.
 *
 * Deliberately NOT automated against a live WhatsApp/Gmail connection. Alessandro's own warning:
 * "You could do it automated, I would not recommend it, because if my WhatsApp gets blocked, I'm
 * done." Export and paste; the channel stays out of the blast radius.
 */
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = (await req.json().catch(() => ({}))) as {
    text?: string;
    account_id?: string | null;
    /** Where this came from — shown on the to-do so a row is never unexplained. */
    origin?: string;
  };

  const text = (body.text ?? "").trim();
  if (text.length < 20) return NextResponse.json({ error: "paste something longer" }, { status: 400 });

  let accountName: string | null = null;
  if (body.account_id) {
    const { data } = await db.from("accounts").select("name").eq("id", body.account_id).single();
    accountName = (data as { name: string } | null)?.name ?? null;
  }

  const origin = (body.origin ?? "pasted note").slice(0, 60);

  // The filter itself lives in lib/commitments.ts — inbound email (lib/inbound-todos.ts) runs the
  // identical one, so a commitment means the same thing whichever channel carried it.
  let rows;
  try {
    const extracted = await extractCommitments({ text, accountName, origin });
    rows = extracted.map((r) => ({ ...r, account_id: body.account_id || null }));
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }

  if (!rows.length) return NextResponse.json({ created: 0, todos: [] });

  const { data, error } = await db.from("todos").insert(rows).select("*");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ created: data?.length ?? 0, todos: data ?? [] });
}
