import { route, ok, fail } from "@/lib/api";
import { supabaseAdmin as db } from "@/lib/supabase";
import { getPerson } from "@/lib/people";
import { markAnswered } from "@/lib/value-actions";
export const runtime = "nodejs";
const idOf = (req: Request) => new URL(req.url).pathname.match(/\/api\/people\/([0-9a-f-]{36})/i)?.[1] ?? null;

/** PATCH /api/people/:id/messages { messageId, status: 'sent' } — "Mark sent" on a worker draft; or { messageId, delete: true } on a note. */
export const PATCH = route(async (req) => {
  const id = idOf(req);
  if (!id) return fail("bad id", 400);
  const b = await req.json().catch(() => null) as { messageId?: string; status?: string; delete?: boolean } | null;
  if (!b?.messageId) return fail("messageId required", 400);
  if (b.delete) {
    const { error } = await db.from("messages").delete().eq("id", b.messageId).eq("contact_id", id).in("source", ["manual", "paste", "worker"]);
    if (error) return fail(error.message);
    return ok({ ok: true });
  }
  if (b.status !== "sent") return fail("only status 'sent' is supported", 400);
  const now = new Date().toISOString();
  const { data: sent, error } = await db.from("messages").update({ status: "sent", occurred_at: now }).eq("id", b.messageId).eq("contact_id", id).eq("status", "draft").select("id");
  if (error) return fail(error.message);
  if (!sent?.length) return ok({ ok: true });
  await db.from("contacts").update({ last_outbound_at: now, updated_at: now }).eq("id", id);
  // an answer to what they wrote after the page: they are answered, the follow-ups carry on weekly (the same as "I sent it" in the Conversation box)
  const person = await getPerson(id);
  if (person?.dream100 && person.value_plan.reply) await markAnswered(id, now);
  return ok({ ok: true });
});
