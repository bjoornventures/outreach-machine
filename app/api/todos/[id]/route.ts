import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";
import type { TodoOwner, TodoPriority, TodoState } from "@/lib/tracking-types";

const TODO_OWNERS: TodoOwner[] = ["me", "client", "team"];
const TODO_STATES: TodoState[] = ["open", "waiting", "blocked", "done"];
const TODO_PRIORITIES: TodoPriority[] = ["urgent", "normal", "later"];

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as {
    done?: boolean;
    text?: string;
    due_on?: string | null;
    owner?: TodoOwner;
    state?: TodoState;
    priority?: TodoPriority;
    blocked_reason?: string | null;
    /** YYYY-MM-DD to park until, or null to un-park. See migration 0044. */
    snoozed_until?: string | null;
    snooze_reason?: string | null;
  };

  const patch: Record<string, unknown> = {};
  // `done` and `state` are reconciled by a DB trigger (migration 0027), so callers may send
  // either. TodosTab and QuickTodo still send `done`; the Today screen sends `state`.
  if (typeof body.done === "boolean") patch.done = body.done;
  if (typeof body.text === "string" && body.text.trim()) patch.text = body.text.trim();
  if (body.due_on !== undefined) patch.due_on = body.due_on || null;
  if (body.owner && TODO_OWNERS.includes(body.owner)) patch.owner = body.owner;
  if (body.state && TODO_STATES.includes(body.state)) patch.state = body.state;
  if (body.priority && TODO_PRIORITIES.includes(body.priority)) patch.priority = body.priority;
  if (body.blocked_reason !== undefined) patch.blocked_reason = body.blocked_reason || null;

  // ── PARKING ─────────────────────────────────────────────────────────────────────────────────
  // A park is a date plus a state, and the two must move together. Setting `snoozed_until` while
  // leaving state='open' would produce a row that is filtered out of /today by the date but still
  // picked up by anything reading `state` — a to-do that is invisible and being worked on at the
  // same time. So the state is forced here rather than trusted to the caller.
  if (body.snoozed_until !== undefined) {
    const until = (body.snoozed_until ?? "").trim();
    if (until) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(until)) {
        return NextResponse.json({ error: "snoozed_until must be YYYY-MM-DD" }, { status: 400 });
      }
      patch.snoozed_until = until;
      patch.state = "waiting";
    } else {
      // Un-parking is the same move in reverse: the date goes and the row is Adam's again today.
      patch.snoozed_until = null;
      patch.state = "open";
    }
  }
  if (body.snooze_reason !== undefined) patch.snooze_reason = body.snooze_reason?.trim() || null;

  if (!Object.keys(patch).length) return NextResponse.json({ error: "nothing to update" }, { status: 400 });

  const { data, error } = await db.from("todos").update(patch).eq("id", id).select("*").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data);
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const { error } = await db.from("todos").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
