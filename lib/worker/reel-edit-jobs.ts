// The content planner's "Edit it" (30 Oct 2026). Adam: "go into that reel and slap the raw footage and it will edit
// for me automatically when I have recorded on Sunday." The card queues a work order; the Mac runs the brand's edit
// skill on the attached raw clip (`claude -p`, the same skills he runs by hand) and leaves the timeline in Resolve for
// him to grade and export. Worker-only: the footage is on the drive, the edit is Resolve on the Mac.
//
// Queue = work_orders, title "Edit reel: <card title>", steps[0] = { label, done, item_id, started_at, result }.

import fs from "node:fs";
import path from "node:path";
import { db } from "@/lib/db";
import { runClaude } from "@/lib/claude";
import { requireWorker } from "@/lib/runtime";
import type { ContentItem } from "@/lib/content-plan-kinds";

const DRIVE = "/Volumes/ADAM BJOORN";
const ADAM = "beae461d-cfdb-4869-a280-b2b45f0eed09";
const BV = "a288ee7b-6883-429a-8428-c28b70963a4f";
const CLIENTB = "dc012f53-c07b-44f6-893d-b45d5a8c2aa3";

/** Where each brand's raw recordings land (scripts/sd_import.py). Bjoorn Ventures is Adam on camera too. */
const FOOTAGE_ROOT: Record<string, string> = {
  [ADAM]: `${DRIVE}/FOOTAGE/LIBRARY/TALKING-HEAD`,
  [BV]: `${DRIVE}/FOOTAGE/LIBRARY/TALKING-HEAD`,
  [CLIENTB]: `${DRIVE}/CLIENTB/Clientb Business/1 DUMP`,
};

/** The skill that edits a reel for each brand. A brand without one gets no "Edit it" button. */
export const EDIT_SKILL: Record<string, { skill: string; what: string }> = {
  [ADAM]: { skill: "/reel-edit", what: "Adam's personal-brand 4:3 reel in Resolve (the D look)" },
  [BV]: { skill: "/brand-reel", what: "the Bjoorn Ventures 9:16 brand reel (headless render)" },
};

export const ORDER_PREFIX = "Edit reel: ";
const VIDEO = /\.(mov|mp4|mxf|mts|m4v)$/i;

export interface Footage { path: string; name: string; folder: string; size: number; mtime: string }

/** The newest clips in the brand's footage folder: the last 6 shoot folders, newest file first. */
export function listFootage(accountId: string, max = 60): { root: string; files: Footage[]; error?: string } {
  requireWorker("reading the footage drive");
  const root = FOOTAGE_ROOT[accountId] ?? FOOTAGE_ROOT[ADAM];
  if (!fs.existsSync(DRIVE)) return { root, files: [], error: "The ADAM BJOORN drive is not plugged in." };
  if (!fs.existsSync(root)) return { root, files: [], error: `No footage folder at ${root}.` };
  const stat = (p: string) => { try { return fs.statSync(p); } catch { return null; } };
  const entries = fs.readdirSync(root).filter((n) => !n.startsWith(".")).map((n) => ({ n, p: path.join(root, n), s: stat(path.join(root, n)) }));
  const files: Footage[] = [];
  const push = (p: string, folder: string) => {
    const s = stat(p);
    if (s?.isFile()) files.push({ path: p, name: path.basename(p), folder, size: s.size, mtime: s.mtime.toISOString() });
  };
  for (const e of entries) if (e.s?.isFile() && VIDEO.test(e.n)) push(e.p, "");
  const dirs = entries.filter((e) => e.s?.isDirectory()).sort((a, b) => (b.s!.mtimeMs - a.s!.mtimeMs)).slice(0, 6);
  for (const d of dirs) {
    for (const n of fs.readdirSync(d.p)) if (!n.startsWith(".") && VIDEO.test(n)) push(path.join(d.p, n), d.n);
  }
  files.sort((a, b) => b.mtime.localeCompare(a.mtime));
  return { root, files: files.slice(0, max) };
}

export interface EditJob { order_id: string; status: "queued" | "editing" | "done" | "failed"; at: string; message: string | null }

/** The latest edit job per card, for the planner. */
export async function editJobs(): Promise<Record<string, EditJob>> {
  const { data } = await db.from("work_orders").select("id,status,steps,blocked_reason,updated_at")
    .ilike("title", `${ORDER_PREFIX}%`).order("created_at", { ascending: false }).limit(200);
  const out: Record<string, EditJob> = {};
  for (const o of (data ?? []) as { id: string; status: string; steps: Step[]; blocked_reason: string | null; updated_at: string }[]) {
    const s = o.steps?.[0];
    if (!s?.item_id || out[s.item_id]) continue;
    out[s.item_id] = {
      order_id: o.id, at: o.updated_at,
      status: o.status === "done" ? "done" : o.status === "failed" ? "failed" : s.started_at ? "editing" : "queued",
      message: o.status === "failed" ? o.blocked_reason : s.result ?? null,
    };
  }
  return out;
}

type Step = { label: string; done: boolean; item_id?: string; file?: string; started_at?: string; result?: string };

/** Queue the edit. Returns the order id; the Mac starts it at once when it is the one asking. */
export async function queueEdit(item: ContentItem): Promise<string> {
  const file = firstFile(item.raw_files);
  if (!file) throw new Error("Attach the raw footage first.");
  if (!EDIT_SKILL[item.account_id]) throw new Error("This brand has no automatic reel edit yet.");
  const { data: open } = await db.from("work_orders").select("id,steps").ilike("title", `${ORDER_PREFIX}%`).eq("status", "running");
  if (((open ?? []) as { steps: Step[] }[]).some((o) => o.steps?.[0]?.item_id === item.id)) throw new Error("This reel is already being edited.");
  const { data, error } = await db.from("work_orders").insert({
    account_id: item.account_id, title: `${ORDER_PREFIX}${item.title || "reel"}`, status: "running", needs: "worker",
    steps: [{ label: "Cut, captions, B-roll, music, timeline in Resolve", done: false, item_id: item.id, file }],
  }).select("id").single();
  if (error) throw new Error(error.message);
  await db.from("content_items").update({ stage: "edit", updated_at: new Date().toISOString() }).eq("id", item.id);
  return data.id as string;
}

export function firstFile(raw: string | null): string | null {
  return (raw ?? "").split("\n").map((l) => l.trim()).find((l) => l.startsWith("/") && VIDEO.test(l)) ?? null;
}

let busy = false;

/** Run the oldest queued edit, one at a time (each is a long Resolve session). Called by the hourly tick and at once on queue. */
export async function drainReelEdits(): Promise<{ ran: string | null; error?: string }> {
  requireWorker("reel edits");
  if (busy) return { ran: null };
  const { data } = await db.from("work_orders").select("id,account_id,steps").ilike("title", `${ORDER_PREFIX}%`)
    .eq("status", "running").eq("needs", "worker").order("created_at", { ascending: true }).limit(1);
  const order = ((data ?? []) as { id: string; account_id: string; steps: Step[] }[])[0];
  if (!order) return { ran: null };
  busy = true;
  const step = order.steps[0];
  try {
    await db.from("work_orders").update({ steps: [{ ...step, started_at: new Date().toISOString() }], updated_at: new Date().toISOString() }).eq("id", order.id);
    const { data: row } = await db.from("content_items").select("*").eq("id", step.item_id!).maybeSingle();
    const item = row as ContentItem | null;
    if (!item) throw new Error("The card was deleted.");
    if (!step.file || !fs.existsSync(step.file)) throw new Error(`Raw file not found: ${step.file} (is the drive plugged in?)`);
    const skill = EDIT_SKILL[order.account_id];
    if (!skill) throw new Error("This brand has no automatic reel edit.");

    const prompt = [
      `${skill.skill} ${step.file}`,
      "",
      `This was started from the content planner card "${item.title}" (${skill.what}). Adam is NOT at the keyboard:`,
      "run the whole skill unattended, make every judgement call yourself the way the skill says, never wait for an answer.",
      "Stop where the skill hands over to Adam (timeline built, Resolve open for his review, or the render done for a headless brand).",
      "Never export from Resolve, never switch the Resolve project he has open unless the skill says it is safe, never touch his own timelines.",
      item.text_hook ? `Text hook he planned: ${item.text_hook}` : "",
      item.verbal_hook ? `Verbal hook: ${item.verbal_hook}` : "",
      item.script ? `The script he recorded from:\n${item.script}` : "",
      "",
      'Last line of your reply, exactly: RESULT: {"timeline": "<timeline or file name>", "where": "<Resolve project or output path>", "note": "<one sentence for Adam: what is left (grade, export)>"}',
    ].filter((l) => l !== "").join("\n");

    const text = await runClaude({
      prompt, model: "opus", timeoutMs: 3 * 3600_000,
      allowedTools: ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "Skill", "mcp__davinci-resolve"],
    });
    const m = text.match(/RESULT:\s*(\{.*\})\s*$/m);
    let result = text.trim().split("\n").slice(-1)[0].slice(0, 400);
    if (m) {
      try {
        const r = JSON.parse(m[1]) as { timeline?: string; where?: string; note?: string };
        result = [r.timeline && `${r.timeline}`, r.where && `in ${r.where}`].filter(Boolean).join(" ") + (r.note ? `. ${r.note}` : "");
      } catch { /* keep the raw line */ }
    }
    const now = new Date().toISOString();
    await db.from("work_orders").update({ status: "done", step_done: 1, steps: [{ ...step, started_at: step.started_at ?? now, done: true, result }], updated_at: now }).eq("id", order.id);
    // His part is left: grade and export. Due today, the timeline noted on the card.
    const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    await db.from("content_items").update({
      due_date: today, updated_at: now,
      notes: [`Auto-edited ${today}: ${result}`, item.notes].filter(Boolean).join("\n\n"),
    }).eq("id", item.id);
    return { ran: order.id };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await db.from("work_orders").update({ status: "failed", blocked_reason: msg.slice(0, 500), updated_at: new Date().toISOString() }).eq("id", order.id);
    return { ran: order.id, error: msg };
  } finally {
    busy = false;
  }
}
