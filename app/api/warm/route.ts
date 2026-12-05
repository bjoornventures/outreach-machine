import { route, ok } from "@/lib/api";
import { loadWarm } from "@/lib/warm";

export const runtime = "nodejs";

/** GET /api/warm → the top of Today: the people closest to money, their last step and the next one. See lib/warm.ts. */
export const GET = route(async () => ok({ items: await loadWarm() }));
