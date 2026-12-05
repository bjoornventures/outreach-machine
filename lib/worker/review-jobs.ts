// The Mac worker's Google Docs review jobs. Drive OAuth and the vault are on the Mac, so a press on
// the hosted hub queues one of these and the 5-minute value tick (/api/cron/value) runs it.
//
//   "Google Docs for <name>"              → publishReviewDocs: create the review Google Docs
//   "Update from Google Docs for <name>"  → pullReviewDocs: their edits → documents + vault .md
//   "Share Google Docs for <name>"         → shareReviewFolder: the account's email gets edit access
import { supabaseAdmin as db } from "@/lib/supabase";
import { requireWorker } from "@/lib/runtime";
import { publishReviewDocs, pullReviewDocs, shareReviewFolder } from "@/lib/review-docs";
import { getAccount } from "@/lib/accounts";
import { ensureTodo, closeTodo } from "@/lib/path-todos";

export type ReviewAction = "publish" | "pull" | "share";
const TITLE: Record<ReviewAction, (name: string) => string> = {
  publish: (n) => `Google Docs for ${n}`,
  pull: (n) => `Update from Google Docs for ${n}`,
  share: (n) => `Share Google Docs for ${n}`,
};
export const reviewTodo = (name: string) => `${name} reviews the brand documents (ICP + Brand Map first), then press Update from Google Docs`;

/** Run now (on the Mac), with the to-dos that frame the review. */
export async function runReview(accountId: string, name: string, action: ReviewAction): Promise<Record<string, unknown>> {
  if (action === "share") {
    const email = (await getAccount(accountId))?.email;
    if (!email) throw new Error("This account has no email to share with");
    return shareReviewFolder(accountId, email);
  }
  if (action === "publish") {
    const r = await publishReviewDocs(accountId);
    await ensureTodo(accountId, { text: reviewTodo(name), dueInDays: 3 });
    return r;
  }
  const r = await pullReviewDocs(accountId);
  await closeTodo(accountId, reviewTodo(name));
  return r;
}

export async function enqueueReview(accountId: string, name: string, action: ReviewAction): Promise<{ id: string; existing: boolean }> {
  const title = TITLE[action](name);
  const { data: open } = await db.from("work_orders").select("id").eq("account_id", accountId).eq("title", title).eq("status", "running").limit(1);
  if (open && open.length) return { id: (open[0] as { id: string }).id, existing: true };
  const { data, error } = await db.from("work_orders").insert({ account_id: accountId, title, steps: [{ label: title }], needs: "worker", status: "running" }).select("id").single();
  if (error) throw new Error(error.message);
  return { id: (data as { id: string }).id, existing: false };
}

let draining = false;

export async function drainReviewOrders(limit = 4): Promise<{ picked: number; done: string[]; failed: { id: string; error: string }[] }> {
  requireWorker("review work orders");
  if (draining) return { picked: 0, done: [], failed: [] };
  draining = true;
  try {
    const { data, error } = await db.from("work_orders").select("id,title,account_id")
      .eq("needs", "worker").eq("status", "running").or("title.ilike.Google Docs for %,title.ilike.Update from Google Docs for %,title.ilike.Share Google Docs for %")
      .order("created_at", { ascending: true }).limit(limit);
    if (error) throw new Error(error.message);
    const orders = (data ?? []) as { id: string; title: string; account_id: string | null }[];
    const res = { picked: orders.length, done: [] as string[], failed: [] as { id: string; error: string }[] };
    for (const o of orders) {
      try {
        if (!o.account_id) throw new Error("work order has no account");
        const action: ReviewAction = o.title.startsWith("Update from") ? "pull" : o.title.startsWith("Share") ? "share" : "publish";
        const name = o.title.replace(/^(Update from |Share )?Google Docs for /, "");
        await runReview(o.account_id, name, action);
        await db.from("work_orders").update({ status: "done", step_done: 1, updated_at: new Date().toISOString() }).eq("id", o.id);
        res.done.push(o.id);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        await db.from("work_orders").update({ status: "failed", blocked_reason: msg.slice(0, 500), updated_at: new Date().toISOString() }).eq("id", o.id);
        res.failed.push({ id: o.id, error: msg });
      }
    }
    return res;
  } finally { draining = false; }
}
