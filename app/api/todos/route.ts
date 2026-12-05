import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";
import type { Todo, TodoOwner, TodoPriority } from "@/lib/tracking-types";

const TODO_OWNERS: TodoOwner[] = ["me", "client", "team"];
const TODO_PRIORITIES: TodoPriority[] = ["urgent", "normal", "later"];

/** List to-dos. ?scope=general → only client-less; ?open=1 → only not-done. */
export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const url = new URL(req.url);
  let q = db.from("todos").select("*")
    .order("done", { ascending: true })
    .order("due_on", { ascending: true, nullsFirst: false })
    .order("created_at", { ascending: false });
  if (url.searchParams.get("scope") === "general") q = q.is("account_id", null);
  if (url.searchParams.get("open") === "1") q = q.eq("done", false);
  const { data, error } = await q;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data ?? []);
}

/** Create a to-do — client-scoped (account_id set) or general (account_id null). */
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as {
    text?: string;
    account_id?: string | null;
    due_on?: string | null;
    owner?: TodoOwner;
    priority?: TodoPriority;
  };
  if (!body.text?.trim()) return NextResponse.json({ error: "text is required" }, { status: 400 });

  // A to-do owned by the client is one Adam is waiting on, not one he does — it opens in
  // 'waiting' so it never lands in "you today".
  const owner: TodoOwner = body.owner && TODO_OWNERS.includes(body.owner) ? body.owner : "me";

  const { data, error } = await db
    .from("todos")
    .insert({
      account_id: body.account_id || null,
      text: body.text.trim(),
      due_on: body.due_on || null,
      source: "manual",
      owner,
      state: owner === "me" ? "open" : "waiting",
      priority: body.priority && TODO_PRIORITIES.includes(body.priority) ? body.priority : "normal",
    })
    .select("*")
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data as Todo);
}
