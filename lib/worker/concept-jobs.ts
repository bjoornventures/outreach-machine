// The concept builds itself (Adam, 16 Nov 2026: "when we're doing 100K per month I should only show up to the Looms and to
// the sales call"). Tage Vik's concept (site + Blueprint doc + Call 2 sheet) is the model; the /concept skill holds the process.
//
// ⛔ 18 Nov 2026, Adam: "When the call is done, then you start the process." It no longer waits for Call 2 to come close:
//   queueAfterIntroCalls()  the intro call's Fathom recording is in (matched to a prospect by the hourly scan) and there is no
//                           concept yet → "After the intro call: <name>": check Call 2 is booked (send the invite if it was
//                           agreed and isn't in the diary), draft follow-up questions ONLY if Adam asked on the call and they
//                           said yes, then build the whole concept at once, even when Call 2 is two months out (Anders Sandberg).
//   queueConceptBuilds()    40 h before Call 2: no concept yet (missed above) → build it; a concept built while questions
//                           were out (_context/Frågor efter samtal 1.md) → "Update the concept for <name>" with their answers.
//   drainConceptBuilds()    runs ONE order at a time as `claude -p "/concept <name>"` unattended (an hour or more), never
//                           awaited by the hourly tick, so it never blocks the person drain the Loom steps rely on.
import fs from "node:fs";
import path from "node:path";
import { db } from "@/lib/db";
import { runClaude } from "@/lib/claude";
import { requireWorker } from "@/lib/runtime";
import { prospectDir } from "@/lib/prospect-vault";
import type { Account } from "@/lib/tracking-types";

export const CONCEPT_PREFIX = "Build the concept for ";
export const AFTER_CALL_PREFIX = "After the intro call: ";
export const UPDATE_PREFIX = "Update the concept for ";
const PREFIXES = [AFTER_CALL_PREFIX, CONCEPT_PREFIX, UPDATE_PREFIX];
const WINDOW_H = 40;
/** Written by the after-call run when questions went out; its presence means the concept waits for their answers. */
export const QUESTIONS_FILE = "Frågor efter samtal 1.md";

type Row = Pick<Account, "id" | "name" | "company" | "kind"> & { vault_folder?: string | null; contact_id: string | null; next_call_at: string | null };

/** Already built (by hand, like Tage, or by an earlier run): the folder says so. */
function hasConcept(a: Row): boolean {
  try { return fs.existsSync(path.join(prospectDir(a), "_context", "Concept.md")); } catch { return false; }
}

function hasQuestionsOut(a: Row): boolean {
  try { return fs.existsSync(path.join(prospectDir(a), "_context", QUESTIONS_FILE)); } catch { return false; }
}

async function hasOrder(accountId: string, prefix: string, sinceDays: number, now: number): Promise<boolean> {
  const since = new Date(now - sinceDays * 86400_000).toISOString();
  const { data } = await db.from("work_orders").select("id").eq("account_id", accountId).ilike("title", `${prefix}%`).gte("created_at", since).limit(1);
  return !!data?.length;
}

async function insertOrder(a: Pick<Row, "id" | "name" | "contact_id">, prefix: string, label: string, extra: Record<string, unknown> = {}) {
  const { error } = await db.from("work_orders").insert({
    contact_id: a.contact_id, account_id: a.id, title: `${prefix}${a.name}`,
    steps: [{ label, done: false, ...extra }], status: "running", needs: "worker",
  });
  if (error) throw new Error(error.message);
}

/** Statuses a prospect can hold right after the intro: the calendar sync may already have moved them on. */
const AFTER_INTRO: string[] = ["call_booked", "discovery_done", "sales_call_booked"];

export async function queueAfterIntroCalls(now = Date.now()): Promise<string[]> {
  requireWorker("after-call runs");
  const since = new Date(now - 3 * 86400_000).toISOString();
  const { data: meetings, error } = await db.from("meetings").select("id,account_id,vault_path,meeting_date,fathom_url")
    .not("account_id", "is", null).gte("meeting_date", since).lte("meeting_date", new Date(now).toISOString());
  if (error) throw new Error(error.message);
  const queued: string[] = [];
  for (const m of (meetings ?? []) as { id: string; account_id: string; vault_path: string; meeting_date: string; fathom_url: string | null }[]) {
    const { data: acc } = await db.from("accounts").select("id,name,company,kind,vault_folder,contact_id,next_call_at,status")
      .eq("id", m.account_id).maybeSingle();
    const a = acc as (Row & { status: string }) | null;
    if (!a || a.kind !== "prospect" || !AFTER_INTRO.includes(a.status)) continue;
    if (hasConcept(a)) continue; // a concept already exists: this recording is a later call, not the intro
    if (await hasOrder(a.id, AFTER_CALL_PREFIX, 60, now) || await hasOrder(a.id, CONCEPT_PREFIX, 21, now)) continue;
    await insertOrder(a, AFTER_CALL_PREFIX, "Call 2 booked? · questions only if agreed on the call · build the concept (/concept)",
      { meeting: m.vault_path, fathom: m.fathom_url, held: m.meeting_date });
    queued.push(a.name);
  }
  return queued;
}

/**
 * The recap the same day as Call 2 (25 Nov 2026: Mattias Moss's was written by hand the day after; the loop's backlog since 23 Nov). A call
 * with a prospect that is not their first (an earlier recording, or a "Koncept" title) is in, Fathom's summary is on it, and nothing has gone
 * to them since → the reply writer is asked for the recap words (lib/talk askNow). A booked call or an open deal is his alone in the writer,
 * so the words wait on Today, ready, and never go out by themselves. Only calls from the last 36 h: an older one was handled by hand.
 */
export async function queueCallRecaps(now = Date.now(), dry = false): Promise<string[]> {
  requireWorker("call recaps");
  const since = new Date(now - 36 * 3600_000).toISOString();
  const { data: meetings, error } = await db.from("meetings").select("id,account_id,title,meeting_date,summary")
    .not("account_id", "is", null).not("summary", "is", null).gte("meeting_date", since).lte("meeting_date", new Date(now).toISOString());
  if (error) throw new Error(error.message);
  const queued: string[] = [];
  for (const m of (meetings ?? []) as { id: string; account_id: string; title: string | null; meeting_date: string; summary: string }[]) {
    if (!m.summary.trim()) continue;
    const { data: acc } = await db.from("accounts").select("id,name,kind,contact_id").eq("id", m.account_id).maybeSingle();
    const a = acc as { id: string; name: string; kind: string; contact_id: string | null } | null;
    if (!a?.contact_id || a.kind !== "prospect") continue;
    const { count: earlier } = await db.from("meetings").select("id", { count: "exact", head: true }).eq("account_id", a.id).lt("meeting_date", m.meeting_date);
    if (!earlier && !/koncept|concept/i.test(m.title ?? "")) continue; // the intro call: the after-call run handles it
    const { data: asked } = await db.from("work_orders").select("id").eq("contact_id", a.contact_id).ilike("blocked_reason", `%recap ${m.id}%`).limit(1);
    if (asked?.length) continue;
    const { data: sent } = await db.from("messages").select("id").eq("contact_id", a.contact_id).eq("direction", "outbound").eq("status", "sent").gt("occurred_at", m.meeting_date).limit(1);
    if (sent?.length) continue; // he already wrote to them after the call
    if (dry) { queued.push(a.name); continue; }
    const held = new Date(m.meeting_date).toLocaleString("sv-SE", { timeZone: "Asia/Makassar" }).slice(0, 16);
    const { askNow } = await import("@/lib/talk");
    await askNow(a.contact_id, [
      `[machine] recap ${m.id}`,
      `Adam had a call with them (${m.title ?? "Call 2"}) on ${held} Bali. Write the SAME-DAY recap email to everyone who was on the call: thanks in one line, what they said they want in their words, what was agreed, the next step with its day, one ask. No price and no terms that were not said on the call. Fathom's summary of the call:`,
      m.summary.trim().slice(0, 900),
    ].join("\n"));
    queued.push(a.name);
  }
  return queued;
}

export async function queueConceptBuilds(now = Date.now()): Promise<string[]> {
  requireWorker("concept builds");
  const until = new Date(now + WINDOW_H * 3600_000).toISOString();
  const { data, error } = await db.from("accounts").select("id,name,company,kind,vault_folder,contact_id,next_call_at")
    .eq("kind", "prospect").eq("status", "sales_call_booked").eq("next_call_kind", "sales")
    .gt("next_call_at", new Date(now).toISOString()).lte("next_call_at", until);
  if (error) throw new Error(error.message);
  const queued: string[] = [];
  for (const a of (data ?? []) as Row[]) {
    if (hasConcept(a)) {
      // Built right after Call 1 while their answers were still out: fold the answers in once, before Call 2.
      if (!hasQuestionsOut(a) || await hasOrder(a.id, UPDATE_PREFIX, 21, now)) continue;
      await insertOrder(a, UPDATE_PREFIX, "Fold their answers into the concept, site and Call 2 sheet (/concept update)");
      queued.push(`${a.name} (update)`);
      continue;
    }
    if (await hasOrder(a.id, CONCEPT_PREFIX, 21, now) || await hasOrder(a.id, AFTER_CALL_PREFIX, 21, now)) continue;
    await insertOrder(a, CONCEPT_PREFIX, "Research, Blueprint doc, concept site and the Call 2 sheet (/concept)");
    queued.push(a.name);
  }
  return queued;
}

let busy = false;
type Step = { label: string; done?: boolean; started_at?: string; result?: string; meeting?: string; fathom?: string | null; held?: string };

export async function drainConceptBuilds(): Promise<{ ran: string | null; error?: string }> {
  requireWorker("concept builds");
  if (busy) return { ran: null };
  const { data } = await db.from("work_orders").select("id,title,account_id,steps")
    .or(PREFIXES.map((p) => `title.ilike.${p.replace(/[:,]/g, "_")}*`).join(","))
    .eq("status", "running").eq("needs", "worker").order("created_at", { ascending: true }).limit(1);
  const order = ((data ?? []) as { id: string; title: string; account_id: string; steps: Step[] }[])[0];
  if (!order) return { ran: null };
  busy = true;
  const step = order.steps[0] ?? { label: "concept" };
  try {
    if ((step as Step).started_at) throw new Error("An earlier run of this build stopped half-way (the worker restarted). Run /concept in a chat to finish it.");
    await db.from("work_orders").update({ steps: [{ ...step, started_at: new Date().toISOString() }], updated_at: new Date().toISOString() }).eq("id", order.id);
    const prefix = PREFIXES.find((p) => order.title.startsWith(p)) ?? CONCEPT_PREFIX;
    const name = order.title.slice(prefix.length);
    const s0 = step as Step;
    const why = prefix === AFTER_CALL_PREFIX
      ? [
          `Started by the machine right after the intro call (recording: ${s0.meeting ?? "see the Fathom notes"}${s0.fathom ? `, ${s0.fathom}` : ""}).`,
          'Run the skill\'s "After Call 1" section FIRST (Call 2 booked? questions only if Adam asked and they said yes), then build the whole concept.',
          "The only things that may reach the prospect are the ones that section allows: the Call 2 invite for the time agreed on the call. Questions are a Gmail DRAFT, never sent.",
        ]
      : prefix === UPDATE_PREFIX
        ? ["Started by the machine 40 h before Call 2: the concept was built right after Call 1 while their answers were out. This is an UPDATE: fold in whatever they answered, keep everything Adam changed by hand."]
        : ["Started by the machine: their Call 2 is under 40 hours away and no concept exists yet."];
    const prompt = [
      `/concept ${name}`,
      "",
      ...why,
      "Adam is NOT at the keyboard: run every step of the skill unattended, make each judgement call the way the skill says, never wait for an answer.",
      "Apart from what the After Call 1 section allows, do not message the prospect and do not send anything to anyone. Deploy the site to Vercel as the skill says.",
      "",
      'Last line of your reply, exactly: RESULT: {"site": "<url>", "doc": "<blueprint url>", "sheet": "<vault path>", "open": "<one sentence>"}',
    ].join("\n");
    const text = await runClaude({
      prompt, model: "opus", timeoutMs: 3 * 3600_000, label: "concept",
      allowedTools: ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "Skill", "WebFetch", "WebSearch", "Agent"],
    });
    const m = text.match(/RESULT:\s*(\{.*\})\s*$/m);
    let result = text.trim().split("\n").slice(-1)[0].slice(0, 400);
    if (m) {
      try {
        const r = JSON.parse(m[1]) as { site?: string; doc?: string; sheet?: string; open?: string };
        result = [r.site && `Site ${r.site}`, r.doc && `Doc ${r.doc}`, r.sheet && `Sheet ${r.sheet}`, r.open && `Open: ${r.open}`].filter(Boolean).join(" · ");
      } catch { /* keep the raw line */ }
    }
    const now = new Date().toISOString();
    await db.from("work_orders").update({ status: "done", step_done: 1, steps: [{ ...step, done: true, result }], updated_at: now }).eq("id", order.id);
    return { ran: order.id };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await db.from("work_orders").update({ status: "failed", blocked_reason: msg.slice(0, 500), updated_at: new Date().toISOString() }).eq("id", order.id);
    return { ran: order.id, error: msg };
  } finally {
    busy = false;
  }
}
