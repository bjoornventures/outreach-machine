import { route, ok, fail } from "@/lib/api";
import { isHosted } from "@/lib/runtime";
import { getAccount } from "@/lib/accounts";
import { reviewState } from "@/lib/review-docs";
import { runReview, enqueueReview, type ReviewAction } from "@/lib/worker/review-jobs";

export const runtime = "nodejs";
export const maxDuration = 300;

function accountIdFrom(req: Request): string {
  const parts = new URL(req.url).pathname.split("/");
  return parts[parts.indexOf("accounts") + 1] ?? "";
}

/** GET — the review folder, which brand documents have a Google Doc, and the email a share would go to. */
export const GET = route(async (req) => {
  const id = accountIdFrom(req);
  return ok({ ...(await reviewState(id)), email: (await getAccount(id))?.email ?? null });
});

/**
 * POST { action: "publish" | "share" | "pull" } — create the review Google Docs, give the account's
 * email edit access to them, or bring the client's edits back into the documents and the vault .md
 * files. Runs now on the Mac; the hosted hub queues it
 * for the Mac's 5-minute tick.
 */
export const POST = route(async (req) => {
  const id = accountIdFrom(req);
  const { action } = (await req.json().catch(() => ({}))) as { action?: ReviewAction };
  if (action !== "publish" && action !== "pull" && action !== "share") return fail("unknown action", 400);
  const account = await getAccount(id);
  if (!account) return fail("account not found", 404);
  if (isHosted()) return ok({ queued: true, ...(await enqueueReview(id, account.name, action)) });
  return ok({ queued: false, result: await runReview(id, account.name, action), state: await reviewState(id) });
});
