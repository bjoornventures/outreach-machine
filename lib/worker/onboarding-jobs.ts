// The Mac worker's questionnaire job: "Brand assets for <name>". The hosted hub can't generate
// (Whisper, `claude -p`, the vault are on the Mac), so a press there queues this order and the
// 5-minute value tick (/api/cron/value) or the hourly tick runs it here.
import { supabaseAdmin as db } from "@/lib/supabase";
import { requireWorker } from "@/lib/runtime";
import { getAccount } from "@/lib/accounts";
import { updateSubmissionStatus } from "@/lib/onboarding-db";
import { getSubmission, type Submission } from "@/lib/onboarding-db";
import { generateOnboardingAssets, siblingSubmissions, brandLabel } from "@/lib/onboarding/generate-assets";

// One order per brand. A person who answered in both languages has two brands, one per language.
export const BRAND_ASSETS_TITLE = (name: string, lang?: string) => `Brand assets for ${name}${lang ? ` (${brandLabel(lang)})` : ""}`;

/** Every submission (one per language) behind the account's questionnaire, newest first. */
async function submissionsFor(submissionId: string): Promise<Submission[]> {
  const sub = await getSubmission(submissionId);
  return sub ? [sub, ...(await siblingSubmissions(sub))] : [];
}

type Order = { id: string; title: string; account_id: string | null; steps: { label: string; done?: boolean }[] };
export interface OnboardingDrainResult { picked: number; done: string[]; failed: { id: string; title: string; error: string }[] }

/** Queue a generation per brand (per language submitted). One open order per brand. */
export async function enqueueBrandAssets(accountId: string, accountName: string, submissionId: string): Promise<{ ids: string[]; brands: string[] }> {
  const subs = await submissionsFor(submissionId);
  const perLanguage = subs.length > 1;
  const ids: string[] = [];
  for (const sub of subs) {
    const title = BRAND_ASSETS_TITLE(accountName, perLanguage ? sub.language : undefined);
    const { data: open } = await db.from("work_orders").select("id").eq("account_id", accountId).eq("title", title).eq("status", "running").limit(1);
    if (open && open.length) { ids.push((open[0] as { id: string }).id); continue; }
    const steps = [{ label: "Transcribe the answers" }, { label: "Write the brand assets" }, { label: "Concept + blueprint" }];
    const { data, error } = await db.from("work_orders").insert({ account_id: accountId, title, steps, needs: "worker", status: "running" }).select("id").single();
    if (error) throw new Error(error.message);
    ids.push((data as { id: string }).id);
    // The path strip reads the submission status: it says "Generating…" from the press on.
    await updateSubmissionStatus(sub.id, "generating");
  }
  return { ids, brands: subs.map((x) => (perLanguage ? brandLabel(x.language) : "brand")) };
}

// One drain at a time: a brand takes ~20 minutes, the brands of one person run back to back,
// and every tick calls this.
let draining = false;

export async function drainBrandAssetOrders(limit = 2): Promise<OnboardingDrainResult> {
  requireWorker("brand asset work orders");
  if (draining) return { picked: 0, done: [], failed: [] };
  draining = true;
  try {
    const { data, error } = await db.from("work_orders")
      .select("id,title,account_id,steps")
      .eq("needs", "worker").eq("status", "running").ilike("title", "Brand assets for %")
      .order("created_at", { ascending: true }).limit(limit);
    if (error) throw new Error(error.message);
    const orders = (data ?? []) as Order[];
    const res: OnboardingDrainResult = { picked: orders.length, done: [], failed: [] };
    for (const o of orders) {
      try {
        const account = o.account_id ? await getAccount(o.account_id) : null;
        if (!account?.onboarding_submission_id) throw new Error("no questionnaire submission on the account");
        // "(English brand)" / "(Swedish brand)" picks that language's submission; no suffix = the account's one.
        const subs = await submissionsFor(account.onboarding_submission_id);
        const wanted = /\((English|Swedish) brand\)$/.exec(o.title)?.[1];
        const sub = wanted ? subs.find((x) => brandLabel(x.language) === `${wanted} brand`) : subs[0];
        if (!sub) throw new Error(`no ${wanted ?? ""} submission found`.replace("  ", " "));
        const submissionId = sub.id;
        const stepOf: Record<string, number> = { transcribe: 1, brand_map: 2, concept: 3 };
        const r = await generateOnboardingAssets(submissionId, {}, (e) => {
          const n = e.type === "step" && e.status === "done" ? stepOf[String(e.id)] : undefined;
          if (n) void db.from("work_orders").update({ step_done: n, updated_at: new Date().toISOString() }).eq("id", o.id);
        });
        if (!r.ok) throw new Error(r.error);
        await db.from("work_orders").update({
          status: "done", step_done: o.steps.length, steps: o.steps.map((s) => ({ ...s, done: true })), updated_at: new Date().toISOString(),
        }).eq("id", o.id);
        res.done.push(o.id);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        await db.from("work_orders").update({ status: "failed", blocked_reason: msg.slice(0, 500), updated_at: new Date().toISOString() }).eq("id", o.id);
        res.failed.push({ id: o.id, title: o.title, error: msg });
      }
    }
    return res;
  } finally { draining = false; }
}
