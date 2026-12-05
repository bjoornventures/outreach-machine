import { route, ok, fail } from "@/lib/api";
import { getAssets, updateAssetContent } from "@/lib/leads";

export const runtime = "nodejs";

// GET /api/assets?leadId=... — banner/profile_copy/message for one lead.
export const GET = route(async (req) => {
  const leadId = new URL(req.url).searchParams.get("leadId");
  if (!leadId) return ok({ assets: [] });
  return ok({ assets: await getAssets(leadId) });
});

// POST /api/assets { leadId, type: "message", content } — edit the DM (or other text asset).
export const POST = route(async (req) => {
  const body = (await req.json().catch(() => ({}))) as { leadId?: string; type?: string; content?: string };
  if (!body.leadId || typeof body.content !== "string") return fail("leadId and content required", 400);
  const type = body.type === "profile_copy" ? "profile_copy" : "message";
  await updateAssetContent(body.leadId, type, body.content);
  return ok({ updated: true });
});
