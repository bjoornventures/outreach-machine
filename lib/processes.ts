// Processes: the whole business as steps, rules and knowledge (30 Oct 2026). Adam: "my entire business in there, all
// the rules, how it's working … add a step and give you more rules … an overview of the entire process and then go
// into the details of the steps … where we can automate everything and where the review steps are."
//
// One process = ordered steps. A step with a `key` is one the machine reads (lib/playbook.ts → the prompts); the rest
// are Adam's rules for Claude. `knowledge` = vault Knowledge Base pages that belong to the process (read on the Mac).

import { db } from "@/lib/db";
import { cleanPatch, type Example, type SeqStep, type Numbers, type Templates } from "@/lib/playbook";

export type Who = "Mac" | "You" | "Mac + you";
export interface ProcessStep {
  id: string; process_id: string; sort: number; key: string | null; title: string; who: Who; review: boolean;
  how: string; instructions: string; examples: Example[]; sequence: SeqStep[]; numbers: Numbers; templates: Templates; updated_at: string;
}
export interface Process { id: string; slug: string; title: string; summary: string; sort: number; knowledge: string[]; updated_at: string }
export interface ProcessCard extends Process { steps: number; mac: number; you: number; review: number }

const WHO: Who[] = ["Mac", "You", "Mac + you"];

export async function listProcesses(): Promise<ProcessCard[]> {
  const { data, error } = await db.from("processes").select("*, process_steps(who, review)").order("sort");
  if (error) throw new Error(error.message);
  return ((data ?? []) as (Process & { process_steps: { who: Who; review: boolean }[] })[]).map(({ process_steps: s, ...p }) => ({
    ...p, knowledge: p.knowledge ?? [], steps: s.length, mac: s.filter((x) => x.who === "Mac").length,
    you: s.filter((x) => x.who !== "Mac").length, review: s.filter((x) => x.review).length,
  }));
}

export async function getProcess(slug: string): Promise<{ process: Process; steps: ProcessStep[] } | null> {
  const { data: p } = await db.from("processes").select("*").eq("slug", slug).maybeSingle();
  if (!p) return null;
  const { data: steps, error } = await db.from("process_steps").select("*").eq("process_id", p.id).order("sort");
  if (error) throw new Error(error.message);
  return { process: { ...(p as Process), knowledge: (p as Process).knowledge ?? [] }, steps: (steps ?? []) as ProcessStep[] };
}

const slugify = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "process";

export async function createProcess(title: string, summary = ""): Promise<Process> {
  const { data: last } = await db.from("processes").select("sort").order("sort", { ascending: false }).limit(1);
  let slug = slugify(title);
  const { data: taken } = await db.from("processes").select("slug").like("slug", `${slug}%`);
  if ((taken ?? []).some((x) => x.slug === slug)) slug = `${slug}-${(taken ?? []).length + 1}`;
  const { data, error } = await db.from("processes").insert({ slug, title: title.slice(0, 120), summary: summary.slice(0, 600), sort: ((last?.[0]?.sort as number) ?? 0) + 1 }).select("*").single();
  if (error) throw new Error(error.message);
  return data as Process;
}

export async function updateProcess(slug: string, patch: { title?: string; summary?: string; knowledge?: string[] }): Promise<Process> {
  const clean: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (typeof patch.title === "string" && patch.title.trim()) clean.title = patch.title.trim().slice(0, 120);
  if (typeof patch.summary === "string") clean.summary = patch.summary.slice(0, 600);
  if (Array.isArray(patch.knowledge)) clean.knowledge = [...new Set(patch.knowledge.filter((k) => typeof k === "string" && /^(Adam|Alessandro)\/Knowledge Base\/.+\.md$/.test(k) && !k.includes("..")))].slice(0, 40);
  const { data, error } = await db.from("processes").update(clean).eq("slug", slug).select("*").single();
  if (error) throw new Error(error.message);
  return data as Process;
}

export async function deleteProcess(slug: string): Promise<void> {
  const got = await getProcess(slug);
  if (!got) return;
  if (got.steps.some((s) => s.key)) throw new Error("This process runs the machine (its steps feed the Mac). It cannot be deleted.");
  const { error } = await db.from("processes").delete().eq("slug", slug);
  if (error) throw new Error(error.message);
}

/** A new step right after `afterId` (or first when null). */
export async function addStep(slug: string, afterId: string | null, title: string, who: Who = "You"): Promise<ProcessStep> {
  const got = await getProcess(slug);
  if (!got) throw new Error("no such process");
  const i = afterId ? got.steps.findIndex((s) => s.id === afterId) : -1;
  const before = i >= 0 ? got.steps[i].sort : (got.steps[0]?.sort ?? 1) - 1;
  const after = got.steps[i + 1]?.sort ?? before + 2;
  const { data, error } = await db.from("process_steps").insert({
    process_id: got.process.id, sort: (before + after) / 2, title: title.slice(0, 120) || "New step", who: WHO.includes(who) ? who : "You",
  }).select("*").single();
  if (error) throw new Error(error.message);
  return data as ProcessStep;
}

export async function updateStep(id: string, patch: Partial<ProcessStep>): Promise<ProcessStep> {
  const clean: Record<string, unknown> = { ...cleanPatch(patch), updated_at: new Date().toISOString() };
  if (typeof patch.title === "string" && patch.title.trim()) clean.title = patch.title.trim().slice(0, 120);
  if (typeof patch.how === "string") clean.how = patch.how.slice(0, 8000);
  if (patch.who && WHO.includes(patch.who)) clean.who = patch.who;
  if (typeof patch.review === "boolean") clean.review = patch.review;
  const { data, error } = await db.from("process_steps").update(clean).eq("id", id).select("*").single();
  if (error) throw new Error(error.message);
  return data as ProcessStep;
}

export async function deleteStep(id: string): Promise<void> {
  const { data } = await db.from("process_steps").select("key").eq("id", id).maybeSingle();
  if (data?.key) throw new Error("This step runs the machine (the Mac reads it). Change its rules instead of deleting it.");
  const { error } = await db.from("process_steps").delete().eq("id", id);
  if (error) throw new Error(error.message);
}

/** One place up or down: swap with the neighbour. */
export async function moveStep(id: string, dir: "up" | "down"): Promise<void> {
  const { data: s } = await db.from("process_steps").select("id,process_id,sort").eq("id", id).maybeSingle();
  if (!s) return;
  const q = db.from("process_steps").select("id,sort").eq("process_id", s.process_id);
  const { data: n } = dir === "up" ? await q.lt("sort", s.sort).order("sort", { ascending: false }).limit(1) : await q.gt("sort", s.sort).order("sort").limit(1);
  const other = n?.[0];
  if (!other) return;
  await db.from("process_steps").update({ sort: other.sort }).eq("id", s.id);
  await db.from("process_steps").update({ sort: s.sort }).eq("id", other.id);
}
