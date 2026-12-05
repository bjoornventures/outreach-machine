import { NextResponse } from "next/server";
import { runBriefing, maybeRunDailyBriefing } from "@/lib/briefing";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * POST /api/cron/briefing — the morning briefing, on demand.
 *
 * Token-gated like every other cron route here: a curl has no session cookie, and this is the same
 * gate /api/cron/hourly and /api/outreach/cron use.
 *
 * ⚠ THERE IS NO SCHEDULE ON THIS ROUTE, AND THAT IS DELIBERATE.
 *
 * The daily 07:00 fire lives inside /api/cron/hourly (see maybeRunDailyBriefing), because that
 * crontab entry is already proven to run. A launchd agent for this would exec-fail silently under
 * macOS TCC — agents cannot touch ~/Documents — which is exactly how the email autopilot was dead
 * for ten days without a single error being written anywhere.
 *
 * So this endpoint is the MANUAL door: hitting it always rebuilds and re-records the briefing,
 * regardless of the hour or of whether today already had one. Pass ?once=1 to apply the same
 * gates the hourly tick applies, which is how you test the schedule without waiting for 07:00.
 */
export async function POST(req: Request) {
  const url = new URL(req.url);
  const token = req.headers.get("x-cron-token") ?? url.searchParams.get("token");
  if (!process.env.CRON_TOKEN || token !== process.env.CRON_TOKEN) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const gated = url.searchParams.get("once") === "1";
  try {
    const result = gated ? await maybeRunDailyBriefing() : await runBriefing();
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
