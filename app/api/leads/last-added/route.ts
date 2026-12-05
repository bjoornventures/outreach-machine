import { route, ok } from "@/lib/api";
import { getLastScreenshotImport } from "@/lib/leads";

export const runtime = "nodejs";

// GET /api/leads/last-added — the "stop here next time" marker for the screenshot-import workflow:
// the top of the last screenshot (Adam's newest connection). The Score tab shows it so he screenshots
// his Connections top-down and stops when he reaches this name.
export const GET = route(async () => {
  const marker = await getLastScreenshotImport();
  return ok({ marker });
});
