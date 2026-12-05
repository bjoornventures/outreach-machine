import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { pullFathom } from "@/lib/meetings/fathom-pull";
import { scanMeetings, repairMeetingDates } from "@/lib/meetings/scan";
import { matchUnmatched } from "@/lib/meetings/match";

export const maxDuration = 300;

/**
 * "Load new calls" — pull straight from the Fathom API into the vault, then scan + match.
 * The hourly cron does the same pull; this is the button for when you just got off a call
 * and don't want to wait for it.
 */
export async function POST() {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let pulled;
  try {
    pulled = await pullFathom();
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "fathom sync failed" },
      { status: 502 },
    );
  }

  const scan = await scanMeetings();
  const repaired = await repairMeetingDates();
  const matched = await matchUnmatched();
  return NextResponse.json({ pulled: pulled.saved, ...scan, repaired, matched });
}
