import { isAuthed } from "@/lib/auth";
import { durableSSE } from "@/lib/jobs/durable-sse";
import { scanMeetings } from "@/lib/meetings/scan";
import { matchUnmatched } from "@/lib/meetings/match";
import { processPending } from "@/lib/meetings/process";

export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

/**
 * Durable: scan the vault, auto-match, then AI-process every matched-but-unprocessed
 * meeting (not just a capped batch). Runs server-side to completion even if the browser
 * navigates away — the meeting rows carry the result, so the UI reflects it on return.
 */
export async function POST() {
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });

  return durableSSE({
    skill: "process-meetings",
    label: "Process meetings",
    work: async (emit) => {
      emit.phase("Scanning vault…");
      emit.pct(10);
      await scanMeetings();
      emit.phase("Matching to accounts…");
      emit.pct(25);
      await matchUnmatched();
      emit.phase("Extracting summaries, happiness, to-dos…");
      emit.pct(40);
      // Loop until nothing matched remains (processPending handles a batch at a time).
      let total = 0;
      for (let i = 0; i < 20; i++) {
        const res = await processPending(4);
        total += res.processed;
        if (res.processed === 0) break;
        emit.output(`processed ${total}…\n`);
      }
      emit.pct(100);
      return `processed ${total}`;
    },
  });
}
