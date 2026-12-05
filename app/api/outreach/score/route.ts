import { route, ok, fail } from "@/lib/api";
import { scoreContactBatch } from "@/lib/outreach-scoring";
import { pickForStage, contactsByIds } from "@/lib/lead-stages";
import { startBackgroundRun } from "@/lib/outreach-jobs";
import type { Contact } from "@/lib/types";

export const runtime = "nodejs";
// The request returns in milliseconds (the work is detached), but the detached work still lives
// inside this invocation's lifetime — give it room rather than letting the platform reap it.
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

interface Body { ids?: string[]; limit?: number }

// POST /api/outreach/score { ids?, limit? }
//
// With `ids`, score exactly those. Without, take the oldest unscored live contacts up to `limit`
// (default 50) — oldest first, because a lead that has sat unscored for three weeks is the one
// that never gets scored at all if the runner works newest-first.
//
// Returns { runId } immediately; poll GET /api/outreach/runs for progress.
export const POST = route(async (req) => {
  const body = (await req.json().catch(() => ({}))) as Body;
  const limit = Math.min(Math.max(body.limit ?? 50, 1), 500);

  const contacts: Contact[] = body.ids?.length
    ? await contactsByIds(body.ids)
    : await pickForStage("unscored", limit);

  if (!contacts.length) return ok({ ok: true, runId: null, total: 0, message: "nothing to score" });

  const { runId, alreadyRunning } = await startBackgroundRun(
    "outreach_score", contacts.length, `Scoring ${contacts.length}`,
    async ({ report }) => {
      // scoreContactBatch is sequential by design (each rubric is a claude -p spawn behind a
      // two-slot gate) and captures per-contact failures instead of throwing, so one unparseable
      // model response cannot cost the other forty-nine their scores.
      const results = await scoreContactBatch(contacts, (done, total, current) =>
        void report(done, total, current.full_name ?? current.company ?? "…"));
      const failed = results.filter((r) => r.error).length;
      return { scored: results.length - failed, failed };
    }
  );

  if (alreadyRunning) return ok({ ok: true, runId, alreadyRunning: true });
  if (!runId) return fail("could not start the run", 500);
  return ok({ ok: true, runId, total: contacts.length });
});
