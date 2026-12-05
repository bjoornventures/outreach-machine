import { route, ok } from "@/lib/api";
import { latestRuns } from "@/lib/runs";

export const runtime = "nodejs";

// Every durable bulk action's kind. The Track page and the global queue strip poll this to show
// live progress that survives navigation/reload.
export const RUN_KINDS = ["score", "generate", "send", "connect", "followup1", "followup2"];

// GET /api/runs — latest run per kind, for the UI to poll (~3s).
export const GET = route(async () => {
  return ok({ runs: await latestRuns(RUN_KINDS) });
});
