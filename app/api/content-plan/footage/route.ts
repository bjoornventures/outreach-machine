import { route, ok, fail } from "@/lib/api";
import { listFootage } from "@/lib/worker/reel-edit-jobs";

export const runtime = "nodejs";

/** GET /api/content-plan/footage?account=<id> → { root, files, error? }: the newest raw clips on the drive (Mac only). */
export const GET = route(async (req) => {
  const account = new URL(req.url).searchParams.get("account");
  if (!account) return fail("account required", 400);
  return ok(listFootage(account));
});
