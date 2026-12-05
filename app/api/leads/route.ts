import { route, ok } from "@/lib/api";
import { listLeads, getScores } from "@/lib/leads";
import type { LeadStatus } from "@/lib/supabase";

export const runtime = "nodejs";

// GET /api/leads?status=sourced,accepted&withScores=1
export const GET = route(async (req) => {
  const url = new URL(req.url);
  const statusParam = url.searchParams.get("status");
  const status = statusParam ? (statusParam.split(",") as LeadStatus[]) : undefined;
  const withScores = url.searchParams.get("withScores") === "1";

  // The cap is a payload guard (lead rows carry raw_profile, which is big), NOT a statement about how
  // many leads exist — so when it bites, SAY SO. It used to sit at 500 and return a short list that
  // was indistinguishable from a complete one; connect_sent is already at 404 and climbs with every
  // sourcing run. Same failure shape as PostgREST's silent 1000-row page (see fetchAllPages).
  const LIMIT = 2000;
  const leads = await listLeads({ status, limit: LIMIT });
  const truncated = leads.length === LIMIT;
  if (!withScores) return ok({ leads, truncated });

  const scores = await getScores(leads.map((l) => l.id));
  return ok({ leads, scores, truncated });
});
