import { route, ok, fail } from "@/lib/api";
import { getAccount } from "@/lib/accounts";
import { isHosted } from "@/lib/runtime";
import { enqueueBrandAssets, drainBrandAssetOrders } from "@/lib/worker/onboarding-jobs";

export const runtime = "nodejs";

/**
 * POST /api/accounts/:id/brand-assets/queue — the Generate brand assets button. Queues one work order
 * per brand (one per language answered). On the hosted hub the Mac's 5-minute tick starts them; on the
 * Mac they start now.
 */
export const POST = route(async (req) => {
  const parts = new URL(req.url).pathname.split("/");
  const id = parts[parts.indexOf("accounts") + 1] ?? "";
  const account = await getAccount(id);
  if (!account) return fail("account not found", 404);
  if (!account.onboarding_submission_id) return fail("the questionnaire is not in yet", 400);
  const r = await enqueueBrandAssets(account.id, account.name, account.onboarding_submission_id);
  if (!isHosted()) void drainBrandAssetOrders(2).catch(() => {});
  return ok({ queued: true, ...r });
});
