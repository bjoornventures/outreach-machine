// Conversations (6 Nov 2026). Adam: "most people just respond in the DMs or on email … So I'm gonna have to have conversations … easy for me to
// search up people, get to the right cards, open up their thing and basically get my next step. And then we also have a record of everything."
//
// The hub's half, so it works on the hosted hub: what they wrote goes on their record at once (an inbound message), a work order asks the Mac
// what to answer (lib/worker/talk-jobs.ts, a fast lane of its own), and the answer comes back as what's going on, what to do and the exact words
// (drafts on their card). "I sent it" turns a draft into the message he sent, so the record holds both sides.

import { db } from "@/lib/db";
import { fetchAllPages } from "@/lib/supabase";
import { isHosted } from "@/lib/runtime";
import { addNote, addReminder, createPerson, getPerson, updatePerson, updateValuePlan } from "@/lib/people";
import { markAnswered, markReplied } from "@/lib/value-actions";
import { asksWhatHeSells, loomAnswers } from "@/lib/email-reply";
import { laterOffPatch } from "@/lib/value-plan";
import { isCloseLine } from "@/lib/answer-templates";
import { ensureAccountForContact } from "@/lib/contact-accounts";

export { TALK_ORDER, TALK_CHANNELS, isTalkChannel, talkLabel, talkChannelOf } from "@/lib/talk-shared";
export type { TalkChannel, TalkReply, TalkAnswer, TalkState } from "@/lib/talk-shared";
import { TALK_ORDER, TALK_CHANNELS, talkChannelOf, talkLabel, type TalkAnswer, type TalkChannel, type TalkState } from "@/lib/talk-shared";

type OrderRow = { id: string; status: string; blocked_reason: string | null; steps: { label: string; done?: boolean; answer?: TalkAnswer; error?: string }[] | null; created_at: string; contact_id: string };

/** "talk <message id>" and, on a second try, Adam's note after a line break. */
export const talkRef = (reason: string | null | undefined) => ({
  messageId: reason?.match(/^talk ([0-9a-f-]{36})/)?.[1] ?? null,
  hint: reason?.split("\n").slice(1).join("\n").trim() || null,
});

/** The drafts the last answer left on their card that he never sent: a new answer replaces them. */
async function dropOldDrafts(personId: string): Promise<void> {
  const last = await latestOrder(personId);
  const old = (last?.steps?.[1]?.answer?.replies ?? []).map((r) => r.id).filter((x): x is string => !!x);
  if (old.length) await db.from("messages").delete().in("id", old).eq("contact_id", personId).eq("status", "draft");
}

/** Who a drafted answer was written to, in the drafter's words ("Sam Moss, helene@…"): the sender needs it when that is not the person on the card. */
export async function draftedTo(personId: string, messageId: string): Promise<string | null> {
  const last = await latestOrder(personId);
  return last?.steps?.[1]?.answer?.replies?.find((r) => r.id === messageId)?.to ?? null;
}

/**
 * The last thing that went to them on a platform before a moment (now when none is given): what a bare "yes" of theirs answers. `channel`
 * is the record's ("instagram_dm", "email") or the machine's ("instagram").
 */
export async function lastSentOn(personId: string, channel: string, before?: string | null): Promise<string | null> {
  const ch = channel === "email" || /_dm$/.test(channel) || channel === "whatsapp" ? channel : `${channel}_dm`;
  let q = db.from("messages").select("body").eq("contact_id", personId).eq("direction", "outbound").eq("status", "sent").eq("channel", ch);
  if (before) q = q.lt("created_at", before);
  const { data } = await q.order("created_at", { ascending: false }).limit(1);
  return ((data ?? []) as { body: string | null }[])[0]?.body ?? null;
}

/** messageId null: nothing new from them, the question is what to send now ("talk -"). */
async function queue(personId: string, name: string, messageId: string | null, hint?: string | null): Promise<string> {
  await dropOldDrafts(personId);
  const { data, error } = await db.from("work_orders").insert({
    contact_id: personId, title: `${TALK_ORDER}${name}`, status: "running", needs: "worker", step_done: 0,
    steps: [{ label: "Read the record and what they wrote", done: false }, { label: "Write the answer", done: false }],
    blocked_reason: `talk ${messageId ?? "-"}${hint?.trim() ? `\n${hint.trim().slice(0, 1500)}` : ""}`,
  }).select("id").single();
  if (error) throw new Error(error.message);
  if (!isHosted()) {
    const { drainTalkOrders } = await import("@/lib/worker/talk-jobs");
    void drainTalkOrders().catch((e) => console.error("talk drain:", e));
  }
  return data.id as string;
}

/** They wrote: on the record now, and the Mac is asked what to answer. */
export async function startTalk(personId: string, input: { text: string; channel: TalkChannel; at?: string; from?: string | null }): Promise<{ order_id: string | null; loom?: true }> {
  const { id, name } = await saveTheirs(personId, input);
  // "What do you sell?" before the Loom has gone out is answered IN the Loom, never typed, whichever reader brought it here (Adam, 24 Nov 2026:
  // "only if it's before I have sent the loom, then I explain it in the loom, otherwise I have to answer the reply"). A cold person goes on
  // Record a Loom; someone already owed one keeps the question on that card. After the Loom it is a reply he answers, as below.
  if (asksWhatHeSells(input.text)) {
    const person = await getPerson(personId);
    const v = person?.value_plan;
    if (person?.dream100 && v && loomAnswers(v.status, v.page_sent_at)) {
      const ch = TALK_CHANNELS.find((c) => c.key === input.channel)?.ch ?? "dm";
      await markReplied(personId, { channel: ch, at: v.reply?.at ?? new Date().toISOString(), snippet: input.text.trim().slice(0, 600), ...(input.from ? { from: input.from } : {}) });
      return { order_id: null, loom: true };
    }
  }
  return { order_id: await queue(personId, name, id) };
}

/** Nothing new from them: what should he send now, if anything (the old Next move, in the same box). */
export async function askNow(personId: string, hint?: string | null): Promise<{ order_id: string }> {
  const person = await getPerson(personId);
  if (!person) throw new Error("That person is gone.");
  // a hint that starts "[machine]" is the machine asking for itself (a held follow-up, a Later day that has come): that answer goes out by itself
  return { order_id: await queue(personId, person.full_name ?? "this person", null, hint ?? null) };
}

/** What he sent them, on any platform: on the record as sent. An answer to what they wrote, in any status: the follow-ups carry on (markAnswered). */
export async function saveMine(personId: string, input: { text: string; channel: TalkChannel; at?: string }): Promise<void> {
  const text = input.text.trim();
  if (!text) throw new Error("Paste what you sent first.");
  const person = await getPerson(personId);
  if (!person) throw new Error("That person is gone.");
  // the time he wrote it, when the machine read it off the chat afterwards (24 Nov 2026: he answers by hand on his phone and the card must follow)
  const at = input.at && !Number.isNaN(Date.parse(input.at)) && Date.parse(input.at) <= Date.now() + 60_000 ? new Date(input.at).toISOString() : new Date().toISOString();
  const { error } = await db.from("messages").insert({ contact_id: personId, channel: input.channel, direction: "outbound", body: text.slice(0, 20_000), status: "sent", source: "manual", occurred_at: at });
  if (error) throw new Error(error.message);
  await db.from("contacts").update({ last_outbound_at: at, updated_at: at }).eq("id", personId);
  // before the Loom too (12 Nov 2026: Reid Pike was answered on LinkedIn on 10 Nov and his rounds never came back)
  if (person.dream100 && (person.value_plan?.reply || person.value_plan?.status === "page_live")) await markAnswered(personId, at);
}

/**
 * A message of the sequence went out (a first message on one platform, a follow-up, the breakdown, a follow-up after the Loom), sent by the machine or by his
 * press on Send today: the words on the record, so the card shows the whole conversation (14 Nov 2026, Adam: "everything that happens should be stored in
 * the dashboard … not having to go to the platform and scroll"). Source "sequence": never an answer to what they wrote (isTalkAnswer). `at` is the time on
 * cadence.done, which is how Not sent finds the row again (dropSequence). Never throws: a send that went must still be ticked.
 */
export async function saveSequence(personId: string, input: { ch: string; text: string; at: string; subject?: string | null }): Promise<void> {
  const text = input.text.trim();
  if (!text) return;
  const { error } = await db.from("messages").insert({ contact_id: personId, channel: talkChannelOf(input.ch), direction: "outbound", body: text.slice(0, 20_000), subject: input.subject?.trim() || null, status: "sent", source: "sequence", occurred_at: input.at });
  if (error) console.error(`[sequence] ${personId} ${input.ch}: ${error.message}`);
}
/** Not sent after all: the row saveSequence wrote at that moment goes. */
export async function dropSequence(personId: string, ch: string, at: string | null | undefined): Promise<void> {
  if (!at) return;
  const { error } = await db.from("messages").delete().eq("contact_id", personId).eq("source", "sequence").eq("channel", talkChannelOf(ch)).eq("occurred_at", at);
  if (error) console.error(`[sequence] undo ${personId} ${ch}: ${error.message}`);
}

/** What they wrote, on the record (no answer asked for). */
/** from: who wrote it, when it is not the person on the card (lib/value-mail writtenBy): the card then names them. */
export async function saveTheirs(personId: string, input: { text: string; channel: TalkChannel; at?: string; from?: string | null }): Promise<{ id: string; name: string }> {
  const text = input.text.trim();
  if (!text) throw new Error("Paste what they wrote first.");
  const person = await getPerson(personId);
  if (!person) throw new Error("That person is gone.");
  // the reply the Mac caught, saved as it came in: it keeps the time they wrote it, not the time he pressed the button
  const caught = person.value_plan?.reply;
  // the time they wrote, read off the chat by the machine (11 Nov 2026: Robin Pryce's Monday question showed as "20 minutes ago" on Wednesday)
  const given = input.at && !Number.isNaN(Date.parse(input.at)) && Date.parse(input.at) <= Date.now() + 60_000 ? new Date(input.at).toISOString() : null;
  const at = given ?? (caught?.at && caught.snippet?.trim() && caught.snippet.trim() === text ? caught.at : new Date().toISOString());
  const { data: msg, error } = await db.from("messages").insert({
    contact_id: personId, channel: input.channel, direction: "inbound", body: text.slice(0, 20_000), status: "received", source: "manual", occurred_at: at,
  }).select("id").single();
  if (error) throw new Error(error.message);
  const lastIn = person.last_inbound_at && person.last_inbound_at > at ? person.last_inbound_at : at;
  await db.from("contacts").update({ last_inbound_at: lastIn, updated_at: new Date().toISOString() }).eq("id", personId);
  // the outreach machine hears it too: a reply stops the rounds, and after the Loom the card says they wrote back until he answers. Something they wrote
  // before his last answer is not a new reply: it would stop the follow-ups again with nothing asking him to answer (12 Nov 2026)
  const ch = TALK_CHANNELS.find((c) => c.key === input.channel)?.ch ?? null;
  const answered = person.value_plan?.answered_at ? Date.parse(person.value_plan.answered_at) : NaN;
  if (person.dream100 && person.value_plan?.status && ch && !(Date.parse(at) <= answered)) await updateValuePlan(personId, { reply: { channel: ch, at, snippet: text.slice(0, 2000), ...(input.from ? { from: input.from } : {}) } });
  return { id: msg.id as string, name: person.full_name ?? "this person" };
}

/** The same message again, with what he wants changed ("shorter", "in English", "don't mention the call"). The old drafts go. */
export async function askAgain(personId: string, hint: string): Promise<{ order_id: string }> {
  const last = await latestOrder(personId);
  const ref = talkRef(last?.blocked_reason);
  if (!last) throw new Error("Paste what they wrote first.");
  const person = await getPerson(personId);
  return { order_id: await queue(personId, person?.full_name ?? "this person", ref.messageId, hint) };
}

async function latestOrder(personId: string): Promise<OrderRow | null> {
  const { data } = await db.from("work_orders").select("id,status,blocked_reason,steps,created_at,contact_id")
    .eq("contact_id", personId).like("title", `${TALK_ORDER}%`).order("created_at", { ascending: false }).limit(1);
  return ((data ?? [])[0] as OrderRow | undefined) ?? null;
}

async function stateOf(o: OrderRow): Promise<TalkState> {
  const ref = talkRef(o.blocked_reason);
  const { data: m } = ref.messageId ? await db.from("messages").select("channel,body,occurred_at,created_at").eq("id", ref.messageId).maybeSingle() : { data: null };
  const answer = o.steps?.[1]?.answer ?? null;
  if (answer) {
    const ids = answer.replies.map((r) => r.id).filter((x): x is string => !!x);
    const { data: rows } = ids.length ? await db.from("messages").select("id,status,body,subject").in("id", ids) : { data: [] };
    const byId = new Map(((rows ?? []) as { id: string; status: string; body: string; subject: string | null }[]).map((r) => [r.id, r]));
    // a draft he deleted from the timeline is gone from here too; one he sent shows what he sent
    answer.replies = answer.replies.filter((r) => !r.id || byId.has(r.id)).map((r) => {
      const row = r.id ? byId.get(r.id) : null;
      return row ? { ...r, body: row.body, subject: row.subject ?? r.subject, sent: row.status === "sent" } : r;
    });
  }
  const failed = o.status === "failed";
  return {
    order_id: o.id, status: failed ? "failed" : o.status === "done" ? "done" : "running", at: o.created_at,
    error: failed ? (o.steps?.[1]?.error ?? o.blocked_reason ?? "unknown error") : null,
    they: m ? { channel: (m as { channel: string }).channel, body: (m as { body: string }).body, at: (m as { occurred_at: string | null; created_at: string }).occurred_at ?? (m as { created_at: string }).created_at } : null,
    answer,
  };
}

export async function talkState(personId: string, orderId?: string | null): Promise<TalkState | null> {
  if (orderId) {
    const { data } = await db.from("work_orders").select("id,status,blocked_reason,steps,created_at,contact_id").eq("id", orderId).eq("contact_id", personId).maybeSingle();
    return data ? stateOf(data as OrderRow) : null;
  }
  const o = await latestOrder(personId);
  return o ? stateOf(o) : null;
}

/**
 * A reply the Mac already caught (an email answer read from Gmail, or "They wrote back" on Send today) that isn't on the record yet:
 * the box opens with it filled in, so he only presses the button.
 */
export async function pendingReply(personId: string): Promise<{ channel: TalkChannel; body: string; at: string } | null> {
  const person = await getPerson(personId);
  const v = person?.value_plan;
  const r = v?.reply;
  if (!r?.snippet?.trim()) return null;
  // after the page, a reply from before it was their yes, not a new message
  if (v?.status === "page_live" && v.page_sent_at && r.at <= v.page_sent_at) return null;
  // he already answered it
  if (v?.answered_at && v.answered_at >= r.at) return null;
  // anything on the record since (theirs pasted in, or what he sent), or these very words already saved: it isn't waiting any more
  // a follow-up of the sequence is never "something on the record since": it does not answer them (source "sequence", saveSequence)
  const { data } = await db.from("messages").select("direction,body,occurred_at,created_at").eq("contact_id", personId).in("direction", ["inbound", "outbound"]).neq("status", "draft")
    .or("source.is.null,source.neq.sequence").order("created_at", { ascending: false }).limit(20);
  const snip = r.snippet.trim();
  if (((data ?? []) as { direction: string; body: string | null; occurred_at: string | null; created_at: string }[])
    // the same words saved around then (pasted in, then marked as their yes a moment later on the card), not an old message that happens to start alike
    .some((m) => (m.occurred_at ?? m.created_at) >= r.at || (m.direction === "inbound" && Date.parse(m.created_at) >= Date.parse(r.at) - 86_400_000 && (m.body ?? "").trim().startsWith(snip)))) return null;
  return { channel: talkChannelOf(r.channel), body: r.snippet, at: r.at };
}

/** The platforms the machine can send on through his browser. WhatsApp is never automated: those words stay copy-and-open. */
export const MACHINE_SENDS: TalkChannel[] = ["email", "instagram_dm", "facebook_dm", "linkedin_dm"];

/**
 * "Send it" (14 Nov 2026, Adam: "it needs to be super easy in the dashboard to actually do it … I only record Looms and show up to sales calls"). He has
 * read the words (and maybe changed them); the machine sends them through his browser, in their daytime (scripts/sender/operator.mts answers lane picks up
 * drafts with source "approved": no second look, his press is the look). `message_id`: the draft the Mac wrote, kept as the same row; without one a new
 * draft is made. When it goes out the sender reports back through answerSent, which marks them answered, so the follow-ups carry on two days later.
 */
export async function approveSend(personId: string, input: { message_id?: string | null; body: string; channel: string; subject?: string | null }): Promise<{ id: string }> {
  const body = input.body.trim();
  if (!body) throw new Error("The message is empty.");
  if (/\{[a-z_]+\}/i.test(body)) throw new Error("There is an unfilled {field} in the words.");
  const channel = talkChannelOf(input.channel);
  if (!MACHINE_SENDS.includes(channel)) throw new Error(`The machine can't send on ${talkLabel(channel)}. Copy the words and send them there yourself.`);
  const at = new Date().toISOString();
  if (input.message_id) {
    const { data, error } = await db.from("messages").update({ body: body.slice(0, 20_000), channel, source: "approved", occurred_at: at, ...(input.subject !== undefined ? { subject: input.subject?.trim() || null } : {}) })
      .eq("id", input.message_id).eq("contact_id", personId).eq("status", "draft").select("id");
    if (error) throw new Error(error.message);
    if (data?.length) return { id: input.message_id };
  }
  const { data: row, error } = await db.from("messages").insert({ contact_id: personId, channel, direction: "outbound", status: "draft", source: "approved", subject: input.subject?.trim() || null, body: body.slice(0, 20_000), occurred_at: at }).select("id").single();
  if (error) throw new Error(error.message);
  return { id: row.id as string };
}
/** Not after all: an approved message that has not gone yet is his draft again. */
export async function unapproveSend(personId: string, messageId: string): Promise<boolean> {
  const { data, error } = await db.from("messages").update({ source: "worker" }).eq("id", messageId).eq("contact_id", personId).eq("status", "draft").eq("source", "approved").select("id");
  if (error) throw new Error(error.message);
  return !!data?.length;
}

/** outreach_events.event for an answer the machine sent without his press. */
export const MACHINE_ANSWER_EVENT = "machine_answer";

/** He sent it (maybe after changing the words): the draft becomes the message he sent, and they are answered (markAnswered). */
export async function answerSent(personId: string, input: { message_id: string; body?: string; subject?: string | null }): Promise<void> {
  const at = new Date().toISOString();
  // who sent it: a draft the machine sent by itself (source auto, auto-file, auto-warm) is kept as an event, so the 20:00 report can show him
  // the words that went out in his name without a press (24 Nov 2026)
  const { data: before } = await db.from("messages").select("source,channel,body").eq("id", input.message_id).eq("contact_id", personId).maybeSingle();
  const was = before as { source?: string | null; channel?: string | null; body?: string | null } | null;
  if (was && ["auto", "auto-file", "auto-warm"].includes(String(was.source ?? ""))) {
    const { data: who } = await db.from("contacts").select("full_name").eq("id", personId).maybeSingle();
    await db.from("outreach_events").insert({ event: MACHINE_ANSWER_EVENT, at, meta: { contact_id: personId, name: (who as { full_name?: string | null } | null)?.full_name ?? null, channel: was.channel ?? null, message_id: input.message_id, kind: was.source, body: (input.body?.trim() || was.body || "").slice(0, 1500) } }).then(() => null, () => null);
  }
  const patch: Record<string, unknown> = { status: "sent", source: "manual", occurred_at: at };
  if (typeof input.body === "string" && input.body.trim()) patch.body = input.body.trim();
  if (input.subject !== undefined) patch.subject = input.subject?.trim() || null;
  const { error } = await db.from("messages").update(patch).eq("id", input.message_id).eq("contact_id", personId);
  if (error) throw new Error(error.message);
  await db.from("contacts").update({ last_outbound_at: at, updated_at: at }).eq("id", personId);
  // a follow-up card he pressed Send it on (loom_followups.message_id): it went, the card is done
  const { data: sentRow } = await db.from("messages").select("channel").eq("id", input.message_id).maybeSingle();
  const sentCh = (sentRow as { channel?: string | null } | null)?.channel ?? null;
  await db.from("loom_followups").update({ status: "sent", sent_at: at, ...(sentCh ? { sent_on: [TALK_CHANNELS.find((c) => c.key === sentCh)?.ch ?? sentCh] } : {}) }).eq("message_id", input.message_id).eq("status", "queued");
  const person = await getPerson(personId);
  // 24 Nov 2026: the machine sends "not now is fine, I'll be in touch" itself now, so what used to be his press on the card happens here: the
  // card moves to Later on the day the writer read from their words. And a check-in that went out closes the "Get back in touch" reminder.
  try {
    const { data: os } = await db.from("work_orders").select("steps").eq("contact_id", personId).like("title", `${TALK_ORDER}%`).eq("status", "done").order("created_at", { ascending: false }).limit(5);
    const hit = ((os ?? []) as { steps: { answer?: TalkAnswer | null }[] | null }[]).map((o) => o.steps?.[1]?.answer).find((a) => a?.replies?.some((r) => r.id === input.message_id));
    if (hit?.status === "later" && hit.later_until && !(person?.value_plan?.later?.until && person.value_plan.later.until >= hit.later_until)) await setLater(personId, { until: hit.later_until, said: person?.value_plan?.reply?.snippet ?? null, channel: sentCh });
    else await db.from("touches").update({ status: "done", outcome: "Check-in sent", completed_at: at }).eq("contact_id", personId).eq("sequence_key", "manual").ilike("label", "Get back in touch%").in("status", ["pending", "claimed"]).lte("due_at", at);
  } catch { /* the card still shows it, nothing is lost */ }
  // after the Loom every answer counts as answered, reply on the card or not, so the next follow-up waits two days from here (not only when value_plan.reply is set)
  if (person?.dream100 && (person.value_plan?.reply || person.value_plan?.status === "page_live")) await markAnswered(personId, at);
  // his close ("Okej, fattar! Lycka till med allt!") ends it: off the board, nothing after it (13 Nov 2026: the machine's close to
  // Hugh Marsh's "Detta är helt ointressant för mig" left him on the board, and the follow-ups would have started again)
  const { data: m } = await db.from("messages").select("body,channel").eq("id", input.message_id).single();
  const row = m as { body?: string | null; channel?: string | null } | null;
  if (person?.dream100 && isCloseLine(row?.body ?? "")) await talkOutcome(personId, { kind: "no", channel: row?.channel ?? null, said: person.value_plan?.reply?.snippet ?? null });
}

/** Someone they sent him to (Mattias → Folke): their own card, a CRM prospect, with where they came from on both records. */
export async function addPersonFrom(personId: string, np: { name: string; email?: string | null; role?: string | null }): Promise<{ id: string }> {
  const name = np.name?.trim();
  if (!name) throw new Error("No name to add.");
  const from = await getPerson(personId);
  const email = np.email?.trim() && /@/.test(np.email) ? np.email.trim().toLowerCase() : null;
  if (email) {
    const { data } = await db.from("contacts").select("id").ilike("email", email).limit(1);
    if (data?.[0]) return { id: (data[0] as { id: string }).id };
  }
  const p = await createPerson({ full_name: name, ...(email ? { email } : {}), relationship: "prospect", dream100: false, company: from?.company ?? null });
  await addNote(p.id, `Came through ${from?.full_name ?? "someone"}${np.role?.trim() ? ` (${np.role.trim()})` : ""}.`);
  if (from) await addNote(from.id, `Sent Adam on to ${name}${email ? ` (${email})` : ""}.`);
  return { id: p.id };
}

/** A new person typed into Conversations: a CRM prospect, never the Dream 100. Someone already here by that exact name is that person, not a second card. */
export async function newTalkPerson(name: string): Promise<{ id: string }> {
  const n = name.trim().replace(/\s+/g, " ");
  if (!n) throw new Error("Type a name.");
  // ilike with no wildcards is a case-blind equals; a % or _ in the name is taken as itself
  const { data: same, error } = await db.from("contacts").select("id").ilike("full_name", n.replace(/[\\%_]/g, (c) => `\\${c}`)).order("updated_at", { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  if (same?.[0]) return { id: (same[0] as { id: string }).id };
  const p = await createPerson({ full_name: n, relationship: "prospect", dream100: false });
  return { id: p.id };
}

/** "Stop waiting": the answer that is running is given up on, so the box is free again. If the Mac was already writing it, its answer still shows the next time the card opens. */
export async function stopTalk(personId: string): Promise<void> {
  const o = await latestOrder(personId);
  if (!o || o.status !== "running") return;
  const steps = o.steps?.length ? o.steps : [{ label: "Read the record and what they wrote" }, { label: "Write the answer" }];
  const { error } = await db.from("work_orders").update({ status: "failed", steps: [steps[0], { ...steps[1], error: "Stopped" }], updated_at: new Date().toISOString() })
    .eq("id", o.id).eq("status", "running");
  if (error) throw new Error(error.message);
}

/**
 * The outcome of a conversation, for anyone (Dream 100 people have their own said no on /api/send and booked on the value plan; booked also lands here
 * for them so the deal exists).
 *   no      off the list: tagged rejected, relationship Past, an open deal goes to Lost, his pending follow-ups are skipped, a note says where they said it
 *   booked  the deal: their account is made (or moved to Call booked) the same way "Make prospect" does it, and a note
 */
export async function talkOutcome(personId: string, input: { kind: "no" | "booked"; channel?: string | null; said?: string | null }): Promise<{ account_id?: string | null }> {
  const person = await getPerson(personId);
  if (!person) throw new Error("That person is gone.");
  const where = input.channel ? ` on ${talkLabel(input.channel)}` : "";
  const said = (input.said ?? "").trim().slice(0, 500);
  const now = new Date().toISOString();
  // a no or a booking ends Later: the section and its reminder go with it
  if (person.value_plan?.later) {
    await updateValuePlan(personId, { later: null });
    await db.from("touches").update({ status: "skipped", outcome: input.kind === "no" ? "They said no" : "Booked a call", completed_at: now }).eq("contact_id", personId).eq("sequence_key", "manual").ilike("label", "Get back in touch%").in("status", ["pending", "claimed"]);
  }
  if (input.kind === "no") {
    // a client saying no to one thing is still a client: only the note
    if (person.account?.kind === "client") { await addNote(personId, `Said no${where}${said ? `: ${said}` : ""}`); return {}; }
    await updatePerson(personId, { tags: [...person.tags.filter((t) => t !== "candidate"), "rejected"], relationship: "past" });
    if (person.account?.kind === "prospect") {
      const { error } = await db.from("accounts").update({ status: "lost" }).eq("id", person.account.id).eq("kind", "prospect");
      if (error) throw new Error(error.message);
    }
    await db.from("touches").update({ status: "skipped", outcome: "They said no", completed_at: now }).eq("contact_id", personId).in("status", ["pending", "claimed"]);
    // the Dream 100 board and its follow-ups read value_plan.status, not the tag (13 Nov 2026: a "no" from here left the status at "sent",
    // so the follow-ups would have kept going to someone who had said no)
    const st = person.value_plan?.status;
    if (st && st !== "no" && st !== "skipped") await updateValuePlan(personId, { status: "no", no_at: now, feedback: `Said no${where}${said ? `: ${said}` : ""}`.slice(0, 300) });
    await addNote(personId, `Said no${where}${said ? `: ${said}` : ""}`);
    return {};
  }
  // a booked call is a deal: they are a prospect now, whatever they were before
  const patch: Parameters<typeof updatePerson>[1] = {};
  if (person.tags.includes("rejected")) patch.tags = person.tags.filter((t) => t !== "rejected");
  if (person.relationship === "lead" || person.relationship === "past") patch.relationship = "prospect";
  if (Object.keys(patch).length) await updatePerson(personId, patch);
  const r = await ensureAccountForContact(person as unknown as Parameters<typeof ensureAccountForContact>[0], {});
  if (!r.accountId) throw new Error(r.reason ?? "Couldn't make their deal.");
  // a deal that was closed (lost, not a fit, on hold) opens again: they booked
  if (!r.created && person.account?.kind === "prospect" && ["lost", "not_a_fit", "on_hold"].includes(person.account.status)) {
    await db.from("accounts").update({ status: "call_booked" }).eq("id", r.accountId).eq("kind", "prospect");
  }
  await addNote(personId, `Booked a call${where}.${said ? ` ${said}` : ""}`);
  return { account_id: r.accountId };
}

/**
 * Interested, later (11 Nov 2026, Anders Sandberg: "intresserad av ett samarbete på Nyåret … håll bollen"). Adam: "When someone has said that they are interested,
 * but not right now, we have room to deliver even more value … I need him somewhere where I can see it." They go to the CRM's Later section with the date he gets back
 * in touch (a reminder on that day), the follow-ups stop until then, and the gifts he gives them meanwhile are listed on the card.
 */
export async function setLater(personId: string, input: { until: string; said?: string | null; channel?: string | null }): Promise<void> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.until) || Number.isNaN(Date.parse(input.until))) throw new Error("Pick the day to get back in touch.");
  const person = await getPerson(personId);
  if (!person) throw new Error("That person is gone.");
  const now = new Date().toISOString();
  const said = (input.said ?? "").trim().slice(0, 500) || null;
  const prev = person.value_plan?.later;
  const day = new Date(`${input.until}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  await updateValuePlan(personId, {
    later: { at: prev?.at ?? now, until: input.until, said: said ?? prev?.said ?? null, gifts: prev?.gifts ?? [] },
    followups_off: { at: now, why: `interested later, back in touch ${day}`, until: input.until },
  });
  // a moved date replaces the old reminder, so only one "get back in touch" waits
  await db.from("touches").update({ status: "skipped", outcome: "Date moved", completed_at: now }).eq("contact_id", personId).eq("sequence_key", "manual").ilike("label", "Get back in touch%").in("status", ["pending", "claimed"]);
  await addReminder(personId, { due_at: `${input.until}T01:00:00.000Z`, label: `Get back in touch${said ? `: they said "${said.slice(0, 80)}"` : ""}` });
  const where = input.channel ? ` on ${talkLabel(input.channel)}` : "";
  await addNote(personId, `${prev ? "Moved Later to" : "Interested, later"}${where}: back in touch ${day}.${said && !prev ? ` They said: ${said}` : ""}`);
}

/**
 * Back from Later (they want to talk now, or he picked them up): the follow-ups go on from where they were. Their reply goes aside too: before the Loom it
 * is what stops the rounds (12 Nov 2026). On the day itself the 5-minute tick does the same (lib/value-actions wakeLater).
 */
export async function laterOff(personId: string): Promise<void> {
  const person = await getPerson(personId);
  if (!person?.value_plan?.later) return;
  await updateValuePlan(personId, laterOffPatch(person.value_plan));
  await db.from("touches").update({ status: "skipped", outcome: "Back from Later", completed_at: new Date().toISOString() }).eq("contact_id", personId).eq("sequence_key", "manual").ilike("label", "Get back in touch%").in("status", ["pending", "claimed"]);
  await addNote(personId, "Back from Later.");
}

/** A gift for someone in Later (a story for their event, a clip): on the list until he marks it sent. */
export async function addGift(personId: string, what: string): Promise<void> {
  const w = what.trim().slice(0, 300);
  if (!w) throw new Error("Say what the gift is.");
  const person = await getPerson(personId);
  const l = person?.value_plan?.later;
  if (!l) throw new Error("Put them in Later first.");
  await updateValuePlan(personId, { later: { ...l, gifts: [...(l.gifts ?? []), { at: new Date().toISOString(), what: w, sent_at: null }] } });
}

/** The gift went out (or, sent false, it didn't after all). Sent is also a touch: their warmth counts from it. */
export async function giftSent(personId: string, index: number, sent = true): Promise<void> {
  const person = await getPerson(personId);
  const l = person?.value_plan?.later;
  const g = l?.gifts?.[index];
  if (!l || !g) throw new Error("That gift is gone.");
  const at = new Date().toISOString();
  await updateValuePlan(personId, { later: { ...l, gifts: l.gifts!.map((x, i) => (i === index ? { ...x, sent_at: sent ? at : null } : x)) } });
  if (sent) { await addNote(personId, `Gift sent: ${g.what}`); await db.from("contacts").update({ last_outbound_at: at, updated_at: at }).eq("id", personId); }
}

export interface TalkRow { id: string; name: string; company: string | null; channel: string; body: string; at: string; who: "them" | "you" }
/** A "Waiting for your answer" row, plus what Your moves (lib/moves.ts) needs: the message it is (null = only on the card, a reply the Mac caught) and when it reached the record. */
export interface WaitingRow extends TalkRow { msg_id: string | null; recorded_at: string }

/** One message of the record, as Conversations reads it. */
export interface TalkMsg { id: string; contact_id: string; channel: string; direction: string; body: string | null; status: string | null; source: string | null; mailbox_id: string | null; occurred_at: string | null; created_at: string }
/** One card: the name, and the few value-plan fields that say whether what they wrote has had an answer. */
export interface TalkCard {
  id: string; full_name: string | null; company: string | null; tags: string[] | null;
  vp_status?: string | null;
  reply?: { channel?: string | null; at?: string | null; snippet?: string | null } | null;
  answered_at?: string | null; page_sent_at?: string | null; booked_at?: string | null;
}

const talkMs = (s: string | null | undefined) => (s ? Date.parse(s) : NaN);
const msgAt = (m: { occurred_at: string | null; created_at: string }) => m.occurred_at ?? m.created_at;

/**
 * An answer to what they wrote. The outreach machine's first messages and follow-ups never are one (12 Nov 2026: Patrik Pike Lundgren wrote at 13:14 and
 * got two follow-ups after it; a follow-up must never make a reply look answered). What counts: anything he sent or pasted, his own Gmail answer the Mac found
 * (no mailbox on it: the machine's emails go out from the warm-up mailboxes), and what the machine sent once their words were on the record.
 */
export function isTalkAnswer(m: TalkMsg, theirsKnownAt: string | null): boolean {
  if (m.direction !== "outbound" || (m.status ?? "sent") !== "sent") return false;
  const src = m.source ?? "system";
  if (src === "manual" || src === "paste" || src === "talk") return true;
  if (src === "system") return !m.mailbox_id;
  return src === "worker" && !!theirsKnownAt && talkMs(m.created_at) > talkMs(theirsKnownAt);
}

/**
 * Who is waiting for an answer, on any channel and in any status but a no (12 Nov 2026: Tage Ekström's email reply never showed, and a yes or a question
 * before the Loom only lived on the card): their newest words, from the record or the reply the Mac caught on the card, newer than his last answer. His answer
 * is the newest of: a message that answers (isTalkAnswer), the Answered mark (answered_at), the page (it answers their yes) and a booking. Pure, so
 * tests/moves.test.ts can replay it. `recent`: everyone else who wrote in the last 30 days, with the last message either way.
 */
export function splitTalk(msgs: TalkMsg[], cards: TalkCard[]): { waiting: WaitingRow[]; recent: TalkRow[] } {
  const byPerson = new Map<string, TalkMsg[]>();
  for (const m of msgs) {
    if (m.status === "draft" || m.status === "failed") continue;
    const list = byPerson.get(m.contact_id) ?? [];
    list.push(m);
    byPerson.set(m.contact_id, list);
  }
  const waiting: WaitingRow[] = [], recent: TalkRow[] = [];
  for (const c of cards) {
    // a no is done talking, and test cards never count
    if (c.vp_status === "no" || (c.tags ?? []).some((t) => t === "test" || t === "rejected")) continue;
    const mine = [...(byPerson.get(c.id) ?? [])].sort((a, b) => talkMs(msgAt(b)) - talkMs(msgAt(a)));
    const lastIn = mine.find((m) => m.direction === "inbound") ?? null;
    const base = { id: c.id, name: c.full_name ?? "Someone", company: c.company };
    let theirs: Omit<WaitingRow, "id" | "name" | "company" | "who"> | null = lastIn
      ? { msg_id: lastIn.id, channel: lastIn.channel, body: lastIn.body ?? "", at: msgAt(lastIn), recorded_at: lastIn.created_at }
      : null;
    // the reply the Mac caught is on the card only (a yes by DM, a reply from before the email register): it counts when it is newer than the record
    const r = c.reply;
    if (r?.at && Number.isFinite(talkMs(r.at)) && (!theirs || talkMs(r.at) > talkMs(theirs.at) + 60_000)) {
      theirs = { msg_id: null, channel: talkChannelOf(r.channel), body: r.snippet ?? "", at: r.at, recorded_at: r.at };
    }
    if (theirs) {
      const known = theirs.recorded_at;
      const answeredAt = [c.answered_at, c.page_sent_at, c.booked_at, ...mine.filter((m) => isTalkAnswer(m, known)).map(msgAt)]
        .filter((x): x is string => !!x && Number.isFinite(talkMs(x))).sort((a, b) => talkMs(a) - talkMs(b)).pop() ?? null;
      if (!answeredAt || talkMs(theirs.at) > talkMs(answeredAt)) { waiting.push({ ...base, ...theirs, who: "them" }); continue; }
    }
    // only real conversations: people who wrote. An outbound-only thread is the outreach machine's sends, never a conversation
    if (!lastIn) continue;
    const last = mine[0];
    recent.push({ ...base, channel: last.channel, body: last.body ?? "", at: msgAt(last), who: last.direction === "inbound" ? "them" : "you" });
  }
  waiting.sort((a, b) => talkMs(b.at) - talkMs(a.at));
  recent.sort((a, b) => talkMs(b.at) - talkMs(a.at));
  return { waiting, recent: recent.slice(0, 30) };
}

const TALK_CARD_COLS = "id,full_name,company,tags,vp_status:value_plan->>status,reply:value_plan->reply,answered_at:value_plan->>answered_at,page_sent_at:value_plan->>page_sent_at,booked_at:value_plan->>booked_at";

/**
 * The Conversations page: who wrote and hasn't had an answer (splitTalk), and everyone he has talked to lately. Their messages of the last 30 days, every
 * Dream 100 card with a reply on it (any status, any age), and his messages to the people who wrote since the oldest of those.
 */
export async function talkLists(): Promise<{ waiting: WaitingRow[]; recent: TalkRow[] }> {
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const MSG_COLS = "id,contact_id,channel,direction,body,status,source,mailbox_id,occurred_at,created_at";
  const [inb, rep] = await Promise.all([
    fetchAllPages<TalkMsg>((from, to) => db.from("messages").select(MSG_COLS).eq("direction", "inbound").neq("status", "draft").neq("status", "failed")
      .gte("created_at", since).order("created_at", { ascending: false }).range(from, to), { max: 5000 }),
    db.from("contacts").select(TALK_CARD_COLS).eq("dream100", true).not("value_plan->reply->>at", "is", null).limit(1000),
  ]);
  if (rep.error) throw new Error(rep.error.message);
  const cards = new Map(((rep.data ?? []) as unknown as TalkCard[]).map((c) => [c.id, c]));
  const ids = [...new Set([...inb.map((m) => m.contact_id), ...cards.keys()])];
  if (!ids.length) return { waiting: [], recent: [] };
  // his side, from the oldest thing of theirs on (an answer always comes after what it answers)
  const oldest = [since, ...[...cards.values()].map((c) => c.reply?.at).filter((x): x is string => !!x && Number.isFinite(Date.parse(x)))].sort()[0];
  const out: TalkMsg[] = [];
  const rest = ids.filter((id) => !cards.has(id));
  for (let i = 0; i < ids.length; i += 150) {
    const chunk = ids.slice(i, i + 150);
    out.push(...await fetchAllPages<TalkMsg>((from, to) => db.from("messages").select(MSG_COLS).in("contact_id", chunk).eq("direction", "outbound")
      .neq("status", "draft").neq("status", "failed").gte("created_at", oldest).order("created_at", { ascending: false }).range(from, to), { max: 5000 }));
  }
  for (let i = 0; i < rest.length; i += 150) {
    const { data, error } = await db.from("contacts").select(TALK_CARD_COLS).in("id", rest.slice(i, i + 150));
    if (error) throw new Error(error.message);
    for (const c of (data ?? []) as unknown as TalkCard[]) cards.set(c.id, c);
  }
  return splitTalk([...inb, ...out], [...cards.values()]);
}

/**
 * One person: what they wrote that has had no answer yet, or null. The same rule as the Conversations list and Your moves (splitTalk), asked by the sender
 * right before a follow-up goes (14 Nov 2026: its own check read every yes as "they wrote, waiting for an answer", because sending the page never set
 * answered_at; Grant Yates's and Cole Lowe's follow-ups after the Loom were skipped on every run and nobody was told). A button press is not words.
 */
export async function waitingOn(personId: string): Promise<WaitingRow | null> {
  const [card, msgs] = await Promise.all([
    db.from("contacts").select(TALK_CARD_COLS).eq("id", personId).maybeSingle(),
    db.from("messages").select("id,contact_id,channel,direction,body,status,source,mailbox_id,occurred_at,created_at").eq("contact_id", personId)
      .in("direction", ["inbound", "outbound"]).neq("status", "draft").neq("status", "failed").order("created_at", { ascending: false }).limit(300),
  ]);
  if (card.error) throw new Error(card.error.message);
  if (msgs.error) throw new Error(msgs.error.message);
  if (!card.data) return null;
  return splitTalk((msgs.data ?? []) as TalkMsg[], [card.data as unknown as TalkCard]).waiting[0] ?? null;
}
