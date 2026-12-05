import { route, ok, fail } from "@/lib/api";
import { addGift, addPersonFrom, answerSent, approveSend, unapproveSend, askAgain, askNow, giftSent, isTalkChannel, laterOff, pendingReply, saveMine, saveTheirs, setLater, startTalk, stopTalk, talkOutcome, talkState } from "@/lib/talk";

export const runtime = "nodejs";
const idOf = (req: Request) => new URL(req.url).pathname.match(/\/api\/people\/([0-9a-f-]{36})/i)?.[1] ?? null;

/** GET /api/people/:id/talk[?order=] → the latest answer (or that one) and a reply the Mac caught that isn't on the record yet. */
export const GET = route(async (req) => {
  const id = idOf(req);
  if (!id) return fail("bad id", 400);
  const order = new URL(req.url).searchParams.get("order");
  const [talk, pending] = await Promise.all([talkState(id, order), order ? Promise.resolve(null) : pendingReply(id)]);
  return ok({ talk, pending });
});

/**
 * POST /api/people/:id/talk
 *   { action: "wrote", text, channel }               they wrote: on the record, the Mac is asked what to answer
 *   { action: "save", who: "them"|"me", text, channel } on the record, no answer asked for
 *   { action: "ask" }                                 nothing new from them: what should he send now
 *   { action: "again", hint }                         the same again, changed the way he says
 *   { action: "sent", message_id, body?, subject? }   he sent it (maybe with his own changes)
 *   { action: "approve", body, channel, message_id?, subject? }  Send it: the machine sends these words through his browser (approveSend)
 *   { action: "unapprove", message_id }               not after all, while it has not gone yet
 *   { action: "add_person", name, email?, role? }     someone they sent him to gets their own card
 *   { action: "stop" }                                stop waiting: the running answer is marked failed ("Stopped")
 *   { action: "outcome", kind: "no"|"booked", channel?, said? }  they said no (off the list, deal lost) or booked a call (the deal is made)
 *   { action: "later", until: "YYYY-MM-DD", channel?, said? }  interested, later: the CRM's Later section, no follow-ups, a reminder on that day
 *   { action: "later_off" }                           back from Later, the follow-ups go on
 *   { action: "gift", what }                          a gift for someone in Later
 *   { action: "gift_sent", index, sent? }             that gift went out (sent: false takes it back)
 */
export const POST = route(async (req) => {
  const id = idOf(req);
  if (!id) return fail("bad id", 400);
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const s = (k: string) => (typeof b?.[k] === "string" ? (b[k] as string) : "");
  switch (b?.action) {
    case "wrote":
      if (!isTalkChannel(b.channel)) return fail("Pick where they wrote.", 400);
      return ok(await startTalk(id, { text: s("text"), channel: b.channel, at: s("at") || undefined }));
    case "save":
      if (!isTalkChannel(b.channel)) return fail("Pick the platform.", 400);
      if (b.who === "me") { await saveMine(id, { text: s("text"), channel: b.channel, at: s("at") || undefined }); return ok({ ok: true }); }
      return ok(await saveTheirs(id, { text: s("text"), channel: b.channel, at: s("at") || undefined }));
    case "ask":
      return ok(await askNow(id, s("hint") || null));
    case "again":
      if (!s("hint").trim()) return fail("Say what to change.", 400);
      return ok(await askAgain(id, s("hint")));
    case "sent":
      if (!s("message_id")) return fail("Which message?", 400);
      await answerSent(id, { message_id: s("message_id"), body: s("body") || undefined, subject: typeof b.subject === "string" || b.subject === null ? (b.subject as string | null) : undefined });
      return ok({ ok: true });
    case "approve":
      return ok(await approveSend(id, { message_id: s("message_id") || null, body: s("body"), channel: s("channel"), subject: typeof b.subject === "string" || b.subject === null ? (b.subject as string | null) : undefined }));
    case "unapprove":
      if (!s("message_id")) return fail("Which message?", 400);
      return ok({ ok: await unapproveSend(id, s("message_id")) });
    case "add_person":
      return ok(await addPersonFrom(id, { name: s("name"), email: s("email") || null, role: s("role") || null }));
    case "stop":
      await stopTalk(id);
      return ok({ ok: true });
    case "outcome":
      if (b.kind !== "no" && b.kind !== "booked") return fail("No or booked?", 400);
      return ok(await talkOutcome(id, { kind: b.kind, channel: s("channel") || null, said: s("said") || null }));
    case "later":
      await setLater(id, { until: s("until"), said: s("said") || null, channel: s("channel") || null });
      return ok({ ok: true });
    case "later_off":
      await laterOff(id);
      return ok({ ok: true });
    case "gift":
      await addGift(id, s("what"));
      return ok({ ok: true });
    case "gift_sent":
      if (typeof b.index !== "number") return fail("Which gift?", 400);
      await giftSent(id, b.index, b.sent !== false);
      return ok({ ok: true });
    default:
      return fail("unknown action", 400);
  }
});
