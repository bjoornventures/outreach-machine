import { route, ok } from "@/lib/api";
import { listLeadPage, stageCounts, type LeadStage, type LeadSort } from "@/lib/lead-stages";
import type { ContactTier } from "@/lib/types";

export const runtime = "nodejs";

// GET /api/outreach/leads?stage=&tier=&score_tier=&q=&sort=&dir=&offset=&limit=
//
// PAGED, and that is the whole point of the route existing. /api/outreach/contacts returns the
// entire working set plus every contact's touches so the table can filter client-side; at 1,453
// live contacts that is megabytes per keystroke-triggered reload on a project that has already
// blown its egress allowance once. Here the server does the filtering and returns 50 rows, an
// exact total, and the six stage counts — the counts stay true to the whole pipeline even though
// the rows are one window of it.
export const GET = route(async (req) => {
  const p = new URL(req.url).searchParams;
  const [page, counts] = await Promise.all([
    listLeadPage({
      stage: (p.get("stage") as LeadStage) || "all",
      tier: (p.get("tier") as ContactTier) || undefined,
      scoreTier: (p.get("score_tier") as "A" | "B" | "C") || undefined,
      q: p.get("q") || undefined,
      sort: (p.get("sort") as LeadSort) || undefined,
      dir: p.get("dir") === "asc" ? "asc" : "desc",
      offset: Number(p.get("offset") ?? 0) || 0,
      limit: Number(p.get("limit") ?? 50) || 50,
    }),
    stageCounts(),
  ]);
  return ok({ ok: true, ...page, counts });
});
