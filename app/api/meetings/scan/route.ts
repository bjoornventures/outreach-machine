import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { scanMeetings, repairMeetingDates } from "@/lib/meetings/scan";
import { matchUnmatched } from "@/lib/meetings/match";

/** Manual "Scan vault now" — scan + match (no AI processing; that's per-meeting or cron). */
export async function POST() {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const scan = await scanMeetings();
  const repaired = await repairMeetingDates();
  const matched = await matchUnmatched();
  return NextResponse.json({ ...scan, repaired, matched });
}
