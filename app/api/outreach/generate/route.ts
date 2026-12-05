import { route, ok, fail } from "@/lib/api";
import { generateBatch } from "@/lib/outreach-generate";
import { pickForStage, contactsByIds } from "@/lib/lead-stages";
import { startBackgroundRun } from "@/lib/outreach-jobs";
import type { Contact } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

interface Body { ids?: string[]; limit?: number }

// POST /api/outreach/generate { ids?, limit? }
//
// Same shape as /api/outreach/score. Without `ids`, takes scored contacts that have no `generated`
// snippet yet — you cannot write personalised copy for someone whose fit you have not judged, so
// the selection is deliberately the needs_copy stage and not "everyone".
//
// Returns { runId } immediately; poll GET /api/outreach/runs for progress.
export const POST = route(async (req) => {
  const body = (await req.json().catch(() => ({}))) as Body;
  const limit = Math.min(Math.max(body.limit ?? 50, 1), 500);

  const contacts: Contact[] = body.ids?.length
    ? await contactsByIds(body.ids)
    : await pickForStage("needs_copy", limit);

  if (!contacts.length) return ok({ ok: true, runId: null, total: 0, message: "nothing to write" });

  const { runId, alreadyRunning } = await startBackgroundRun(
    "outreach_generate", contacts.length, `Writing copy for ${contacts.length}`,
    async ({ report }) => {
      const results = await generateBatch(contacts, (done, total, current) =>
        void report(done, total, current.full_name ?? current.company ?? "…"));
      const failed = results.filter((r) => r.error).length;
      return { written: results.length - failed, failed };
    }
  );

  if (alreadyRunning) return ok({ ok: true, runId, alreadyRunning: true });
  if (!runId) return fail("could not start the run", 500);
  return ok({ ok: true, runId, total: contacts.length });
});
