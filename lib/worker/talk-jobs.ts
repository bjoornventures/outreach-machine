// What to answer (6 Nov 2026): the Mac's half of Conversations (lib/talk.ts). Claude reads the whole record (what the outreach machine sent, the Loom,
// the page, every message both ways), what they just wrote and Adam's own rules, and says what's going on, what to do and the exact words. Each
// message to send lands on the card as a draft; the answer itself sits on the work order for the box to show.
//
// Its own lane, lock and claim: the person drain can sit behind a 20-minute clip render, and Adam is waiting with the chat open. The hosted hub can't
// reach the Mac, so the worker looks every few seconds (startTalkPoller, started by the 5-minute tick; on the Mac a new order starts at once).

import { supabaseAdmin as db } from "@/lib/supabase";
import { runClaude, extractJson, JSON_CONTRACT } from "@/lib/claude";
import { requireWorker } from "@/lib/runtime";
import { addNote, getPerson, updateValuePlan, type PersonDetail } from "@/lib/people";
import { markAnswered } from "@/lib/value-actions";
import { getPersonTimeline } from "@/lib/person-timeline";
import { describePerson, describeTimeline, readVaultDoc } from "@/lib/worker/person-jobs";
import { TALK_ORDER, TALK_CHANNELS, lastSentOn, talkLabel, talkRef, type TalkAnswer, type TalkReply } from "@/lib/talk";
import { askedIn, askedLine, bareYes, watchedOnly } from "@/lib/email-reply";
import { PRICE, PARTNER, UPSET } from "@/lib/moves";
import { afterLoomPlan } from "@/lib/outreach-templates";
import { ANSWERS, fill, type Situation } from "@/lib/answer-templates";
import { BOOKING_URL } from "@/lib/booking";
import { twoFreeTimes, zoneOf } from "@/lib/cal-times";
import { getStep } from "@/lib/playbook";

const SITE = (process.env.NEXT_PUBLIC_SITE_URL || "https://hub.yourbrand.example").replace(/\/+$/, "");
type Order = { id: string; title: string; contact_id: string; steps: { label: string; done?: boolean }[]; blocked_reason: string | null; step_done: number | null; updated_at: string };

// one per process, however many route bundles load this module
const g = globalThis as unknown as { __talkDraining?: boolean; __talkPoller?: ReturnType<typeof setInterval> };

/** The worker looks for new questions every few seconds. Idempotent. */
export function startTalkPoller(ms = 6000): void {
  if (g.__talkPoller) return;
  g.__talkPoller = setInterval(() => { void drainTalkOrders().catch(() => {}); }, ms);
  g.__talkPoller.unref?.();
}

export async function drainTalkOrders(limit = 3): Promise<{ done: number; failed: number }> {
  requireWorker("answering conversations");
  if (g.__talkDraining) return { done: 0, failed: 0 };
  g.__talkDraining = true;
  let done = 0, failed = 0;
  try {
    const { data } = await db.from("work_orders").select("id,title,contact_id,steps,blocked_reason,step_done,updated_at")
      .eq("needs", "worker").eq("status", "running").like("title", `${TALK_ORDER}%`).not("contact_id", "is", null)
      .order("created_at", { ascending: true }).limit(limit);
    for (const o of (data ?? []) as Order[]) {
      // claimed by another run and not stuck: leave it
      const stale = Date.now() - Date.parse(o.updated_at) > 6 * 60_000;
      if ((o.step_done ?? 0) > 0 && !stale) continue;
      const { data: claimed } = await db.from("work_orders").update({ step_done: 1, updated_at: new Date().toISOString() })
        .eq("id", o.id).eq("status", "running").eq("step_done", o.step_done ?? 0).select("id");
      if (!claimed?.length) continue;
      try {
        const answer = await answerFor(o);
        await db.from("work_orders").update({
          status: "done", step_done: 2, steps: [{ ...o.steps[0], done: true }, { ...o.steps[1], done: true, answer }], updated_at: new Date().toISOString(),
        }).eq("id", o.id);
        done++;
      } catch (e) {
        const msg = (e instanceof Error ? e.message : String(e)).slice(0, 400);
        await db.from("work_orders").update({ status: "failed", steps: [o.steps[0], { ...o.steps[1], error: msg }], updated_at: new Date().toISOString() }).eq("id", o.id);
        failed++;
      }
    }
  } finally { g.__talkDraining = false; }
  return { done, failed };
}

const day = (s?: string | null) => (s ? s.slice(0, 10) : "?");

/** What the outreach machine did with them, in order, with the words: none of it is in the messages table. */

async function describeOutreach(p: PersonDetail): Promise<string> {
  const v = p.value_plan;
  if (!p.dream100 || !v?.status) return "";
  const lang = p.market === "en" ? "en" : "sv";
  const steps = v.cadence?.steps ?? [];
  const done = Object.entries(v.cadence?.done ?? {}).filter(([, d]) => !d.skipped).sort((a, b) => a[1].at.localeCompare(b[1].at));
  const words = (i: number, ch: string) => { const s = steps[i]; return (ch === "email" ? s?.email?.body : (s?.by as Record<string, string> | undefined)?.[ch]) ?? s?.dm ?? null; };
  const plan = afterLoomPlan((await getStep("reply").catch(() => null))?.sequence, lang);
  const lines: string[] = [`List: ${lang === "en" ? "English" : "Swedish"}. Where it stands: ${v.status}.`];
  if (v.channels?.sells) lines.push(`What they sell: ${v.channels.sells}`);
  if (v.audit?.leaks?.length) lines.push(`Leaks Adam found in their content: ${v.audit.leaks.map((l) => l.title).join("; ")}`);
  const seen = new Set<string>();
  for (const [k, d] of done) {
    const [step, ch] = k.split(":");
    if (step === "P") { lines.push(`${day(d.at)} · Sent the page with the Loom on ${ch}: ${v.page_slug ? `${SITE}/v/${v.page_slug}` : "(link)"}`); continue; }
    if (step.startsWith("L")) { const n = Number(step.slice(1)); lines.push(`${day(d.at)} · Follow-up ${n} after the page, on ${ch}: "${plan.list[n - 1] ?? plan.weekly[0] ?? ""}"`); continue; }
    const i = Number(step);
    const w = words(i, ch);
    const label = i === 0 ? "First message (a video he made from one of their videos, and the offer of a breakdown)" : `Follow-up ${i} to the first message`;
    // the words once per round, the platforms each time
    lines.push(`${day(d.at)} · ${label} on ${ch}${w && !seen.has(`${i}`) ? `:\n"${w.slice(0, 900)}"` : ""}`);
    seen.add(`${i}`);
  }
  if (v.pressed?.at) lines.push(`${day(v.pressed.at)} · They pressed "Yes, send me the breakdown" on their video page (from ${v.pressed.via ?? "?"}).`);
  if (v.page_slug) lines.push(`Their page (the Loom, the steps for them, his calendar at the bottom): ${SITE}/v/${v.page_slug}${v.page_sent_at ? `, sent ${day(v.page_sent_at)}` : ", not sent yet"}.`);
  if (v.loom_transcript) lines.push(`What Adam said in the Loom:\n"${v.loom_transcript.slice(0, 3000)}"`);
  if (v.cal_seen_at && !v.booked_at) lines.push(`${day(v.cal_seen_at)} · They opened his calendar on their page and did not book.`);
  if (v.booked_at) lines.push(`${day(v.booked_at)} · They booked a call.`);
  return lines.join("\n");
}

async function answerFor(o: Order): Promise<TalkAnswer> {
  const ref = talkRef(o.blocked_reason);
  const person = await getPerson(o.contact_id);
  if (!person) throw new Error("person no longer exists");
  const { data: m } = ref.messageId ? await db.from("messages").select("channel,body,occurred_at,created_at").eq("id", ref.messageId).maybeSingle() : { data: null };
  const they = m as { channel: string; body: string; occurred_at?: string | null; created_at?: string | null } | null;
  // the conversation it answers (17 Nov 2026, Adam: "actually see the conversation"): the last thing we had sent them where they wrote, and
  // what that asked. A "yes" is a yes to THAT. The rule decides the known cases (watched, the file); the model is told the question for the rest
  const lastOurs = they ? await lastSentOn(o.contact_id, they.channel, they.occurred_at ?? they.created_at ?? null).catch(() => null) : null;
  const asked = askedIn(lastOurs);
  // "talk -": nothing new from them, he asks what to send now (the box with nothing pasted)
  if (ref.messageId && !they?.body?.trim()) throw new Error("what they wrote is gone");
  // the record without the message being answered (it is quoted on its own below) and without old drafts
  // the whole conversation, not its end (18 Nov 2026). 24 Nov 2026: that comment had been put in the middle of the line and cut the filter off,
  // so for six days every draft that was never sent stood in the record as something Adam had said, and the message being answered stood there twice
  const timeline = (await getPersonTimeline(o.contact_id, { limit: 400 })).filter((i) => i.status !== "draft" && i.ref?.id !== ref.messageId);
  const swedish = person.dream100 ? person.market !== "en" : /[åäö]/i.test(they?.body ?? "") || person.country === "SE";
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  // their own date and time, so "today" and "tomorrow" are theirs (13 Nov 2026: at 20:10 on Thursday in Sweden the draft to Tage Vik said
  // "Vi hörs kl 14 idag" for Friday's call, because the date it had was Bali's Friday)
  const theirZone = zoneOf(swedish, person.country);
  const theirNow = new Date().toLocaleString("en-GB", { timeZone: theirZone, weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });
  // their page is where they book only once it has gone out to them: before that it has no Loom on it, so "book here" is his calendar
  // (Adam, 24 Nov 2026, on the answer to Patrik Pike Lundgren's "Vad är det du säljer?", which carried /v/handle-2f76f: "Here it should
  // be calendly"). The same day a draft told Erik Rowe "här är genomgången" with a page whose Loom was not recorded.
  const pageUrl = person.value_plan?.page_slug && person.value_plan?.page_sent_at ? `${SITE}/v/${person.value_plan.page_slug}` : null;
  // opened the calendar and did not book (21 Nov 2026 audit: 7 of 10 who saw it did not book): two real free times, not the link again
  const calNoBook = !!person.value_plan?.cal_seen_at && !person.value_plan?.booked_at;
  // the machine asks for itself (lib/talk askNow with a "[machine]" hint: a follow-up the check held, a Later day that has come)
  const machineAsk = !they && /^\[machine\]/.test(ref.hint ?? "");
  // their Later day has come ("vi kan höras efter den 10 december"): the check-in offers two real times, it does not ask whether they have time
  const laterDue = !!person.value_plan?.later?.until && person.value_plan.later.until <= today && !person.value_plan?.booked_at;
  const times = calNoBook || laterDue ? await twoFreeTimes(theirZone, swedish).catch(() => null) : null;
  const reach = [
    person.email ? `email ${person.email}` : null, ...((person.emails ?? []) as string[]).filter((e) => e !== person.email).map((e) => `email ${e}`),
    person.whatsapp ? `WhatsApp ${person.whatsapp}` : null, person.instagram_handle ? `Instagram @${person.instagram_handle}` : null,
    person.linkedin_url ? `LinkedIn ${person.linkedin_url}` : null, person.facebook_url ? `Facebook ${person.facebook_url}` : null,
  ].filter(Boolean).join(" · ");
  const salesKb = readVaultDoc("Adam/Knowledge Base/Sales.md", 10_000);

  const prompt = `You are Adam Bjöörn's right hand for conversations with prospects. Adam runs Bjoorn Ventures: he builds profitable personal brands for coaches and founders (short-form video and content that sells). Someone just wrote to him. Tell him what is going on, what to do next, and give him the exact words to send. He sends them himself.

TODAY: ${today} (Adam is in Bali). For them it is ${theirNow} (${theirZone}): "today", "tomorrow", "idag" and "imorgon" are THEIR day. Name a call by its weekday and time ("på fredag kl 14", "on Friday at 2pm"), never by today/tomorrow, because Adam may send the words hours later.

THE PERSON
${describePerson(person)}
Ways to reach them: ${reach || "(none on file)"}${person.value_plan?.source_url ? `
The video Adam cut for them came from: "${String(person.value_plan?.source_title ?? "").slice(0, 160)}" ${person.value_plan.source_url} (public). If they ask where the clip came from, this is the link; never write any other.` : ""}

WHAT ADAM HAS SENT THEM SO FAR (his outreach, oldest first)
${(await describeOutreach(person)) || "(no outreach on record)"}

THE RECORD, oldest first (messages both ways, his notes)
${describeTimeline(timeline) || "(nothing else on record)"}

${they ? `WHAT THEY JUST WROTE (on ${talkLabel(they.channel)})
${they.body.slice(0, 8000)}${lastOurs ? `

IT ANSWERS THIS, the last thing Adam had sent them there: "${askedLine(lastOurs) ?? ""}"${asked === "offer" ? "" : ` (that did NOT ask whether to send the breakdown: a "yes" to it is not a yes to the breakdown)`}` : ""}` : `NOTHING NEW FROM THEM
Adam asks what he should send them now, if anything, given where the record stands. If it is too soon or it is their move, say so (status wait, no replies) and when to come back.`}
${ref.hint ? (machineAsk ? `\nWHY THIS IS ASKED NOW (from the machine's own check, not from Adam)\n${ref.hint.replace(/^\[machine\]\s*/, "")}\n` : `\nADAM WANTS THIS ANSWER CHANGED\n${ref.hint}\n`) : ""}${laterDue ? `\nTHEIR LATER DAY HAS COME. They said: "${String(person.value_plan?.later?.said ?? "").slice(0, 400)}". Adam promised to be in touch now. Write that check-in where the conversation lives: one short line that picks up what they said, then the two times below. No "hur går det", no new pitch.\n` : ""}
HOW ADAM SELLS (his own notes)
${salesKb || "(not available)"}

HIS VOICE (real emails he sent, 4-6 Nov 2026; write exactly this plainly, this short)
- After a yes: "Här är genomgången, Tage: <link>" / "Hej Arvid! Här kommer genomgången jag lovade, av var du tappar köpare och hur du kan fixa det: <link>"
- To someone who watched with a colleague: "Hej Lyle! Tack, kul att ni båda har tittat. Om ni vill tar vi 20 minuter så kan jag verkligen visa hur det kan se ut för er i praktiken. Ni väljer en tid enkelt längst ner här: <link>"
- One greeting with one exclamation mark at most, then plain sentences. One link. One ask. "20 minuter", "om du vill", "så hörs vi". Never a sales phrase, never a compliment, never an explanation of who he is.

RULES FOR THE WORDS
- READ THE WHOLE RECORD FIRST (Adam, 18 Nov 2026: "take everything into consideration … that's the thing you do wrong mostly"). Never answer again what Adam already answered (what he does, the price question, a time). Never ask again a question still unanswered, never send the same offer or link again. Pick up every reason they gave (busy, production, a website, a colleague who decides) and every person they sent him to. Write only where the conversation lives: where they last wrote. The message is the next step from where they stand toward a client, not the best reply to the last line alone.
- Language: ${swedish ? "Swedish, the way a Swede writes it: full, natural sentences, no fragments after a colon, no dashes as punctuation, nothing that reads translated from English" : "English, plain and natural"}.
- Short. A DM is 1 to 3 short sentences. An email starts with a greeting line ("Hej Folke!" / "Hi Folke!") and has 2 to 5 short lines. No sign-off and no name at the end: his email signature does that.
- Answer on the platform they wrote on, unless they ask for another. With nothing new from them, use the platform the conversation is on.
- Never quote them back ("du skrev att", "som du sa", "you mentioned"). Never "not a pitch". No prices in writing. No exclamation marks in a row.
- The goal is a 20-minute call. ${pageUrl ? `His calendar is at the bottom of their page: ${pageUrl}.` : "He books it by sending his calendar or asking for a time."} One ask per message, never two.${times ? `
- ${laterDue && !calNoBook ? "THE CHECK-IN ASKS FOR THE CALL WITH TWO TIMES" : "They OPENED HIS CALENDAR AND DID NOT BOOK"}. Do not send the calendar link again: offer two concrete times, the way Adam wrote it on 11 Nov 2026: "${swedish ? `Passar ${times[0]}, eller ${times[1]}?` : `Does ${times[0]} work, or ${times[1]}?`}" These two times are free in his calendar; use exactly them, in their time zone, with nothing added about time zones.` : ""}
- A maybe, a "we'll get back to you" or a pushback is not a no. Thank them in one line, then one easy next step with a built-in way out ("blir det inget efter det är det helt lugnt"). Never close the door for Adam.
- A no counts only when it is EXPLICIT and very clear, from the person themselves: "nej tack", "inte intresserad", "not interested", "please stop", "ta bort mig". Then one short line of thanks and nothing more. Status not_interested.
- A polite BUSINESS DECLINE is a no (Adam, 18 Nov 2026, on Conscious Breathing's team: "We are not looking for marketing services right now so there is no need to send the review. If that changes, we will get in touch" = "basically a no … just send a nice reply"): they read the offer and turned it down, even with a "right now", even from the team inbox we were sent to. Kind "close", status not_interested: one warm line of thanks, they may keep the video, nothing else.
- A KIND or SOFT no is not a no (Adam, 11 Nov 2026: "I'm just not gonna take no for an answer that easily … it's better to send one more message after a maybe or just saying no in a kinder way"): "inte riktigt det vi söker", "not quite what we're looking for", "vi uppskattar det men…", "not right now", "we're good for now". Thank them in one line, then ONE easy question that keeps it open (what they ARE looking for right now, or whether something else would fit), with a built-in way out. Never wish them luck, never close the door. Status replied.
- A soft no that says they are SORTED or HAPPY with what they have ("all sorted on the marketing side", "we're good", "vi är nöjda", "vi har redan någon"): no thanks-and-question. Use Alessandro's lever (Adam, 12 Nov 2026, Grant Sharp: "not take no for an answer, like Alessandro have told us … good is the enemy of great"): answer any question they asked in one short line, then "Good is the enemy of great though." and a binary from THEIR world, the way Alessandro put it to a fitness coach: "If a client of yours went from 30% body fat to 29%, would you call him done? Or do you want him at 10% with a six-pack?", then one line tying it to their Instagram or business and the breakdown offered again ("Same with your Instagram. Want me to send the breakdown over?"). This one may run to five short lines. Never repeat their words back. In Swedish never "det bästa är det godas fiende" (that idiom means the opposite); use "Vill du ha bra resultat, eller grymma?" with the same kind of binary.
- A no from an assistant, a gatekeeper or a team inbox is NOT the person's no: they have not seen the clip (Alessandro: "don't take no for an answer"; "the moment you justify or explain to the gatekeeper, you've already lost"). Never thank-and-close. Answer the assistant with a statement, no justifying: nothing to buy, the clip is cut from the person's own episode and is theirs to post, pass it on and let them decide, it is in their email too. Status keep_going. The todo: keep the person's direct channel (email) on its normal clock with the breakdown finding as the next touch, and stop only the channel the assistant answered on. Never draft a walk-away for Adam.
- They send him to someone else (an assistant, a colleague, a partner): the reply goes to that person. Say who Adam is, who sent him, what it is in the first message's words (the breakdown of where they lose buyers and how to fix it) and the link. CC the person who sent him. Put the new person in new_person.
- Sending the breakdown: say that it is the breakdown, and the link. Never walk through what is on the page.
- Never invent clients, numbers or results. Proof he may use, only if they ask: his client Clientb (UK Japanese Institute) and 2.2 million organic views in 90 days on his own Instagram, no ads.
- Interested, but not now (a season, a month, "efter jul", "på nyåret", "hör av dig i januari"): do NOT ask for the call and do not push a time. Say it sounds good, say he will be in touch, then leave the door open with Alessandro's line, the way Adam wrote it to Anders on 11 Nov 2026: "Kul att höra,\n\nOch definitivt, jag kommer höra av mig!\n\nFram till dess, om du har några frågor om sociala medier, marknadsföring, vad som helst, snälla bara fråga. Jag är här för att hjälpa till 🙏🏼" (English: "Great to hear. And definitely, I'll be in touch! Until then, if you have any questions about social media, marketing, anything at all, just ask. I'm here to help."). Status later, later_until the first working day of the time they named (YYYY-MM-DD; Swedes are back after Trettondagen, so "nyåret"/"januari" = the first weekday after 6 January). The todo: look at what they are doing right now (an event, a launch, a new offer on their Instagram or site) and make them a gift for it before that day.
- If nothing should be sent right now (it is their move, or they asked for time), replies is empty and status is wait; the todo says when to come back.

THE MACHINE'S WORDS (12 Nov 2026). For a cold prospect who has not said yes yet, these are the exact words; pick the KIND that fits what they wrote and use its text. Only where a kind says "adapt" may you fit the words to what they wrote, keeping the same shape and length. Never add a sentence.
${Object.entries(ANSWERS).map(([k, t]) => `- ${k}${t.adapt ? " (adapt)" : ""}: when ${t.when}\n  ${swedish ? t.sv : t.en}`.replace(/\n/g, "\n  ")).join("\n")}
For "gatekeeper": keep "It's in his email too" / "Den ligger i hans mejl också" only when the record shows an email went to him; otherwise leave that sentence out.
{binary} for "sorted" = Alessandro's binary written for THEIR niche (a fitness coach: "If a client of yours went from 30% body fat to 29%, would you call him done? Or do you want him at 10% with a six-pack?"). "sorted" is used ONCE per person: if the record shows it was already sent and they decline again, the kind is "close".

Return a JSON object:
{
 "kind": "${Object.keys(ANSWERS).join("|")}|other: the KIND above that fits what they just wrote; other when none fits or they are past the yes",
 "situation": "what they said (or, with nothing new, where this stands) in one plain line in English, max 25 words",
 "todo": ["each step in order, in English, starting with a verb, max 14 words, e.g. 'Email Folke with Mattias on CC'"],
 "replies": [{ "to": "who it goes to: their name, plus the address or handle when it is not the person above", "channel": "${TALK_CHANNELS.map((c) => c.key).join("|")}", "subject": "a short subject for a NEW email, or null for a reply in the same thread or a DM", "cc": "the NAME of who to CC (e.g. 'Axel Moss'), never an address: the one on file may not be the one they wrote from, and Adam is never CC'd; or null", "body": "the exact words to send" }],
 "status": "keep_going" | "booked" | "not_interested" | "wait" | "later",
 "later_until": "YYYY-MM-DD when status is later, else null",
 "commits": "what the words promise that only Adam himself can do or decide: something new he must make for them, a meeting in person, a price or terms, a phone call he must place, a time that is not one of the free times given above. A few words in English. null when the words promise nothing of the kind (getting back to them at the time THEY named, e.g. \"jag hör av mig i januari\": the machine's Later date keeps that one; sending the breakdown link that exists, his calendar, the two free times, a question, a thanks)",
 "new_person": { "name": "full name", "email": "their email or null", "role": "who they are, e.g. Mattias's colleague at Fundco" } or null
}${JSON_CONTRACT}`;

  const out = await runClaude({ prompt, model: "opus", noMcp: true, timeoutMs: 240_000 });
  const a = extractJson(out) as Partial<TalkAnswer> | null;
  if (!a?.situation) throw new Error("no answer came back");
  const replies: TalkReply[] = [];
  // who answers (12 Nov 2026, plan v2): a cold prospect's thanks, praise, question about what he does, wish to book, "we're sorted",
  // second no or gatekeeper = the machine, in his words; a yes waits for his Loom (the breakdown goes out then); the file, "later",
  // price, partnership, anything else, anyone past the yes or booked, and the people he handles himself = Adam's lane
  // "Yes I watched it", or a bare yes to the reminder: the rule decides, not the model (17 Nov 2026, Emil Rask and Rhys Ward)
  const watched = !!they?.body && watchedOnly(they.body, lastOurs);
  // a bare yes to "Want the video as a file instead?" is them asking for the file
  const wantsFile = !!they?.body && !watched && asked === "file" && bareYes(they.body);
  const kind: Situation | null = watched ? "watched" : wantsFile ? "file" : (Object.keys(ANSWERS) as Situation[]).find((k) => k === (a as { kind?: string }).kind) ?? null;
  const v = person.value_plan;
  const cold = !!person.dream100 && ["sent", "approved", "ready", "replied"].includes(String(v?.status ?? "")) && !v?.later;
  const vip = /karl berg|peter clientc/i.test(person.full_name ?? "") || (person.tags ?? []).includes("client");
  // a kind whose words are his in one language only goes out by itself in that language; in the other it is his to send (auto)
  const inHisWords = !!kind && (!ANSWERS[kind].auto || ANSWERS[kind].auto!.includes(swedish ? "sv" : "en"));
  const machine = !!kind && cold && !vip && ANSWERS[kind].lane === "machine" && inHisWords && kind !== "yes" && (kind !== "file" || !!v?.asset_url);
  // 24 Nov 2026, Adam: "I thought I told you to start answering people and everything, but they have just piled up in the dashboard … I haven't
  // even seen them." Since 12 Nov only the fixed kinds above went out by themselves; every other answer was written and then waited for a press
  // that did not come (Grant Rudd 4 days, Hugo Nash 4 and 5 days, Axel Moss 14 days). Now every answer goes out by itself, after the
  // sender's second look and the conversation check, except what is his alone: his own contacts, clients and the two he handles himself, a booked
  // call or an open deal, a price, working together, someone upset, their yes itself (his Loom answers that), and words that promise something
  // only he can do. Those stay on Today with the words ready.
  const said = they?.body ?? "";
  const commits = typeof (a as { commits?: unknown }).commits === "string" && String((a as { commits?: string }).commits).trim().toLowerCase() !== "null" ? String((a as { commits?: string }).commits).trim() : "";
  const dealOpen = v?.status === "booked" || !!v?.booked_at || person.account?.kind === "client" || /call|booked|proposal|negotiat/i.test(String(person.account?.status ?? ""));
  const loomOwed = !v?.loom_id && ["yes", "loom_owed"].includes(String(v?.status ?? ""));
  // his whatever the words are
  const hardHis = !person.dream100 ? "your own contact" : vip || person.relationship === "client" || person.relationship === "partner" ? "someone you handle yourself"
    : dealOpen ? "a call is booked or a deal is open" : PRICE.test(said) ? "a price question" : PARTNER.test(said) ? "about working together" : UPSET.test(said) ? "they sound upset" : "";
  // his because of what the answer is
  // the recap after a Call 2 (concept-jobs queueCallRecaps) is always his: it says what was agreed (25 Nov 2026)
  const softHis = /^\[machine\] recap /.test(ref.hint ?? "") ? "the recap after your call" : loomOwed ? "they wait for your Loom: send these words with it" : kind === "yes" ? "a yes: your Loom answers it" : commits ? `it promises ${commits}` : !they && !machineAsk ? "you asked for these words" : "";
  const hisAlone = hardHis || softHis;
  const drafts = (Array.isArray(a.replies) ? a.replies : []).filter((r) => r?.body?.trim());
  // one message, to go by itself. Two or three (a new person plus the one who sent him on) is a judgement: his
  const warm = !machine && !hisAlone && drafts.length === 1;
  // A Loom owed: NOTHING goes out before the Loom (Adam, 26 Nov 2026, on the answer to Millie at Centreco that went out before
  // the Loom he had said was already recorded: "it really doesn't make sense to answer like that before sending the loom that I have
  // promised"). The 25 Nov rule that let side answers go alone is reversed: the words stay on his list with the Loom and go in the same
  // message as the Loom (softHis above keeps them his).
  // a link the record does not hold is invented (25 Nov 2026: the answer to Millie gave a YouTube link that was not the clip's source): his
  const known = [pageUrl, BOOKING_URL, SITE, v?.source_url, v?.asset_url, they?.body, ...timeline.map((t) => String((t as { body?: unknown }).body ?? ""))].filter(Boolean).join(" ");
  const inventedLink = (b: string) => (b.match(/https?:\/\/[^\s)>\]]+/g) ?? []).some((u) => !known.includes(u.replace(/[.,!?]+$/, "")));
  const warmOne = (b: string) => !inventedLink(b) && warm;
  // nothing to send (a thumbs-up, a thanks, an automatic line, "their move"): nobody waits for an answer, so it leaves his list instead of
  // sitting there as "Answer X" with no words (24 Nov 2026: Anders Lowe's page wrote "Skriv till Anders privat istället" and the
  // card asked him to answer it for four days)
  const nothing = !!they && !hardHis && !machine && drafts.length === 0 && kind !== "yes";
  if (nothing) {
    const at = new Date().toISOString();
    await markAnswered(o.contact_id, at).catch(() => {});
    await updateValuePlan(o.contact_id, { answered_at: at } as never).catch(() => {});
    await addNote(o.contact_id, `Nothing to answer, the machine read it: ${String(a.situation).trim().slice(0, 300)}`).catch(() => {});
  }
  const first = String(person.first_name ?? String(person.full_name ?? "").split(/\s+/)[0] ?? "");
  for (const r of (Array.isArray(a.replies) ? a.replies : []).slice(0, machine ? 1 : 3)) {
    if (!r?.body?.trim()) continue;
    const channel = machine ? (they?.channel ?? r.channel) : TALK_CHANNELS.some((c) => c.key === r.channel) ? r.channel : they?.channel ?? "email";
    // his exact words where the kind has no "adapt"; the model's fitted words where it does
    const fixed = !!kind && !ANSWERS[kind].adapt && (machine || (watched && cold && !vip));
    const body = fixed && kind ? fill(swedish ? ANSWERS[kind].sv : ANSWERS[kind].en, { first, book: pageUrl ?? BOOKING_URL, url: pageUrl }) : r.body.trim();
    const { data: row, error } = await db.from("messages").insert({
      contact_id: o.contact_id, channel, direction: "outbound", status: "draft", source: machine ? (kind === "file" ? "auto-file" : "auto") : warmOne(body) ? "auto-warm" : "worker",
      subject: r.subject?.trim() || null, body, occurred_at: new Date().toISOString(),
    }).select("id").single();
    if (error) throw new Error(error.message);
    replies.push({ id: row.id as string, to: String(r.to ?? person.full_name ?? ""), channel, subject: r.subject?.trim() || null, cc: r.cc?.trim() || null, body });
  }
  const status = (["keep_going", "booked", "not_interested", "wait", "later"] as const).find((s) => s === a.status) ?? "keep_going";
  const laterUntil = status === "later" && typeof a.later_until === "string" && /^\d{4}-\d{2}-\d{2}$/.test(a.later_until) ? a.later_until : null;
  const np = a.new_person && typeof a.new_person === "object" && a.new_person.name?.trim() ? { name: a.new_person.name.trim(), email: a.new_person.email?.trim() || null, role: a.new_person.role?.trim() || null } : null;
  return { situation: a.situation.trim(), todo: (Array.isArray(a.todo) ? a.todo : []).map((t) => String(t).trim()).filter(Boolean).slice(0, 6), replies, status, later_until: laterUntil, new_person: np,
    lane: machine || warm || nothing ? "machine" : "adam", kind: kind ?? "other", ...(hisAlone ? { his: hisAlone } : {}) } as TalkAnswer;
}
