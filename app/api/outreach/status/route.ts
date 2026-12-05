import { route, ok } from "@/lib/api";
import { db } from "@/lib/db";

export const runtime = "nodejs";

// GET /api/outreach/status
//
// Why the queue is empty, in numbers.
//
// An empty Do-now list is the normal end state — it means the work is done. But it looks
// identical to a broken page, and right after a migration it IS misleading: 3,137 people are
// sitting in the database, deliberately parked, and the queue says "nothing to send". This
// endpoint exists so the page can tell those two states apart and say which one it is.
export const GET = route(async () => {
  const count = async (build: (q: ReturnType<typeof db.from>) => unknown) => {
    const q = build(db.from("contacts")) as { count: number | null };
    return (await (q as unknown as Promise<{ count: number | null }>)).count ?? 0;
  };
  void count;

  const [total, paused, active, replied, booked] = await Promise.all([
    db.from("contacts").select("*", { count: "exact", head: true }),
    db.from("contacts").select("*", { count: "exact", head: true }).not("hold", "is", null),
    db.from("contacts").select("*", { count: "exact", head: true }).eq("status", "active").is("hold", null),
    db.from("contacts").select("*", { count: "exact", head: true }).eq("status", "replied"),
    db.from("contacts").select("*", { count: "exact", head: true }).eq("status", "booked"),
  ]);

  // The next thing that will happen, whenever that is — so "nothing today" can say "next: …"
  // rather than leaving the page looking dead.
  const { data: next } = await db.from("touches")
    .select("due_at, label, auto, channel")
    .eq("status", "pending").not("due_at", "is", null)
    .gt("due_at", new Date().toISOString())
    .order("due_at", { ascending: true }).limit(1);

  const { count: touchCount } = await db.from("touches").select("*", { count: "exact", head: true });
  const { count: migrated } = await db.from("contacts")
    .select("*", { count: "exact", head: true }).eq("hold_note", "migrated — awaiting unpause");

  return ok({
    ok: true,
    contacts: total.count ?? 0,
    paused: paused.count ?? 0,
    migratedAwaitingResume: migrated ?? 0,
    active: active.count ?? 0,
    replied: replied.count ?? 0,
    booked: booked.count ?? 0,
    touches: touchCount ?? 0,
    next: next?.[0] ?? null,
  });
});
