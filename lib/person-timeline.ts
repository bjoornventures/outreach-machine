// One timeline per person: everything that was said or done, newest first, whatever table it lives in.
//
// messages (sent, received, pasted, notes, drafts) · touches that were done · the legacy email
// pipeline's rows · meetings and to-dos through the linked account · value pages · live call notes.

import { supabaseAdmin as db } from "@/lib/supabase";
import { readSessions } from "@/lib/call-notes";

import { pageUrl } from "@/lib/value-page";

export type TimelineKind = "message" | "note" | "touch" | "email" | "meeting" | "todo" | "page" | "call_notes" | "signal";

export interface TimelineItem {
  id: string;
  at: string;
  kind: TimelineKind;
  channel?: string | null;
  direction?: "inbound" | "outbound" | "note" | null;
  title: string;
  body?: string | null;
  href?: string | null;
  status?: string | null;
  ref: { table: string; id: string };
}

const CHANNEL_LABEL: Record<string, string> = {
  email: "Email", linkedin_connect: "LinkedIn connect", linkedin_dm: "LinkedIn", instagram_dm: "Instagram", facebook_dm: "Facebook", sms: "SMS", other: "Other",
  instagram_engage: "Instagram", whatsapp: "WhatsApp", phone: "Phone", task: "Task", note: "Note",
};
export const channelLabel = (c: string | null | undefined) => (c ? CHANNEL_LABEL[c] ?? c : "");

export async function getPersonTimeline(contactId: string, opts: { limit?: number } = {}): Promise<TimelineItem[]> {
  const limit = opts.limit ?? 300;
  const { data: c } = await db.from("contacts").select("legacy_prospect_id,accounts(id,call_notes),page_opens:value_plan->page_opens,value_opens:value_plan->value_opens,loom_played_at:value_plan->>loom_played_at,cal_seen_at:value_plan->>cal_seen_at,loom_watched:value_plan->>loom_watched").eq("id", contactId).maybeSingle();
  const contact = c as { legacy_prospect_id: string | null; accounts?: { id: string; call_notes: unknown } | { id: string; call_notes: unknown }[] | null;
    page_opens?: Record<string, string> | null; value_opens?: Record<string, string | null> | null; loom_played_at?: string | null; cal_seen_at?: string | null; loom_watched?: string | null } | null;
  const account = Array.isArray(contact?.accounts) ? contact?.accounts[0] ?? null : contact?.accounts ?? null;

  const [messages, touches, emails, meetings, todos, pages] = await Promise.all([
    db.from("messages").select("id,channel,direction,subject,body,status,created_at,occurred_at,source").eq("contact_id", contactId).order("created_at", { ascending: false }).limit(limit),
    db.from("touches").select("id,channel,label,status,outcome,note,due_at,completed_at,created_at").eq("contact_id", contactId).in("status", ["done", "skipped", "failed"]).limit(limit),
    contact?.legacy_prospect_id
      ? db.from("email_messages").select("id,direction,subject,body,status,created_at,step").eq("prospect_id", contact.legacy_prospect_id).order("created_at", { ascending: false }).limit(limit)
      : Promise.resolve({ data: [] as unknown[] }),
    account ? db.from("meetings").select("id,title,meeting_date,fathom_url,summary,status,created_at").eq("account_id", account.id).limit(limit) : Promise.resolve({ data: [] as unknown[] }),
    account ? db.from("todos").select("id,text,due_on,done,created_at,completed_at,owner").eq("account_id", account.id).limit(limit) : Promise.resolve({ data: [] as unknown[] }),
    db.from("value_pages").select("slug,headline,loom_id,created_at,for_name").eq("contact_id", contactId),
  ]);

  const items: TimelineItem[] = [];
  // The same words sent on several platforms within a day (the first message, a follow-up) are one line with the platforms named, not four copies
  // (14 Nov 2026). The link differs by platform (/c/slug/ig, /em …), so it is left out of the comparison.
  const sameWords = (b: string | null) => (b ?? "").replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  const groups = new Map<string, { item: TimelineItem; channels: string[]; at: number }[]>();
  for (const m of (messages.data ?? []) as { id: string; channel: string; direction: "inbound" | "outbound" | "note"; subject: string | null; body: string | null; status: string; created_at: string; occurred_at: string | null; source: string | null }[]) {
    const isNote = m.direction === "note" || m.channel === "note";
    const at = m.occurred_at ?? m.created_at;
    // who sent it: the machine's sequence (first messages, follow-ups, the breakdown), the machine's own answer, or him
    const by = m.direction !== "outbound" || m.status === "draft" ? "" : m.source === "sequence" || m.source === "auto" || m.source === "auto-file" ? "sent by the machine" : "from you";
    const waiting = m.status === "draft" && m.source === "approved";
    const item: TimelineItem = {
      id: `m:${m.id}`, at, kind: isNote ? "note" : "message", channel: m.channel, direction: m.direction,
      title: isNote ? "Note" : `${channelLabel(m.channel)} · ${waiting ? "on its way (you pressed Send it)" : m.status === "draft" ? "draft" : m.direction === "inbound" ? "from them" : by}${m.subject ? ` · ${m.subject}` : ""}`,
      body: m.body, status: m.status, ref: { table: "messages", id: m.id },
    };
    const key = !isNote && m.direction === "outbound" && m.status === "sent" && sameWords(m.body).length > 12 ? `${by}|${sameWords(m.body)}` : null;
    const twin = key ? (groups.get(key) ?? []).find((g) => Math.abs(g.at - Date.parse(at)) < 26 * 3600_000) : null;
    if (twin) {
      if (!twin.channels.includes(channelLabel(m.channel))) twin.channels.push(channelLabel(m.channel));
      twin.item.title = `${twin.channels.join(" · ")} · ${by}`;
      if (Date.parse(at) < Date.parse(twin.item.at)) twin.item.at = at;
      continue;
    }
    if (key) groups.set(key, [...(groups.get(key) ?? []), { item, channels: [channelLabel(m.channel)], at: Date.parse(at) }]);
    items.push(item);
  }
  // What they did without writing: opened the video page, opened the breakdown, played the Loom, looked at the calendar. Read off their card, so the
  // card tells the whole story in one place.
  const VIA: Record<string, string> = { ig: "Instagram", em: "email", fb: "Facebook", li: "LinkedIn", wa: "WhatsApp", x: "X", co: "their community", unknown: "a link" };
  for (const [via, at] of Object.entries(contact?.page_opens ?? {})) if (at) items.push({ id: `s:open:${via}`, at, kind: "signal", direction: "inbound", title: `They opened the video page · from ${VIA[via] ?? via}`, ref: { table: "contacts", id: contactId } });
  for (const [via, at] of Object.entries(contact?.value_opens ?? {})) if (at) items.push({ id: `s:value:${via}`, at, kind: "signal", direction: "inbound", title: `They opened the breakdown · from ${VIA[via] ?? via}`, ref: { table: "contacts", id: contactId } });
  if (contact?.loom_played_at) items.push({ id: "s:loom", at: contact.loom_played_at, kind: "signal", direction: "inbound", title: `They played the Loom${Number(contact.loom_watched) > 0 ? ` · watched ${Number(contact.loom_watched)}%` : ""}`, ref: { table: "contacts", id: contactId } });
  if (contact?.cal_seen_at) items.push({ id: "s:cal", at: contact.cal_seen_at, kind: "signal", direction: "inbound", title: "They looked at the calendar", ref: { table: "contacts", id: contactId } });
  for (const t of (touches.data ?? []) as { id: string; channel: string; label: string; status: string; outcome: string | null; note: string | null; due_at: string | null; completed_at: string | null; created_at: string }[]) {
    items.push({
      id: `t:${t.id}`, at: t.completed_at ?? t.due_at ?? t.created_at, kind: "touch", channel: t.channel, direction: "outbound",
      title: `${t.label}${t.status !== "done" ? ` · ${t.status}` : ""}`, body: [t.outcome, t.note].filter(Boolean).join(" · ") || null, status: t.status, ref: { table: "touches", id: t.id },
    });
  }
  for (const e of (emails.data ?? []) as { id: string; direction: "inbound" | "outbound"; subject: string | null; body: string | null; status: string; created_at: string; step: number | null }[]) {
    items.push({
      id: `e:${e.id}`, at: e.created_at, kind: "email", channel: "email", direction: e.direction,
      title: `Email · ${e.direction === "inbound" ? "from them" : e.step ? `step ${e.step}` : "from you"}${e.subject ? ` · ${e.subject}` : ""}`, body: e.body, status: e.status, ref: { table: "email_messages", id: e.id },
    });
  }
  for (const mt of (meetings.data ?? []) as { id: string; title: string | null; meeting_date: string | null; fathom_url: string | null; summary: string | null; status: string; created_at: string }[]) {
    items.push({ id: `mt:${mt.id}`, at: mt.meeting_date ?? mt.created_at, kind: "meeting", title: mt.title ?? "Meeting", body: mt.summary, href: mt.fathom_url, status: mt.status, ref: { table: "meetings", id: mt.id } });
  }
  for (const td of (todos.data ?? []) as { id: string; text: string; due_on: string | null; done: boolean; created_at: string; completed_at: string | null; owner: string | null }[]) {
    items.push({ id: `td:${td.id}`, at: td.completed_at ?? td.created_at, kind: "todo", title: `${td.done ? "Done" : "To-do"}${td.owner ? ` · ${td.owner}` : ""}${td.due_on ? ` · due ${td.due_on}` : ""}`, body: td.text, status: td.done ? "done" : "open", ref: { table: "todos", id: td.id } });
  }
  for (const p of (pages.data ?? []) as { slug: string; headline: string; loom_id: string; created_at: string; for_name: string }[]) {
    items.push({ id: `p:${p.slug}`, at: p.created_at, kind: "page", title: `Value page · ${p.headline.replace(/\*/g, "").replace(/\s*\n\s*/g, " ")}`, body: p.loom_id ? `Loom ${p.loom_id}` : null, href: pageUrl(p.slug), ref: { table: "value_pages", id: p.slug } });
  }
  if (account?.call_notes) {
    for (const s of readSessions(account.call_notes) as unknown as Record<string, unknown>[]) {
      const at = (s.started_at as string | undefined) ?? (s.created_at as string | undefined);
      if (!at) continue;
      const text = typeof s.notes === "string" ? s.notes : typeof s.text === "string" ? s.text : null;
      items.push({ id: `cn:${String(s.id ?? at)}`, at, kind: "call_notes", title: `Call notes${s.title ? ` · ${String(s.title)}` : ""}`, body: text, ref: { table: "accounts.call_notes", id: account.id } });
    }
  }
  items.sort((a, b) => b.at.localeCompare(a.at));
  return items.slice(0, limit);
}
