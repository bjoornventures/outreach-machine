// The content planner's reads and writes (migration 0058). Every brand's content in one table; the overview
// (/content) reads all of it, a client's Content tab reads its own slice.

import { db } from "@/lib/db";
import {
  EDITABLE, FORMATS, GOALS, ROLE_FORMAT, STAGES, brandColor,
  type Brand, type ContentItem, type ItemPatch, type Role,
} from "@/lib/content-plan-kinds";

const DEFAULT_RULES: Role[] = ["announce"];
const ROLES: Role[] = ["announce", "intro", "clip"];

/** "Bjoorn Ventures" → "BV", "Clientb Lowe" → "Clientb", "Adam Bjöörn" → "Adam". */
function shortName(name: string): string {
  const words = name.trim().split(/\s+/);
  if (/ventures$/i.test(name)) return words.map((w) => w[0]).join("").toUpperCase();
  return words[0] ?? name;
}

/** Every brand we make content for: all clients that are not churned (Adam and Bjoorn Ventures are clients too). */
export async function listBrands(): Promise<Brand[]> {
  const { data, error } = await db.from("accounts").select("id,name,status,content_rules").eq("kind", "client").neq("status", "churned").order("name");
  if (error) throw new Error(error.message);
  // One colour per brand, handed out in id order so it is stable and no two brands share one.
  const taken: string[] = [];
  const rows = ((data ?? []) as { id: string; name: string; content_rules: { youtube?: string[] } | null }[]);
  const color = new Map([...rows].sort((a, b) => a.id.localeCompare(b.id)).map((a) => { const c = brandColor(a.id, taken); taken.push(c); return [a.id, c]; }));
  return rows.map((a) => ({
    id: a.id, name: a.name, short: shortName(a.name), color: color.get(a.id)!,
    rules: (a.content_rules?.youtube ?? DEFAULT_RULES).filter((r): r is Role => ROLES.includes(r as Role)),
  }));
}

export async function setBrandRules(accountId: string, rules: Role[]): Promise<void> {
  const clean = rules.filter((r) => ROLES.includes(r));
  const { data } = await db.from("accounts").select("content_rules").eq("id", accountId).single();
  const next = { ...((data?.content_rules as object | null) ?? {}), youtube: clean };
  const { error } = await db.from("accounts").update({ content_rules: next }).eq("id", accountId);
  if (error) throw new Error(error.message);
}

export async function listItems(accountId?: string | null): Promise<ContentItem[]> {
  let q = db.from("content_items").select("*").order("position").order("created_at", { ascending: false }).limit(2000);
  if (accountId) q = q.eq("account_id", accountId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as ContentItem[];
}

/** Keep only known columns with sane values; empty strings become null so "missing" stays honest. */
export function cleanPatch(raw: Record<string, unknown>): ItemPatch {
  const out: Record<string, unknown> = {};
  for (const k of EDITABLE) {
    if (!(k in raw)) continue;
    let v = raw[k];
    if (typeof v === "string" && k !== "title") v = v.trim() === "" ? null : v;
    if (k === "format" && !FORMATS.includes(v as never)) continue;
    if (k === "stage" && !STAGES.includes(v as never)) continue;
    if (k === "goal" && v !== null && !GOALS.includes(v as never)) continue;
    if (k === "owner" && v !== "adam" && v !== "client") continue;
    if (k === "role" && v !== null && !ROLES.includes(v as Role)) continue;
    if ((k === "due_date" || k === "post_date") && v !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(v))) continue;
    if (k === "position" && typeof v !== "number") continue;
    if (k === "title" && typeof v === "string") v = v.slice(0, 300);
    out[k] = v;
  }
  return out as ItemPatch;
}

/**
 * Make a piece. A YouTube video brings its brand's companions with it (Clientb: the story announcing it and the
 * intro cut as a reel), dated to go out with the video, so planning one video plans everything it needs.
 */
export async function createItem(seed: ItemPatch & { account_id: string }, withCompanions = true): Promise<ContentItem[]> {
  const row = { ...cleanPatch(seed as Record<string, unknown>), account_id: seed.account_id };
  const { data, error } = await db.from("content_items").insert(row).select("*").single();
  if (error) throw new Error(error.message);
  const item = data as ContentItem;
  const made = [item];
  if (withCompanions && item.format === "youtube" && !item.parent_id) {
    const brand = (await listBrands()).find((b) => b.id === item.account_id);
    made.push(...(await addCompanions(item, brand?.rules ?? DEFAULT_RULES)));
  }
  return made;
}

export async function addCompanions(parent: ContentItem, roles: Role[]): Promise<ContentItem[]> {
  if (!roles.length) return [];
  const { data: existing } = await db.from("content_items").select("role").eq("parent_id", parent.id);
  const have = new Set(((existing ?? []) as { role: Role | null }[]).map((r) => r.role));
  const rows = roles.filter((r) => !have.has(r)).map((role, n) => ({
    account_id: parent.account_id, parent_id: parent.id, role, format: ROLE_FORMAT[role],
    title: `${{ announce: "Story", intro: "Intro reel", clip: "Clip" }[role]}: ${parent.title || "YouTube video"}`,
    stage: "idea", post_date: parent.post_date, goal: parent.goal, position: parent.position + 0.001 * (n + 1),
  }));
  if (!rows.length) return [];
  const { data, error } = await db.from("content_items").insert(rows).select("*");
  if (error) throw new Error(error.message);
  return (data ?? []) as ContentItem[];
}

export async function updateItem(id: string, raw: Record<string, unknown>): Promise<ContentItem | null> {
  const patch: Record<string, unknown> = { ...cleanPatch(raw), updated_at: new Date().toISOString() };
  if (patch.stage === "posted") patch.posted_at = new Date().toISOString();
  else if (patch.stage) patch.posted_at = null;
  const { data: before } = await db.from("content_items").select("post_date,format,parent_id").eq("id", id).maybeSingle();
  const { data, error } = await db.from("content_items").update(patch).eq("id", id).select("*").maybeSingle();
  if (error) throw new Error(error.message);
  // A video moved to another day takes the companions that were going out with it along.
  if (data && before && "post_date" in patch && !before.parent_id) {
    let q = db.from("content_items").update({ post_date: patch.post_date }).eq("parent_id", id).neq("stage", "posted");
    q = before.post_date ? q.eq("post_date", before.post_date) : q.is("post_date", null);
    await q;
  }
  return (data as ContentItem | null) ?? null;
}

/** Delete a piece; companions that were never started go with it, the rest are kept (unlinked). */
export async function deleteItem(id: string): Promise<void> {
  await db.from("content_items").delete().eq("parent_id", id).eq("stage", "idea");
  const { error } = await db.from("content_items").delete().eq("id", id);
  if (error) throw new Error(error.message);
}
