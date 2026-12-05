// The Mac worker's jobs on people: the ones the hosted hub can only queue.
//
//   "Next move for <name>"            → read the whole record, draft the next message, save it as a
//                                        draft on the timeline (Copy / Mark sent in the UI).
//   "Clean the pasted <channel> thread" → the deterministic parser gave up on most lines; Claude
//                                        turns the raw paste into message rows instead.
//   "Prepare value for <name>"          → the Dream 100 overnight job (lib/worker/value-jobs.ts):
//                                        clip from their YouTube, Loom outline, first message.
//
// Both run through `claude -p` on the subscription (lib/claude.ts), so this file is worker-only.

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { supabaseAdmin as db } from "@/lib/supabase";
import { runClaude, extractJson, JSON_CONTRACT } from "@/lib/claude";
import { requireWorker, vaultPath } from "@/lib/runtime";
import { getPerson, updateValuePlan, type PersonDetail } from "@/lib/people";
import { getPersonTimeline, channelLabel, type TimelineItem } from "@/lib/person-timeline";
import { CHECKS } from "@/lib/qualification";

const run = promisify(execFile);

type Order = { id: string; title: string; contact_id: string; account_id: string | null; steps: { label: string; done?: boolean }[]; blocked_reason: string | null; created_at: string };

export interface DrainResult { picked: number; done: string[]; failed: { id: string; title: string; error: string }[] }

// One drain at a time in this process: the orders carry no claim, and the 5-minute value tick
// (/api/cron/value), the hourly tick and a Mac-side POST can all call this; two would cut the same clip twice.
let draining = false;

export async function drainPersonWorkOrders(limit = 5): Promise<DrainResult> {
  requireWorker("person work orders");
  void drainStepOrders().catch(() => {});
  if (draining) return { picked: 0, done: [], failed: [] };
  draining = true;
  try { return await drain(limit); } finally { draining = false; }
}

const ORDER_TITLES = /^(Next move for|Clean the pasted|Prepare value for|Recut clip for|Rewrite words for|Cut more reels for|Prep the call for|Make carousel for) /;

let drainingSteps = false;
/**
 * The steps after a Loom is pasted, on their own lane: he has recorded and is waiting to send, so they never queue behind clips that take 20 minutes (5 Nov 2026: "I don't have to record the Loom,
 * give you the link, and wait a long time"). Started by the Looms tab the moment the link is saved (/api/local/steps) and by every tick.
 */
export async function drainStepOrders(): Promise<DrainResult> {
  requireWorker("page steps");
  const res: DrainResult = { picked: 0, done: [], failed: [] };
  if (drainingSteps) return res;
  drainingSteps = true;
  const taken = new Set<string>();
  try {
    for (;;) {
      const { data, error } = await db.from("work_orders")
        .select("id,title,contact_id,account_id,steps,blocked_reason,created_at")
        .eq("needs", "worker").eq("status", "running").ilike("title", "Write steps for %").not("contact_id", "is", null)
        .order("created_at", { ascending: true }).limit(10);
      if (error) throw new Error(error.message);
      const orders = ((data ?? []) as Order[]).filter((o) => !taken.has(o.id));
      if (!orders.length) return res;
      for (const o of orders) taken.add(o.id);
      res.picked += orders.length;
      await Promise.all(orders.map((o) => runOrder(o, res)));
    }
  } finally { drainingSteps = false; }
}
/** Clips at once. A clip is about 9 minutes, and most of that waits on Claude and YouTube: two side by side left 40 to 56% of the memory free (3 Nov 2026). */
const RUNNERS = Math.max(1, Number(process.env.CLIP_RUNNERS ?? 3));
/** What he is waiting for goes first: a new person's clip can wait for his rewrite or a yes (3 Nov 2026: 17 of the night's 22 clip jobs were redos put ahead of new people). */
const newPerson = (title: string) => /^Prepare value for /.test(title);
/** A clip takes up to 0.8 GB and nobody is watching at night (4 Nov 2026: 4.8 GB left). Under this no new clip starts; words and notes still run, and a later tick carries on. */
const MIN_FREE_GB = 6;
const CLIP_JOB = /^(Prepare value for|Recut clip for|Cut more reels for) /;
function diskLow(): boolean {
  try { const d = fs.statfsSync("/System/Volumes/Data"); return (d.bavail * d.bsize) / 1e9 < MIN_FREE_GB; } catch { return false; }
}

/** The extra runners only start with room to spare, and never while Resolve exports: his video comes first, and it takes most of the memory. */
async function roomForAnother(): Promise<boolean> {
  try {
    const { stdout } = await run("memory_pressure", []);
    const free = Number(stdout.match(/free percentage: (\d+)%/)?.[1] ?? 0);
    const { stdout: ps } = await run("ps", ["-axo", "command"], { maxBuffer: 8_000_000 });
    return free >= 25 && !ps.includes("resolve/render_chunks.py");
  } catch { return false; }
}

/** A clip takes ~9 min, a carousel with Apify photos ~15; nothing honest takes 45. */
const JOB_LIMIT_MIN = 45;

async function drain(limit: number): Promise<DrainResult> {
  const res: DrainResult = { picked: 0, done: [], failed: [] };
  const taken = new Set<string>();
  // asked afresh each time, so what he queues now is next, not behind everything picked up earlier
  const next = async (): Promise<Order | null> => {
    if (taken.size >= limit) return null;
    const { data, error } = await db.from("work_orders")
      .select("id,title,contact_id,account_id,steps,blocked_reason,created_at")
      .eq("needs", "worker").eq("status", "running").not("contact_id", "is", null)
      .order("created_at", { ascending: true }).limit(80);
    if (error) throw new Error(error.message);
    // T60 (5 Dec 2026): Swedes say yes 25 of 76, English 9 of 224, yet this week's first messages were 65 English and 12 Swedish, and on
    // 5 Dec nine right Swedes sat 0.3-3.6 days behind the clip queue. A new Swede's gift now goes before a new English person's.
    const svIds = new Set<string>();
    const ids = [...new Set(((data ?? []) as Order[]).map((x) => x.contact_id))];
    if (ids.length) {
      const { data: sv } = await db.from("contacts").select("id").in("id", ids).eq("market", "sv");
      for (const r of (sv ?? []) as { id: string }[]) svIds.add(r.id);
    }
    // (asked before the filter below: no await may sit between the read of taken and taken.add)
    const low = diskLow();
    const orders = ((data ?? []) as Order[]).filter((o) => ORDER_TITLES.test(o.title) && !taken.has(o.id) && !(low && CLIP_JOB.test(o.title)));
    // 30 Nov 2026: everything not a new person went first, so the carousel round for silent people (T29, ~100 cards) and recuts held 20 new
    // people's gifts 3 h (feedback_new_people_before_redos). Order now: his quick words/notes, then new people (a clip or a first carousel),
    // then redos and follow-up gifts with what is left.
    const rank = (x: Order) => (/^(Next move for|Clean the pasted|Rewrite words for|Prep the call for) /.test(x.title) ? 0
      : newPerson(x.title) || (/^Make carousel for /.test(x.title) && x.blocked_reason !== "followup") ? (svIds.has(x.contact_id) ? 1 : 1.5) : 2);
    const o = [...orders].sort((a, b) => rank(a) - rank(b))[0] ?? null;
    if (o) taken.add(o.id);   // no await between the read of taken and this line: two runners can't get the same order
    return o;
  };
  let firstDone = false;
  const runner = async (n: number) => {
    for (;;) {
      while (n > 0 && !(await roomForAnother())) {
        if (firstDone) return;
        await new Promise((r) => setTimeout(r, 60_000));
      }
      const o = await next();
      if (!o) return;
      res.picked++;
      // 3 Dec 2026: a job that hung with no process under it (Linus Lindqvist Shaw, Linus Thorn) kept this drain "running" for hours, and the
      // 5 new T48 people's "Prepare value" orders sat untouched behind it. A job past its limit is let go: the drain moves on, the order
      // stays running, and the health check "stuck-" names it.
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([runOrder(o, res), new Promise<void>((r) => { timer = setTimeout(() => { console.log(`[drain] ${o.title}: past ${JOB_LIMIT_MIN} min, moving on`); r(); }, JOB_LIMIT_MIN * 60_000); })]);
      clearTimeout(timer);
    }
  };
  await Promise.all(Array.from({ length: RUNNERS }, (_, n) => runner(n).finally(() => { if (n === 0) firstDone = true; })));
  return res;
}

/** Failures that say nothing about the person: try the order again on a later tick. */
// 13 Nov 2026: right after the Mac restarted, every claude -p for three minutes got "403 Attention Required! | Cloudflare" and three clips failed for good
const TRANSIENT = /Failed to load chunk|session limit|hit your .*limit|usage limit|rate limit|ECONNRESET|socket hang up|Attention Required|Cloudflare/i;

async function runOrder(o: Order, res: DrainResult): Promise<void> {
  try {
    if (/^Next move for /.test(o.title)) await nextMoveJob(o);
    else if (/^Clean the pasted /.test(o.title)) await cleanPasteJob(o);
    else if (/^Prepare value for /.test(o.title)) {
      const { prepareValue, youtubeBlocked } = await import("@/lib/worker/value-jobs");
      if (youtubeBlocked()) return;   // the order stays running; a tick after the pause picks it up
      // Send today's No video tab: Adam picked the video to cut from
      const video = o.blocked_reason?.startsWith("video ") ? o.blocked_reason.slice(6) : undefined;
      const plan = await prepareValue(o.contact_id, { force: o.blocked_reason === "force" || !!video, video });
      if (plan.status === "failed") throw new Error(plan.error ?? "prepare value failed");
      if (plan.status === "queued" && !plan.contact_needed) return;   // YouTube blocked mid-way: same, try again later
      // held for contact info: this order is done; Adam's save on Send today queues a new one
    }
    else if (/^Recut clip for /.test(o.title)) {
      const { recutClip, youtubeBlocked } = await import("@/lib/worker/value-jobs");
      if (youtubeBlocked()) return;
      await recutClip(o.contact_id, undefined, { keepPlan: o.blocked_reason === "keep", hook: o.blocked_reason === "hook" });
    }
    else if (/^Cut more reels for /.test(o.title)) {
      const { cutMoreReels, youtubeBlocked } = await import("@/lib/worker/value-jobs");
      if (youtubeBlocked()) return;
      if (!(await cutMoreReels(o.contact_id))) return;   // YouTube blocked mid-way: the order stays
    }
    else if (/^Make carousel for /.test(o.title)) {
      // the carousel gift for someone with no video (lib/worker/carousel-jobs.ts). Claude's limit (the weekly one lasts hours) keeps the order waiting, without using up its tries
      const { makeCarousel } = await import("@/lib/worker/carousel-jobs");
      // blocked_reason "followup": the carousel round for someone who had the video and never answered (carouselRoundTick); made → the round is added
      const followup = o.blocked_reason === "followup";
      try {
        const r = await makeCarousel(o.contact_id, (l) => console.log(`[carousel ${o.contact_id.slice(0, 8)}] ${l}`), { followup });
        if (followup && r.made) { const { addCarouselRound, addLoomCarousel } = await import("@/lib/worker/carousel-jobs"); if (!(await addCarouselRound(o.contact_id))) await addLoomCarousel(o.contact_id); }
      }
      catch (e) { if (/capped|usage limit|hit your .*limit|session limit|rate limit/i.test(e instanceof Error ? e.message : String(e))) return; throw e; }
    }
    else if (/^Rewrite words for /.test(o.title)) {
      const { rewriteWords } = await import("@/lib/worker/value-jobs");
      await rewriteWords(o.contact_id, { relang: o.blocked_reason === "relang" });
    }
    else if (/^Prep the call for /.test(o.title)) {
      // booked on Cal.com (lib/press-sync.ts promoteBooking): the discovery sheet is ready before he dials
      if (!o.account_id) throw new Error("no account on the order");
      const { runCallPrep } = await import("@/lib/call-prep-run");
      await runCallPrep(o.account_id);
    }
    else if (/^Write steps for /.test(o.title)) {
      const { writePageSteps } = await import("@/lib/worker/steps-jobs");
      if (!(await writePageSteps(o.contact_id, { orderCreatedAt: o.created_at, force: o.blocked_reason === "force" }))) return;   // Loom is still writing the transcript: the order stays
    }
    else return;   // another worker's job (e.g. "Brand kit intake for …"): leave it running for its own drain
    await db.from("work_orders").update({
      status: "done", step_done: o.steps.length, steps: o.steps.map((s) => ({ ...s, done: true })), updated_at: new Date().toISOString(),
    }).eq("id", o.id);
    res.done.push(o.id);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // a failure that isn't about the person stays in the queue for the next tick: a build swapping .next under the worker ("Failed to load chunk"),
    // or Claude's usage limit. 9 Nov 2026: Tage Vik's and Robin Sandberg's notes stayed on the 30 Oct script because their rewrite at the yes
    // died of exactly these two and nothing tried again. Six tries, then it fails like any other job.
    const tries = Number((o.steps?.[0] as { tries?: number } | undefined)?.tries ?? 0);
    if (TRANSIENT.test(msg) && tries < 6) {
      await db.from("work_orders").update({ steps: o.steps.map((x, i) => (i === 0 ? { ...x, tries: tries + 1 } : x)), updated_at: new Date().toISOString() }).eq("id", o.id);
      res.failed.push({ id: o.id, title: o.title, error: `${msg} (will try again, ${tries + 1}/6)` });
      return;
    }
    await db.from("work_orders").update({ status: "failed", blocked_reason: msg.slice(0, 500), updated_at: new Date().toISOString() }).eq("id", o.id);
    // the job can die before it starts (a build swapping .next under the worker): the Looms tab must not say "writing" for ever with Send locked
    if (/^Write steps for /.test(o.title)) { try { await updateValuePlan(o.contact_id, { steps_status: "failed", steps_error: msg.slice(0, 300) }); } catch { /* the order says it */ } }
    res.failed.push({ id: o.id, title: o.title, error: msg });
  }
}

export function readVaultDoc(rel: string, max = 14_000): string {
  try { return fs.readFileSync(path.join(vaultPath(), rel), "utf8").slice(0, max); } catch { return ""; }
}

export function describePerson(p: PersonDetail): string {
  const lines = [
    `Name: ${p.full_name ?? "unknown"}`,
    p.title || p.company ? `Role: ${[p.title, p.company].filter(Boolean).join(" at ")}` : null,
    p.headline ? `Headline: ${p.headline}` : null,
    `Relationship to Adam: ${p.relationship}${p.dream100 ? " (Dream 100)" : ""}`,
    p.account ? `Engagement: ${p.account.kind}, status ${p.account.status}` : "Engagement: none yet (no call booked)",
    p.met_where || p.met_at ? `Met: ${[p.met_where, p.met_at].filter(Boolean).join(", ")}` : null,
    p.location || p.country ? `Location: ${[p.location, p.country].filter(Boolean).join(", ")}` : null,
    p.tags.length ? `Tags: ${p.tags.join(", ")}` : null,
    p.notes ? `Standing notes:\n${p.notes}` : null,
    p.fit.answered ? `Fit checklist: ${p.fit.score}/100 (${p.fit.tier})${p.fit.gateFailed.length ? `, gate failed: ${p.fit.gateFailed.map((k) => CHECKS.find((c) => c.key === k)?.label).join(", ")}` : ""}` : null,
    p.pending_touches.length ? `Scheduled next: ${p.pending_touches.map((t) => `${t.label}${t.due_at ? ` (${t.due_at.slice(0, 10)})` : ""}`).join("; ")}` : null,
  ];
  return lines.filter(Boolean).join("\n");
}

export function describeTimeline(items: TimelineItem[]): string {
  return items.slice(0, 40).reverse().map((i) => {
    const who = i.direction === "outbound" ? "Adam" : i.direction === "inbound" ? "Them" : i.kind === "note" ? "Adam's note" : i.kind;
    return `[${i.at.slice(0, 16).replace("T", " ")}] ${who} · ${i.title}${i.body ? `\n${i.body.slice(0, 1200)}` : ""}`;
  }).join("\n\n");
}

async function nextMoveJob(o: Order): Promise<void> {
  const person = await getPerson(o.contact_id);
  if (!person) throw new Error("person no longer exists");
  const timeline = await getPersonTimeline(o.contact_id, { limit: 60 });
  const lastMsg = timeline.find((i) => (i.kind === "message" || i.kind === "email") && i.status !== "draft");
  const channel = lastMsg?.channel && lastMsg.channel !== "note" ? lastMsg.channel : person.whatsapp ? "whatsapp" : person.linkedin_url ? "linkedin_dm" : person.email ? "email" : "linkedin_dm";
  const swedish = /[åäö]/i.test(timeline.map((i) => i.body ?? "").join(" ").slice(0, 4000)) || person.country === "SE";
  const salesKb = readVaultDoc("Adam/Knowledge Base/Sales.md");
  const outreachKb = readVaultDoc("Adam/Knowledge Base/Outreach.md", 8_000);

  const prompt = `You are drafting the next message Adam Bjöörn sends to one person. Adam runs Bjoorn Ventures, a personal-brand and content agency (short-form video, LinkedIn, YouTube) for founders and coaches. He is the one writing; you draft, he sends.

THE PERSON
${describePerson(person)}

THE RECORD, oldest first (what was actually said and done)
${describeTimeline(timeline) || "(nothing yet — this is a first message)"}

${o.blocked_reason ? `ADAM'S HINT FOR THIS ONE\n${o.blocked_reason}\n\n` : ""}HOW ADAM SELLS (his own notes)
${salesKb || "(not available)"}

HOW ADAM REACHES OUT (his own notes)
${outreachKb || "(not available)"}

RULES
- Channel: ${channelLabel(channel)}. Write for that channel: a DM is 1–4 short sentences; an email gets a subject and 3–6 short lines.
- Language: ${swedish ? "Swedish, the way the thread is written" : "English"}. Simple words, short sentences, no jargon.
- Pick up exactly where the record leaves off. Reference the last thing they said or did. Never repeat something Adam already sent.
- One clear next step at the end, usually one question. Never two asks.
- Casual and human. No "I hope this finds you well", no "not a pitch", no bullet lists, no exclamation marks in a row, no dashes used as punctuation.
- If they went quiet, do not guilt them; give them something useful or specific, then the question.
- If a gate on the fit checklist failed, say so in "why" and make the message a graceful close or a referral, not a pitch.

Return a JSON object: { "channel": "${channel}", "subject": string | null, "body": string, "why": string (one sentence on the stage and the choice) }.${JSON_CONTRACT}`;

  const out = await runClaude({ prompt, noMcp: true, timeoutMs: 180_000 });
  const parsed = extractJson(out) as { channel?: string; subject?: string | null; body?: string; why?: string } | null;
  if (!parsed?.body?.trim()) throw new Error("the draft came back empty");
  const { error } = await db.from("messages").insert({
    contact_id: o.contact_id, channel: parsed.channel || channel, direction: "outbound", status: "draft", source: "worker",
    subject: parsed.subject ?? null, body: parsed.body.trim(), occurred_at: new Date().toISOString(),
  });
  if (error) throw new Error(error.message);
  if (parsed.why) {
    await db.from("work_orders").update({ blocked_reason: parsed.why.slice(0, 500) }).eq("id", o.id);
  }
}

async function cleanPasteJob(o: Order): Promise<void> {
  const person = await getPerson(o.contact_id);
  if (!person) throw new Error("person no longer exists");
  const { data } = await db.from("messages").select("id,body").eq("contact_id", o.contact_id).eq("channel", "note").ilike("body", `%work order ${o.id}%`).order("created_at", { ascending: false }).limit(1);
  const note = (data?.[0] as { id: string; body: string } | undefined);
  if (!note) throw new Error("the raw paste note is gone");
  const channel = o.title.match(/pasted (\w+) thread/)?.[1] ?? "whatsapp";
  const raw = note.body.replace(/^[^\n]*\n\n/, "");
  const owner = process.env.OWNER_NAME ?? "Adam Bjöörn";
  const prompt = `Below is a conversation pasted from ${channel === "whatsapp" ? "WhatsApp" : channel}. Split it into messages.
The two people are "${owner}" (Adam, direction "outbound") and "${person.full_name ?? "the contact"}" (direction "inbound").
Keep each message's text exactly as written, merged across its continuation lines. Timestamps: ISO 8601 when the paste gives a date and time, else null. Drop system lines (encryption notices, "missed call", media omitted).

CONVERSATION
${raw.slice(0, 60_000)}

Return a JSON object: { "messages": [ { "at": string | null, "direction": "inbound" | "outbound", "body": string } ] }.${JSON_CONTRACT}`;
  const out = await runClaude({ prompt, noMcp: true, timeoutMs: 180_000 });
  const parsed = extractJson(out) as { messages?: { at?: string | null; direction?: string; body?: string }[] } | null;
  const rows = (parsed?.messages ?? []).filter((m) => m.body?.trim() && (m.direction === "inbound" || m.direction === "outbound"));
  if (!rows.length) throw new Error("no messages came back");
  const ch = channel === "whatsapp" ? "whatsapp" : channel === "linkedin" ? "linkedin_dm" : channel === "instagram" ? "instagram_dm" : channel;
  let inserted = 0;
  for (const m of rows) {
    const { error } = await db.from("messages").insert({
      contact_id: o.contact_id, channel: ch, direction: m.direction, body: m.body!.trim(), source: "paste",
      status: m.direction === "inbound" ? "received" : "sent", occurred_at: m.at && !Number.isNaN(Date.parse(m.at)) ? new Date(m.at).toISOString() : null,
    });
    if (!error) inserted++;
    else if (error.code !== "23505") throw new Error(error.message);
  }
  // the raw note has done its job
  await db.from("messages").delete().eq("id", note.id);
  await db.from("work_orders").update({ blocked_reason: `${inserted} message(s) added by the worker` }).eq("id", o.id);
}
