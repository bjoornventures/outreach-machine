import { route, ok, fail } from "@/lib/api";
import { runOutreachSource, SourceInputError, type OutreachSourceMode } from "@/lib/outreach-source";
import { startBackgroundRun } from "@/lib/outreach-jobs";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

const MODES: OutreachSourceMode[] = [
  "gmaps", "linkedin", "meta_ads", "brands", "registry", "domains", "apollo",
];

interface Body {
  mode?: OutreachSourceMode;
  sectors?: string[];
  geos?: string[];
  perRun?: number;
  maxItems?: number;
  countryCode?: string;
  apolloUrl?: string;
  domains?: string[];
  resolveLinkedIn?: boolean;
  /**
   * The two FREE LinkedIn filters, forwarded to searchProfiles().
   *
   * They were missing here while lib/outreach-source.ts already accepted them, so the Sourcing
   * tab's company-first mode posted a headcount band and an exclusion list that this route threw
   * away — a filter that silently does nothing is worse than no filter, because the run still
   * costs money and the results look like the filter failed. They are applied server-side BEFORE
   * the $0.004/profile charge, so passing them makes a run cheaper as well as better targeted.
   */
  companyHeadcount?: string[];
  excludeJobTitles?: string[];
}

// POST /api/outreach/source { mode, ... }
//
// Sourcing lands in `contacts` (not email_prospects) so dedupe and suppression happen exactly
// once — see the header of lib/outreach-source.ts. This route adds nothing to that except the
// durable run: a source pass is an Apify round-trip plus a LinkedIn resolution per created
// contact, which is minutes, and holding the browser open for it is how you end up re-clicking a
// paid job because the tab looked idle.
//
// Returns { runId } immediately; poll GET /api/outreach/runs for progress and the result counts.
export const POST = route(async (req) => {
  const body = (await req.json().catch(() => ({}))) as Body;
  const mode = body.mode ?? "gmaps";
  if (!MODES.includes(mode)) return fail(`unknown source mode: ${mode}`, 400);

  // The engine cannot report a total up front — it does not know how many people a search will
  // return until it has paid for it. total:0 renders as an indeterminate run, which is honest.
  const { runId, alreadyRunning } = await startBackgroundRun(
    "outreach_source", 0, `Sourcing (${mode})`,
    async ({ report }) => {
      await report(0, 0, `Running ${mode}…`);
      try {
        const r = await runOutreachSource({
          mode,
          sectors: body.sectors,
          geos: body.geos,
          perRun: body.perRun,
          maxItems: body.maxItems,
          countryCode: body.countryCode,
          apolloUrl: body.apolloUrl,
          domains: body.domains,
          resolveLinkedIn: body.resolveLinkedIn,
          companyHeadcount: body.companyHeadcount,
          excludeJobTitles: body.excludeJobTitles,
        });
        await report(r.found, r.found, `${r.created} new · ${r.merged} merged`);
        return { ...r } as unknown as Record<string, unknown>;
      } catch (e) {
        // A bad request (no sectors, no domains) must read as "you asked for the impossible",
        // not as "the sourcing engine is broken" — the run's error text is all the UI shows.
        if (e instanceof SourceInputError) throw new Error(`Bad source request: ${e.message}`);
        throw e;
      }
    }
  );

  if (alreadyRunning) return ok({ ok: true, runId, alreadyRunning: true });
  if (!runId) return fail("could not start the run", 500);
  return ok({ ok: true, runId, mode });
});
