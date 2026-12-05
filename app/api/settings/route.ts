import { route, ok } from "@/lib/api";
import { getSettings, updateSettings } from "@/lib/leads";
import type { OutreachSettings } from "@/lib/supabase";

export const runtime = "nodejs";

export const GET = route(async () => ok({ settings: await getSettings() }));

// POST /api/settings { daily_connect_cap?, weekly_connect_cap?, kill_switch?, score_weights?, search_templates? }
export const POST = route(async (req) => {
  const body = (await req.json().catch(() => ({}))) as Partial<OutreachSettings>;
  const patch: Partial<OutreachSettings> = {};
  if (typeof body.daily_connect_cap === "number") patch.daily_connect_cap = body.daily_connect_cap;
  if (typeof body.weekly_connect_cap === "number") patch.weekly_connect_cap = body.weekly_connect_cap;
  if (typeof body.kill_switch === "boolean") patch.kill_switch = body.kill_switch;
  if (body.score_weights) patch.score_weights = body.score_weights;
  if (body.search_templates) patch.search_templates = body.search_templates;
  if (Array.isArray(body.followup_gaps)) patch.followup_gaps = body.followup_gaps;
  if (typeof body.manual_messages_sent === "number") patch.manual_messages_sent = body.manual_messages_sent;
  if (typeof body.manual_replies === "number") patch.manual_replies = body.manual_replies;
  if (typeof body.manual_looms_sent === "number") patch.manual_looms_sent = body.manual_looms_sent;
  return ok({ settings: await updateSettings(patch) });
});
