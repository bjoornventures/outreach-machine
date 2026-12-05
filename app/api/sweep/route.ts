import { isAuthed } from "@/lib/auth";
import { durableSSE } from "@/lib/jobs/durable-sse";
import { scanMeetings } from "@/lib/meetings/scan";
import { matchUnmatched } from "@/lib/meetings/match";
import { processPending } from "@/lib/meetings/process";
import { importFromOutreach } from "@/lib/import-outreach";
import { syncDueSources } from "@/lib/connectors";

export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

/** Session-authed full sweep — same steps as the cron, runnable from Settings. */
export async function POST() {
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });

  return durableSSE({
    skill: "full-sweep",
    label: "Full sweep",
    work: async (emit) => {
      emit.phase("Scanning vault for meetings…");
      emit.pct(10);
      const scan = await scanMeetings();
      emit.output(`scan: ${scan.found} files, ${scan.added} new\n`);

      emit.phase("Matching meetings to accounts…");
      emit.pct(25);
      const matched = await matchUnmatched();
      emit.output(`matched: ${matched}\n`);

      emit.phase("AI-processing matched meetings…");
      emit.pct(40);
      const processed = await processPending(4);
      emit.output(`processed: ${processed.processed}${processed.errors.length ? `, errors: ${processed.errors.join("; ")}` : ""}\n`);

      emit.phase("Importing from outreach…");
      emit.pct(70);
      const imp = await importFromOutreach();
      emit.output(`import: ${JSON.stringify(imp)}\n`);

      emit.phase("Syncing data sources…");
      emit.pct(85);
      const sources = await syncDueSources();
      emit.output(`sources: ${sources.map((s) => `${s.type}:${s.ok ? s.points : `ERR ${s.error}`}`).join(", ") || "none due"}\n`);

      emit.pct(100);
    },
  });
}
