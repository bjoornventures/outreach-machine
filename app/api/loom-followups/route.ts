import { route, ok, fail } from "@/lib/api";
import { db } from "@/lib/db";
import { chatLinks } from "@/lib/send-links";
import { approveSend, saveMine, talkChannelOf, unapproveSend } from "@/lib/talk";
import type { Ch } from "@/lib/cadence";

export const runtime = "nodejs";

/**
 * The Loom follow-ups page (14 Nov 2026): one card a person, the follow-up already written, one button a platform.
 *   GET                                  every card still to do, plus the ones done in the last 24 h (so Back still finds them)
 *   POST { id, action: "sent", channel, body? }   he pressed a platform: on the record as sent there (talk.saveMine), the card is done
 *   POST { id, action: "approve", channel, body? } Send it: the machine sends it there through his browser; the card waits as "queued" and turns to sent when it has gone
 *   POST { id, action: "unsent" }        take it back (the message on the record stays, it's only the card)
 *   POST { id, action: "skip" }          not this one
 *   POST { id, action: "edit", body }    his own words in the box
 */
export const GET = route(async () => {
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const { data, error } = await db.from("loom_followups")
    .select("id,contact_id,stands,they_said,body,subject,email_to,gmail_thread,channels,status,sent_on,sent_at,created_at,contacts(full_name,company,email,emails,instagram_handle,linkedin_url,facebook_url,whatsapp,x_handle,links,value_plan)")
    .or(`status.eq.todo,sent_at.gte.${since}`).or("subject.is.null,subject.neq.voice").order("created_at", { ascending: true });   // voice messages are on Today only: he speaks them himself
  if (error) return fail(error.message);
  const cards = (data ?? []).map((r) => {
    const c = (r as unknown as { contacts: Record<string, unknown> }).contacts ?? {};
    // someone they sent him to (email_to): a fresh email to that address, not the card's
    // gmail_thread: the thread this one answers in, when it isn't the card's own (Tobias, Patrik)
    const vp = { ...((c.value_plan as object) ?? {}), ...(r.email_to ? { gmail_thread: null } : {}), ...(r.gmail_thread ? { gmail_thread: r.gmail_thread } : {}) };
    const link = chatLinks({ ...c, ...(r.email_to ? { email: r.email_to, emails: [] } : {}), value_plan: vp });
    const slug = (c.value_plan as { page_slug?: string } | null)?.page_slug;
    return {
      id: r.id, contact_id: r.contact_id, name: (c.full_name as string) ?? "?", company: (c.company as string) ?? null,
      stands: r.stands, email_to: r.email_to, they_said: r.they_said, body: r.body, subject: r.subject, status: r.status, sent_on: r.sent_on ?? [],
      channels: ((r.channels ?? []) as Ch[]).map((ch) => ({ ch, url: link(ch, { subject: r.subject, body: null }) })).filter((x) => x.url),
      page: slug ? `https://hub.yourbrand.example/v/${slug}` : null,
    };
  });
  return ok({ cards });
});

export const POST = route(async (req) => {
  const b = (await req.json().catch(() => null)) as { id?: string; action?: string; channel?: string; body?: string } | null;
  if (!b?.id) return fail("Which card?", 400);
  const { data: card, error } = await db.from("loom_followups").select("id,contact_id,body,subject,sent_on,status,message_id,email_to").eq("id", b.id).maybeSingle();
  if (error) return fail(error.message);
  if (!card) return fail("That card is gone.", 404);
  const now = new Date().toISOString();
  switch (b.action) {
    case "sent": {
      if (!b.channel) return fail("Which platform?", 400);
      const body = (b.body ?? card.body).trim();
      if (!(card.sent_on ?? []).includes(b.channel)) await saveMine(card.contact_id, { text: body, channel: talkChannelOf(b.channel) });
      const sent_on = [...new Set([...(card.sent_on ?? []), b.channel])];
      await db.from("loom_followups").update({ status: "sent", sent_on, sent_at: now, body }).eq("id", card.id);
      return ok({ ok: true, sent_on });
    }
    case "approve": {
      if (!b.channel) return fail("Which platform?", 400);
      // a card that goes to someone else's address (email_to) is a new email the machine has no thread for: that one stays by hand
      if (card.email_to) return fail("This one goes to someone else's address. Use Copy and open for it.", 400);
      if (card.subject === "voice") return fail("This one is a voice message. Record it yourself, then press I sent it.", 400);
      const body = (b.body ?? card.body).trim();
      const m = await approveSend(card.contact_id, { message_id: card.message_id ?? null, body, channel: b.channel, subject: card.subject ?? null });
      await db.from("loom_followups").update({ status: "queued", message_id: m.id, body, sent_at: now }).eq("id", card.id);
      return ok({ ok: true, queued: true });
    }
    case "unsent":
      if (card.status === "queued" && card.message_id) await unapproveSend(card.contact_id, card.message_id);
      await db.from("loom_followups").update({ status: "todo", sent_on: [], sent_at: null }).eq("id", card.id);
      return ok({ ok: true });
    case "skip":
      await db.from("loom_followups").update({ status: "skipped", sent_at: now }).eq("id", card.id);
      return ok({ ok: true });
    case "edit":
      if (!b.body?.trim()) return fail("The message is empty.", 400);
      await db.from("loom_followups").update({ body: b.body.trim() }).eq("id", card.id);
      return ok({ ok: true });
    default:
      return fail("unknown action", 400);
  }
});
