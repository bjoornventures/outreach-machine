// Closest to money: the top of Today (Adam, 26 Nov 2026). "Just at the top, the prospects I have that are interested, that I've had calls with.
// Brandco, for example, that I should maybe follow up with him since it's been two days … just an update what the last step was … and what the next
// step should be and when." So: everyone with a call booked, after a call, interested-later, or handed over after a real reply. One card each:
// where they stand, the last thing that happened, the next step and when. A booking link with no booking for two days moves the next step to today.

import { db } from "@/lib/db";
import { loadLedger, type LedgerRow } from "@/lib/ledger";
import { talkLabel } from "@/lib/talk-shared";

export interface WarmRow {
  id: string;
  name: string;
  /** where they stand, in two or three words */
  where: string;
  /** the last thing that happened, plain words */
  last: string;
  /** the last few steps, oldest first (their last words, what went since, the call) */
  steps: string[];
  last_at: string | null;
  /** the next step, plain words */
  next: string;
  next_at: string | null;
  /** true when the next step is today or late */
  now: boolean;
  /** where things stand, one short line a child can read (Adam, 26 Nov: "only what I need to know") */
  line: string;
  /** a message he can send as it is, when the next step is a message from him */
  say: string | null;
  /** when the next step is, in plain words: "today", "in 3 days (Mon 30 Nov)" */
  when: string;
  /** "I sent it" (30 Nov 2026, Adam: "I need to be able to click sent … because I have already"): the draft it came from, else the platform it goes on */
  say_id?: string | null;
  say_channel?: string | null;
  /** where the row's name opens when it is not their card (a new client: the onboarding review with the one send) */
  href?: string;
  /** they wrote and he has not answered: how many messages, when, and their words */
  wrote?: Wrote | null;
}

// Only people who had a call or said they want it later (Adam, 27 Nov: a reply to the gift, before any Loom, "is not close to money")
const WHERE: Partial<Record<LedgerRow["stage"], string>> = { booked: "Call booked", deal: "Had a call", later: "Interested, later", paused: "Handed over" };
const ORDER: LedgerRow["stage"][] = ["booked", "deal", "later", "paused"];
/** Booked once, the call did not happen yet: sorted with the booked calls */
const REBOOK = "Rebook the call";
const DAY = 86_400_000;
/** "today", "yesterday", "3 days ago", "in 2 days" by the Bali calendar (Adam, 27 Nov: "I don't wanna calculate how many days ago") */
const baliDate = (t: number) => new Date(t + 8 * 3_600_000).toISOString().slice(0, 10);
const rel = (iso: string, now: number) => {
  const d = Math.round((Date.parse(baliDate(Date.parse(iso))) - Date.parse(baliDate(now))) / DAY);
  return d === 0 ? "today" : d === 1 ? "tomorrow" : d === -1 ? "yesterday" : d > 0 ? `in ${d} days` : `${-d} days ago`;
};
const baliTime = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Makassar", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(Date.parse(iso)).replace(",", "");
const ms = (s: string | null | undefined) => (s ? Date.parse(s) : NaN);
const short = (s: string, n: number) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
const baliWhen = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Makassar", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(Date.parse(iso)).replace(",", "");
const baliDay = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Makassar", weekday: "short", day: "numeric", month: "short" }).format(Date.parse(iso));
/** Machine notes and messages that are not a step (the reminders it sends by itself, images, re-imported duplicates). */
const NOISE = /call reminder went out|^\[image\]$|vi hörs om en timme|we speak in an hour|talk in an hour/i;
const REMINDER_1H = /The 1 h call reminder went out/i;
const LINK = /cal\.com|calendly|boka en tid|pick a time|välj en tid/i;
/** Their words, when there are words (an emoji or a "sent from my phone" line is not an update). */
const said = (b: string) => b.replace(/(Skickat från|Sent from my|Med vänliga hälsningar|Vänliga hälsningar|Mvh|Best regards|Kind regards)[\s\S]*$/i, "").trim();

type Msg = { id?: string; contact_id: string; channel: string; direction: string; body: string | null; occurred_at: string | null; status?: string | null };
const chOf = (m: Msg) => (m.channel === "note" ? "" : talkLabel(m.channel as never) || m.channel);

/** Their last words, what has happened since, the last call, and the booking link if one is out unanswered. */
function lastStep(msgs: Msg[], now: number) {
  // a draft waiting on his list was never sent (27 Nov: Daniel's answer was a draft, read as "you already answered")
  const real = msgs.filter((m) => m.occurred_at && m.body && !NOISE.test(m.body.trim()) && !/draft|failed|held|cancel/i.test(String(m.status ?? "")));
  // a call happened about an hour after its 1 h reminder
  const rem = msgs.find((m) => m.direction === "note" && REMINDER_1H.test(m.body ?? ""));
  // …unless a note after the reminder says the call was off (Brandco, 24 Nov: his son was sick)
  const off = rem?.occurred_at && msgs.some((m) => m.direction === "note" && ms(m.occurred_at) > ms(rem.occurred_at) && /call on .* is off|call is off|cancel|avbok/i.test(m.body ?? ""));
  const call_at = rem?.occurred_at && !off && ms(rem.occurred_at) + 3_600_000 < now ? new Date(ms(rem.occurred_at) + 3_600_000).toISOString() : null;
  const theirs = real.find((m) => m.direction === "inbound" && /[a-zåäöéü]{3,}/i.test(said(m.body ?? "")));
  const linkMsg = real.find((m) => m.direction === "outbound" && LINK.test(m.body ?? ""));
  const link_at = linkMsg?.occurred_at ?? null;
  const inbound_after_link = !!link_at && real.some((m) => m.direction === "inbound" && ms(m.occurred_at) > ms(link_at));
  const after = (m: Msg) => !theirs || ms(m.occurred_at) >= ms(theirs.occurred_at);
  const sent = real.find((m) => m.direction === "outbound" && after(m));
  const note = real.find((m) => m.direction === "note" && after(m) && (!sent || ms(m.occurred_at) > ms(sent.occurred_at)));
  const parts: { at: string; text: string }[] = [];
  if (theirs) parts.push({ at: theirs.occurred_at!, text: `${baliDay(theirs.occurred_at!)}, they wrote${chOf(theirs) ? ` on ${chOf(theirs)}` : ""}: “${short(said(theirs.body!), 140)}”` });
  for (const mine of [sent, note]) {
    if (!mine) continue;
    const ch = chOf(mine);
    parts.push({ at: mine.occurred_at!, text: mine.direction === "outbound"
      ? (LINK.test(mine.body ?? "") ? `${baliDay(mine.occurred_at!)}, you sent the booking link${ch ? ` on ${ch}` : ""}` : `${baliDay(mine.occurred_at!)}, you sent${ch ? ` on ${ch}` : ""}: “${short(mine.body!, 120)}”`)
      : `${baliDay(mine.occurred_at!)}: ${short(mine.body!, 160)}` });
  }
  const at = [theirs?.occurred_at, sent?.occurred_at, note?.occurred_at].filter((x): x is string => !!x).sort().pop() ?? null;
  const link_url = linkMsg?.body?.match(/https?:\/\/\S+/)?.[0]?.replace(/[).,]+$/, "") ?? null;
  const answered = !!theirs && real.some((m) => m.direction === "outbound" && ms(m.occurred_at) > ms(theirs.occurred_at));
  const theirs_said = theirs ? short(said(theirs.body ?? ""), 60) : null;
  // where to send what comes next: where they last wrote, else where the booking link or the last message went (30 Nov 2026: a first-time
  // reader of Today could not tell where "Send Brandco this nudge" goes)
  const whereMsg = theirs ?? linkMsg ?? sent ?? null;
  const where_to = whereMsg ? chOf(whereMsg) || null : null;
  const where_ch = whereMsg && whereMsg.channel !== "note" ? whereMsg.channel : null;
  // what they wrote since his last message, all of it (1 Dec 2026, Brandco: four messages, "I'm in the meeting, are you coming?", and the card
  // still said "Booked a call that did not happen". Adam: "I wanna see that clearly, that he sent 4 messages, or even what he sent briefly")
  const lastOut = real.find((m) => m.direction === "outbound");
  const burst = real.filter((m) => m.direction === "inbound" && (!lastOut || ms(m.occurred_at) > ms(lastOut.occurred_at))).reverse();
  let wrote: Wrote | null = null;
  if (burst.length) {
    let n = 0, unread = 0; const texts: string[] = [];
    for (const m of burst) {
      const k = (m.body ?? "").match(UNREAD);
      if (k) { n += Number(k[1]); unread += Number(k[1]); continue; }
      // an emoji or a thumbs-up is not something to answer (Anders's "👍🙏♥️")
      const t = said(m.body ?? "");
      if (!/[a-zåäöéü]{2,}/i.test(t)) continue;
      n += 1; texts.push(short(t, 90));
    }
    const last_at = burst.at(-1)!.occurred_at!;
    // only fresh news: a week old, or followed by a call or a note of his, is handled (Tage's "Tack ser fram emot detta" from 12 Nov)
    const handled = real.some((m) => m.direction === "note" && ms(m.occurred_at) > ms(last_at)) || (call_at && ms(call_at) > ms(last_at));
    if (n && !handled && now - ms(last_at) < 7 * DAY) wrote = { n, unread, texts, at: burst[0].occurred_at!, last_at, on: chOf(burst.at(-1)!) || null };
  }
  return { parts, at, call_at, link_at, inbound_after_link, link_url, answered, theirs_said, theirs_at: theirs?.occurred_at ?? null, where_to, where_ch, wrote };
}

/** The reader's placeholder when it has not opened the chat ("3 new messages (the machine has not opened the chat…)") */
const UNREAD = /^(\d+) new messages?\b/i;
export interface Wrote { n: number; unread: number; texts: string[]; at: string; last_at: string; on: string | null }

export async function loadWarm(now = new Date()): Promise<WarmRow[]> {
  const { rows } = await loadLedger(now);
  // anyone who ever booked a call and has not had it, said no or become a client stays here while the call is rebooked (Adam, 30 Nov 2026:
  // "Brandco should be here as well since he booked a call and I need to continuously follow up with him"). His Later ended on 30 Nov, the
  // ledger moved him back to the machine's after-Loom follow-ups, and he fell off the list with a missed call behind him.
  const { data: bookedNotes } = await db.from("messages").select("contact_id").eq("direction", "note").ilike("body", "Booked a call%").limit(2000);
  const everBooked = new Set(((bookedNotes ?? []) as { contact_id: string }[]).map((m) => m.contact_id));
  const rebook = new Set(rows.filter((r) => !ORDER.includes(r.stage) && everBooked.has(r.id) && !["no", "client"].includes(r.stage)).map((r) => r.id));
  const pick = rows.filter((r) => ORDER.includes(r.stage) || rebook.has(r.id));
  if (!pick.length) return [];
  const ids = pick.map((r) => r.id);
  const [{ data: msgs }, { data: accs }] = await Promise.all([
    db.from("messages").select("id,contact_id,channel,direction,body,occurred_at,status").in("contact_id", ids).not("occurred_at", "is", null).order("occurred_at", { ascending: false }).limit(600),
    db.from("contacts").select("id,later:value_plan->later,accounts(next_call_at,status)").in("id", ids),
  ]);
  const byId = new Map<string, Msg[]>();
  for (const m of (msgs ?? []) as Msg[]) { const l = byId.get(m.contact_id) ?? []; if (l.length < 25) l.push(m); byId.set(m.contact_id, l); }
  const callOf = new Map<string, string | null>(), laterOf = new Map<string, string | null>();
  for (const c of (accs ?? []) as { id: string; accounts: unknown; later: { until?: string | null } | null }[]) {
    const a = (Array.isArray(c.accounts) ? c.accounts[0] : c.accounts) as { next_call_at?: string | null } | null;
    callOf.set(c.id, a?.next_call_at ?? null);
    laterOf.set(c.id, c.later?.until && /^\d{4}-\d{2}-\d{2}$/.test(c.later.until) ? c.later.until : null);
  }

  const out: WarmRow[] = [];
  for (const r of pick) {
    const list = byId.get(r.id) ?? [];
    // handed over / paused: only people who really wrote (a LinkedIn link robot pressing the button is not interest)
    if (r.stage === "paused" && !list.some((m) => m.direction === "inbound")) continue;
    const first = r.name.split(/\s+/)[0];
    const ls = lastStep(list, now.getTime());
    const booked = callOf.get(r.id) ?? null;
    const call = [booked && ms(booked) < now.getTime() ? booked : null, ls.call_at].filter((x): x is string => !!x).sort().pop() ?? null;
    const lines = [...ls.parts];
    if (call) lines.push({ at: call, text: `${baliDay(call)}, you had a call` });
    const steps = lines.sort((a, b) => ms(a.at) - ms(b.at)).map((l) => l.text);
    const last = steps.at(-1) ?? "Nothing on the card yet";
    const last_at = [ls.at, call].filter((x): x is string => !!x).sort().pop() ?? null;

    let next = r.next, next_at = r.due_at;
    const laterDay = laterOf.get(r.id);
    if (r.stage === "booked" && booked) next = `Call ${baliWhen(booked)} Bali. The machine sends the reminders`;
    else if (laterDay && laterDay >= now.toISOString().slice(0, 10)) { next = `Back in touch ${baliDay(`${laterDay}T09:00:00+08:00`)}. The machine writes the check-in for you that morning`; next_at = `${laterDay}T09:00:00+08:00`; }
    // a booking link out for two days, no booking and no answer: nudge now, not on the check-in date
    const linkDays = ls.link_at ? Math.floor((now.getTime() - ms(ls.link_at)) / DAY + 0.25) : 0;
    if (ls.link_at && !ls.inbound_after_link && r.stage !== "booked" && linkDays >= 2 && (!next_at || ms(next_at) > now.getTime())) {
      next = `Nudge ${first} to pick a time today: the link went out ${linkDays} days ago and nothing is booked${next_at ? ` (the check-in is planned for ${baliDay(next_at)})` : ""}`;
      next_at = now.toISOString();
    }
    // one plain line about where things stand, and the next step in a few words
    let line = WHERE[r.stage] ?? r.stage, say: string | null = null;
    const sv = r.market === "sv", T = now.getTime();
    const later_iso = laterDay ? `${laterDay}T09:00:00+08:00` : null;
    if (r.stage === "booked" && booked) { line = `Call ${rel(booked, T)} (${baliTime(booked)})`; next = "Take the call. Reminders go out by themselves"; }
    else if (r.stage === "deal") line = call ? `Had the call ${rel(call, T)}` : "Had the call";
    if (later_iso && laterDay! >= now.toISOString().slice(0, 10)) {
      line = r.stage === "deal" ? `${line}. Wants to wait` : "Wants it, but later";
      next = "Send the check-in. It is written for you and waits on Today";
    }
    if (r.stage === "paused") line = "Handed over to you";
    if (rebook.has(r.id)) {
      line = call ? `Had the call ${rel(call, T)}` : "Booked a call that did not happen. Get a new time";
      if (r.owner === "machine") next = `${next}. The machine sends it`;
    }
    // the booking link is out, not yet booked, not yet late: say so, so it is not read as "later"
    if (ls.link_at && !ls.inbound_after_link && r.stage !== "booked" && linkDays < 2) line = `Got the booking link ${rel(ls.link_at, T)}. Waiting for a booking`;
    if (ls.link_at && !ls.inbound_after_link && r.stage !== "booked" && linkDays >= 2) {
      line = `Got the booking link ${rel(ls.link_at, T)}. Nothing booked yet`;
      next = `Send ${first} this nudge${ls.where_to ? ` on ${ls.where_to}` : ""}`;
      say = sv
        ? `Hej ${first}! Hittade du en tid som passar? Här är länken igen: ${ls.link_url ?? "https://cal.com/your-handle/20-min-intro"}`
        : `Hey ${first}! Did you find a time that works? Here's the link again: ${ls.link_url ?? "https://cal.com/your-handle/20-min-intro"}`;
    }
    // a draft already written for them (the reply writer's, newer than the stock nudge) is what he sends (30 Nov 2026: Brandco's card offered the
    // link nudge he had sent by hand on 27 Nov, while "Hoppas pojken mår bättre nu…" waited as a draft)
    const draft = list.find((m) => m.direction === "outbound" && /draft/i.test(String(m.status ?? "")) && m.body && ms(m.occurred_at) > ms(ls.at));
    let say_id: string | null = null, say_channel: string | null = ls.where_ch;
    if (draft && (say || rebook.has(r.id))) { say = draft.body; say_id = draft.id ?? null; say_channel = draft.channel || say_channel; const on = chOf(draft) || ls.where_to; next = `Send ${first} this message${on ? ` on ${on}` : ""}`; }
    // when, in words he does not have to work out
    let when = next_at ? (ms(next_at) <= T ? "Today" : `${rel(next_at, T)[0].toUpperCase()}${rel(next_at, T).slice(1)} (${baliDay(next_at)})`) : "No date";
    if (r.stage === "booked" && booked) when = `${rel(booked, T)[0].toUpperCase()}${rel(booked, T).slice(1)} (${baliTime(booked)})`;
    if (ls.link_at && !ls.inbound_after_link && r.stage !== "booked" && linkDays < 2) next = `If no booking by then: ${next[0].toLowerCase()}${next.slice(1)}`;
    // they wrote and he has not answered: that is the news, ahead of anything the card worked out
    const wrote = ls.wrote && !(call && ms(call) > ms(ls.wrote.last_at)) ? ls.wrote : null;
    if (wrote) {
      line = `${first} wrote ${wrote.n} message${wrote.n === 1 ? "" : "s"} ${rel(wrote.last_at, T)} (${baliTime(wrote.last_at)})${wrote.on ? ` on ${wrote.on}` : ""}. Not answered yet`;
      when = "Today";
    }
    const dueNow = !!wrote || (!!next_at && ms(next_at) <= now.getTime() + 12 * 3_600_000 && r.stage !== "booked");
    out.push({ id: r.id, name: r.name, where: rebook.has(r.id) ? REBOOK : WHERE[r.stage] ?? r.stage, last, steps, last_at, next, next_at, line, say, say_id, say_channel, when, wrote, now: dueNow || (r.stage === "booked" && !!booked && ms(booked) - now.getTime() < DAY) });
  }
  const clients = await newClientRows(now).catch(() => [] as WarmRow[]);
  const sorted = out.filter((w) => !clients.some((c) => c.id === w.id)).sort((a, b) => Number(b.now) - Number(a.now) || ORDER.indexOf(stageOf(a)) - ORDER.indexOf(stageOf(b)) || (ms(a.next_at) || Infinity) - (ms(b.next_at) || Infinity));
  // a new client is the closest thing to money there is: first
  return [...clients, ...sorted];
  function stageOf(w: WarmRow) { if (w.where === REBOOK) return "booked"; return (Object.entries(WHERE).find(([, v]) => v === w.where)?.[0] ?? "paused") as LedgerRow["stage"]; }
}

// ── a new client (30 Nov 2026) ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Adam: "when the deal is signed he doesn't get confused by anything either, that the next thing is just presented and he gets everything he
// needs with links … one button to see and send everything the client needs after they have said yes". The flow is built (lib/client-onboarding:
// review of six parts → their page with details, sign, questions, pay, upload, book). What was missing is the row that says so on Today.
// A deal on hold or lost is not here; it comes back when its status does.
const STEP_SV: Record<string, string> = { details: "fill in their details", sign: "sign the agreement", questions: "answer the questions", pay: "pay the first invoice", upload: "upload their material", book: "book the onboarding call" };
async function newClientRows(now: Date): Promise<WarmRow[]> {
  const { data } = await db.from("client_onboarding")
    .select("account_id,sent_at,details_at,signed_at,uploads_done_at,call_booked_at,invoices,approvals,accounts(name,status,kind,contact_id,portal_token,onboarding_submitted_at)");
  const { stepsFor } = await import("@/lib/client-onboarding");
  const out: WarmRow[] = [];
  for (const r of (data ?? []) as unknown as ({ account_id: string; sent_at: string | null; approvals: Record<string, unknown> | null; accounts: { name: string; status: string | null; kind: string | null; contact_id: string | null; portal_token: string | null; onboarding_submitted_at: string | null } | null } & Record<string, unknown>)[]) {
    const a = r.accounts;
    if (!a || ["on_hold", "lost", "churned", "paused", "closed"].includes(String(a.status ?? ""))) continue;
    const steps = stepsFor({ ...(r as never), questions_submitted_at: a.onboarding_submitted_at } as never);
    const left = steps.filter((x) => !x.done);
    if (!left.length) continue;
    const id = a.contact_id ?? r.account_id, href = `/onboarding-flow/${r.account_id}`;
    const approved = Object.keys(r.approvals ?? {}).length;
    if (!r.sent_at) {
      out.push({ id, name: a.name, where: "New client", last: "Said yes", steps: [], last_at: null, next: `Check the six parts (${approved} of 6 done), then send them their page. Everything is on one screen`, next_at: now.toISOString(), now: true, line: "Said yes. Their page has not gone out yet", say: null, when: "Today", href });
      continue;
    }
    const nextStep = left[0];
    const days = (now.getTime() - Date.parse(r.sent_at)) / 86_400_000;
    const late = days >= 3;
    const url = a.portal_token ? `https://hub.yourbrand.example/p/${a.portal_token}` : "";
    const first = a.name.split(/\s+/)[0];
    out.push({
      id, name: a.name, where: "New client", last: `Got their page ${Math.floor(days)} days ago`, steps: [], last_at: r.sent_at,
      next: late ? `Send them this nudge: they still have to ${STEP_SV[nextStep.key]}` : `Nothing for you. They ${STEP_SV[nextStep.key]} on their page`,
      next_at: late ? now.toISOString() : null, now: late,
      line: `Their page: ${steps.length - left.length} of ${steps.length} steps done`,
      say: late && url ? `Hej ${first}! Nästa steg på din sida är kvar, det tar bara några minuter: ${url}` : null,
      when: late ? "Today" : "When they do it", href,
    });
  }
  return out;
}
