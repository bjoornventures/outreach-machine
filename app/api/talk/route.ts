import { route, ok, fail } from "@/lib/api";
import { newTalkPerson, talkLists } from "@/lib/talk";

export const runtime = "nodejs";

/** GET /api/talk → who is waiting for an answer, and the conversations of the last 30 days. */
export const GET = route(async () => ok(await talkLists()));

/** POST /api/talk { action: "new", name } → a new person (a CRM prospect) to start a conversation with. */
export const POST = route(async (req) => {
  const b = (await req.json().catch(() => null)) as { action?: string; name?: string } | null;
  if (b?.action !== "new") return fail("unknown action", 400);
  return ok(await newTalkPerson(b.name ?? ""));
});
