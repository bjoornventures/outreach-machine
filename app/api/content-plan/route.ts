import { route, ok, fail } from "@/lib/api";
import { addCompanions, createItem, listBrands, listItems, setBrandRules } from "@/lib/content-plan";
import { db } from "@/lib/db";
import type { ContentItem, Role } from "@/lib/content-plan-kinds";
import { EDIT_SKILL, drainReelEdits, editJobs, queueEdit } from "@/lib/worker/reel-edit-jobs";
import { isHosted } from "@/lib/runtime";

export const runtime = "nodejs";

/** Today in Bali, where Adam is, so "due today" means the same thing on Vercel (UTC) and on the Mac. */
const baliToday = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

/** GET /api/content-plan[?account=<id>] → { items, brands, today }: the planner in one call. */
export const GET = route(async (req) => {
  const account = new URL(req.url).searchParams.get("account");
  const [items, brands, jobs] = await Promise.all([listItems(account), listBrands(), editJobs()]);
  return ok({ items, brands, jobs, autoEdit: Object.keys(EDIT_SKILL), onMac: !isHosted(), today: baliToday() });
});

/**
 * POST /api/content-plan
 *   { account_id, ...fields }                       → { items }  a new piece (+ a YouTube video's companions)
 *   { action: "companions", id, roles }             → { items }  add the missing companions to a video
 *   { action: "rules", account_id, roles }          → { ok }     what every YouTube video of that brand brings
 *   { action: "edit", id }                          → { order }  the Mac edits the attached raw clip (lib/worker/reel-edit-jobs)
 */
export const POST = route(async (req) => {
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return fail("bad body", 400);
  const roles = (Array.isArray(b.roles) ? b.roles : []) as Role[];
  if (b.action === "rules") {
    if (typeof b.account_id !== "string") return fail("account_id required", 400);
    await setBrandRules(b.account_id, roles);
    return ok({ ok: true });
  }
  if (b.action === "edit") {
    const { data, error } = await db.from("content_items").select("*").eq("id", String(b.id)).maybeSingle();
    if (error) return fail(error.message);
    if (!data) return fail("not found", 404);
    const order = await queueEdit(data as ContentItem).catch((e: Error) => e);
    if (order instanceof Error) return fail(order.message, 400);
    // On the Mac it starts now (it runs for an hour or more, so it is not awaited); hosted, the next hourly tick takes it.
    if (!isHosted()) void drainReelEdits().catch(() => undefined);
    return ok({ order, startsNow: !isHosted() });
  }
  if (b.action === "companions") {
    const { data, error } = await db.from("content_items").select("*").eq("id", String(b.id)).maybeSingle();
    if (error) return fail(error.message);
    if (!data) return fail("not found", 404);
    return ok({ items: await addCompanions(data as ContentItem, roles) });
  }
  if (typeof b.account_id !== "string") return fail("account_id required", 400);
  return ok({ items: await createItem(b as Parameters<typeof createItem>[0], b.companions !== false) });
});
