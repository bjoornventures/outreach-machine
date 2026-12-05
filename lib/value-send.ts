// Email on the send rounds, by itself (2 Nov 2026). Adam: "that should definitely be automated. I know we can automate the email.
// There we can send to multiple email addresses as well for the same person." Instagram, LinkedIn, Facebook and X stay by hand.
//
// Only people he said Looks good to, and only with the switch on (Send today → Evening). Only from mailboxes named on the Send
// step (numbers.mailboxes): 2 Nov 2026, 3 of the 4 in email_mailboxes had no warm-up traffic for 30 days while the hub still gave
// them a cap of 30. Never his main address. One mailbox owns a person's thread, so follow-ups land as replies. A reply stops
// everything: lib/outreach-inbox reads these mailboxes and calls markReplied. Runs on the Mac's 5-minute tick, at most one
// mail per mailbox per tick, so one mailbox never sends faster than 12 an hour.

import { db } from "@/lib/db";
import { channelsOf, dueTouches, roundGaps, wordsFor } from "@/lib/cadence";
import { sendAddresses } from "@/lib/contact-gaps";
import { channelOrder, getStep } from "@/lib/playbook";
import { mailboxCapacities, sendEmail } from "@/lib/email-send";
import { markSentOn } from "@/lib/value-actions";
import { updateValuePlan } from "@/lib/people";
import { hasGift, sanitizePlan } from "@/lib/value-plan";
import { OPT_OUT } from "@/lib/outreach-templates";

const TIME_ZONES: [RegExp, string][] = [
  [/united kingdom|^uk$|england|scotland|wales/i, "Europe/London"], [/ireland/i, "Europe/Dublin"], [/australia/i, "Australia/Sydney"],
  [/new zealand/i, "Pacific/Auckland"], [/canada/i, "America/Toronto"],
];

/** Their working day: 9 to 17 on a weekday where they live. A mail due at the weekend waits for Monday. */
export function sendWindowOpen(r: { market?: string | null; country?: string | null }, now = new Date()): boolean {
  const timeZone = r.market === "en" ? TIME_ZONES.find(([re]) => re.test(r.country ?? ""))?.[1] ?? "America/New_York" : "Europe/Stockholm";
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", hour: "2-digit", hour12: false }).formatToParts(now);
  const weekday = parts.find((p) => p.type === "weekday")?.value ?? "";
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  return !["Sat", "Sun"].includes(weekday) && hour >= 9 && hour < 17;
}

export async function sendDueValueEmails(now = new Date()): Promise<{ off?: boolean; sent: string[]; failed: string[] }> {
  const out = { sent: [] as string[], failed: [] as string[] };
  const [send, followups] = await Promise.all([getStep("send"), getStep("followups")]);
  if (!send.numbers?.auto_email) return { off: true, ...out };
  const { data, error } = await db.from("contacts")
    .select("id,full_name,market,country,email,emails,instagram_handle,linkedin_url,facebook_url,whatsapp,x_handle,links,assigned_mailbox_id,thread_message_id,thread_subject,value_plan")
    .eq("dream100", true).in("value_plan->>status", ["approved", "sent"]);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Record<string, unknown>[];
  if (!rows.length) return out;
  const warm = new Set((send.numbers.mailboxes ?? []).map((m) => m.toLowerCase()));
  const [allCaps, order] = await Promise.all([mailboxCapacities(), channelOrder()]);
  const caps = allCaps.filter((c) => warm.has(c.mailbox.email.toLowerCase()));
  if (!caps.length) return out;
  const gaps = roundGaps(followups.sequence);
  const usedThisTick = new Set<string>();

  for (const r of rows) {
    const v = sanitizePlan(r.value_plan);
    if (v.reply || !v.cadence?.steps.length || !hasGift(v)) continue;
    if (!sendWindowOpen(r as { market?: string; country?: string }, now)) continue;
    const chans = channelsOf({ ...(r as object), linkedin_accepted: !!v.li_accepted_at, community_accepted: !!v.co_accepted_at && !v.co_paid, community_trial: !!v.co_trial && !v.co_left_at, closed: v.closed_channels } as never, order);
    // the first email goes by hand from his own Gmail, with the rest of the first round (9 Nov 2026); this sends the later rounds only
    const touch = dueTouches(v.cadence, chans, v.sent_on ?? {}, now, gaps).due.find((t) => t.ch === "email" && t.step > 0);
    if (!touch) continue;
    // a follow-up is a reply in the thread of the first email ("Since we send the follow-ups in the same thread", Adam 12 Nov 2026). This sender
    // can only do that in a thread its own mailbox started. The first email leaves from his Gmail since 9 Nov, and from then until 23 Nov this
    // loop sent 228 follow-ups from you@yourbrand.example as loose new emails ("Re: …" with one line and no thread), whose answers nobody
    // read. Those people's follow-ups are sent by the browser sender in his Gmail thread (app/api/send: auto is false for them).
    if (!r.thread_message_id) continue;

    const owner = r.assigned_mailbox_id as string | null;
    const box = owner ? caps.find((c) => c.mailbox.id === owner) : caps.filter((c) => !usedThisTick.has(c.mailbox.id)).sort((a, b) => b.remaining - a.remaining)[0];
    if (!box || box.remaining <= 0 || usedThisTick.has(box.mailbox.id)) continue;

    const all = [...new Set([r.email as string | null, ...((r.emails as string[] | null) ?? [])].filter((e): e is string => !!e).map((e) => e.toLowerCase()))];
    const { data: blocked } = await db.from("email_suppression").select("email").in("email", all);
    const blockedSet = new Set(((blocked ?? []) as { email: string }[]).map((b) => b.email));
    const to = sendAddresses(all.filter((e) => !blockedSet.has(e)), r.full_name as string | null);
    const done = v.cadence.done ?? {};
    const close = (at: string) => updateValuePlan(r.id as string, { cadence: { ...v.cadence!, done: { ...done, [`${touch.step}:email`]: { at, skipped: true } } } });
    if (!to.length) { await close(now.toISOString()); continue; }

    const words = wordsFor(v.cadence, touch);
    // the last look before it leaves the building: never a storage link, never an unfilled placeholder
    if (!words.body || !words.subject || /supabase\.co|\{[a-z_]+\}|\{\{/i.test(words.body) || (touch.step === 0 && !Object.values(OPT_OUT).some((o) => words.body!.includes(o)))) { out.failed.push(`${r.full_name}: the words are not ready`); continue; }

    usedThisTick.add(box.mailbox.id);
    const thread = r.thread_message_id as string | null;
    const res = await sendEmail(box.mailbox, { to: to.join(", "), subject: words.subject, body: words.body, inReplyTo: touch.step > 0 ? thread : null, references: touch.step > 0 ? thread : null });
    const at = new Date().toISOString();
    if (!res.ok && !res.messageId) {
      await db.from("messages").insert({ contact_id: r.id, channel: "email", direction: "outbound", mailbox_id: box.mailbox.id, subject: words.subject, body: words.body, status: res.bounced ? "bounced" : "failed", error: res.error ?? null });
      if (res.bounced) await close(at);
      out.failed.push(`${r.full_name}: ${res.error ?? "not sent"}`);
      continue;
    }
    const { error: logErr } = await db.from("messages").insert({
      contact_id: r.id, channel: "email", direction: "outbound", mailbox_id: box.mailbox.id, subject: words.subject, body: words.body,
      message_id: res.messageId, in_reply_to: touch.step > 0 ? thread : null, status: "sent",
    });
    if (logErr && !/duplicate key|unique constraint/i.test(logErr.message)) out.failed.push(`${r.full_name}: sent, but not logged (${logErr.message})`);
    await db.from("contacts").update({
      last_outbound_at: at, assigned_mailbox_id: box.mailbox.id, updated_at: at,
      ...(touch.step === 0 ? { thread_message_id: res.messageId, thread_subject: words.subject } : {}),
    }).eq("id", r.id);
    await updateValuePlan(r.id as string, { cadence: { ...v.cadence, done: { ...done, [`${touch.step}:email`]: { at } } } });
    if (touch.step === 0) await markSentOn(r.id as string, "email", true, at, { message: true });
    box.remaining = Math.max(0, box.remaining - 1);
    box.sent += 1;
    out.sent.push(String(r.full_name));
  }
  return out;
}
