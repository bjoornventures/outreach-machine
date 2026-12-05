import { route, ok } from "@/lib/api";
import { drainPersonWorkOrders } from "@/lib/worker/person-jobs";
import { drainBrandKitOrders } from "@/lib/worker/brand-kit-jobs";
import { drainBrandAssetOrders } from "@/lib/worker/onboarding-jobs";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see proxy.ts)

/** POST /api/worker/drain?limit=5 — run the queued person jobs now (worker only; hosted answers 202). */
export const POST = route(async (req) => {
  const limit = Number(new URL(req.url).searchParams.get("limit") ?? 5) || 5;
  const people = await drainPersonWorkOrders(Math.min(limit, 20));
  const brandKits = await drainBrandKitOrders(2);
  // A generation takes ~20 minutes: start it, don't hold the request open.
  void drainBrandAssetOrders(1).catch(() => {});
  return ok({ ...people, brand_kits: brandKits });
});
