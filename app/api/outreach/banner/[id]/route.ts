import { NextResponse } from "next/server";
import { requireAuth, ok, fail } from "@/lib/api";
import { generateBatch } from "@/lib/pipeline";
import { bannerKit, loadContact, leadForGeneration } from "@/lib/outreach-banner";
import { activeRunId, startRun, finishRun, updateRun, latestRuns, type RunRow } from "@/lib/runs";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

// One run kind per contact. A shared kind would make two people's banners look like one run and
// the double-run guard would refuse the second — with only a handful of accepted contacts at any
// time, per-contact kinds cost nothing and let each card poll its own progress.
const kindFor = (contactId: string) => `banner:${contactId}`;

// Same staleness window as the double-run guard in lib/runs.ts. Kept as one constant here rather
// than exported so the two files can never drift into disagreeing about what "alive" means.
const HEARTBEAT_STALE_MS = 6 * 60 * 1000;
const runIsLive = (run: RunRow | null) => {
  if (run?.status !== "running") return false;
  const beat = run.progress?.hb ?? (run.started_at ? new Date(run.started_at).getTime() : 0);
  return Date.now() - beat < HEARTBEAT_STALE_MS;
};

/** The render timestamp baked into /banners/<leadId>-<ts>.png, or 0 when there is no banner. */
const bannerStamp = (path: string | null) => Number(/-(\d{10,})\.png$/.exec(path ?? "")?.[1] ?? 0);

// GET /api/outreach/banner/<contactId>
//
// The banner that already exists, if one does. Cheap: one contact read, one lead read, one assets
// read — the DM card calls it per card, and only for cards that are actually workable.
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const unauth = await requireAuth();
  if (unauth) return unauth;
  try {
    const { id } = await ctx.params;
    const contact = await loadContact(id);
    if (!contact) return fail("no such contact", 404);
    const kit = await bannerKit(contact);
    const runs = await latestRuns([kindFor(id)]);
    const run = runs[kindFor(id)] ?? null;
    // ⚠ "status === running" IS NOT PROOF THE RUN IS ALIVE. The generation happens in-process; a
    // dev reload, an OOM kill or a crash leaves the row running forever and the card then shows a
    // spinner that never resolves and a button that never re-arms. Trust the HEARTBEAT instead —
    // the same rule activeRunId() uses to hand out the lock, so the card and the guard agree.
    return ok({ ok: true, ...kit, run, generating: runIsLive(run) });
  } catch (e) {
    return fail(e instanceof Error ? e.message : "could not read the banner", 500);
  }
}

// POST /api/outreach/banner/<contactId>
//
// Build the banner + DM kit for one contact.
//
// This runs the real pipeline: re-resolve the employer by its exact LinkedIn URL, derive their
// true brand palette, have the design pass lay out a bespoke banner, render it with puppeteer.
// That is a minute or more of work, so it is a DURABLE run — the response comes back with a run
// id and the card polls GET. A blocking fetch would lose the banner on any navigation, and the
// generation would keep burning enrichment credits with nothing to show for it.
//
// NOTHING HERE SENDS ANYTHING. It builds an image and a message for Adam to attach by hand.
// LinkedIn is never automated: four of the five account restrictions came from a headless browser
// touching the account, and this endpoint deliberately has no send path to reintroduce that.
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const unauth = await requireAuth();
  if (unauth) return unauth;
  try {
    const { id } = await ctx.params;
    const contact = await loadContact(id);
    if (!contact) return fail("no such contact", 404);

    const kind = kindFor(id);
    const existing = await activeRunId(kind);
    if (existing) return ok({ ok: true, runId: existing, alreadyRunning: true });

    // Resolve (or mint) the lead BEFORE the run starts, so a missing profile URL comes back as a
    // 400 the card can render inline rather than as a run that fails a minute later.
    const lead = await leadForGeneration(contact);

    // What the banner looks like BEFORE we start, so we can tell a real rebuild from a no-op.
    const before = bannerStamp((await bannerKit(contact)).banner);

    const { id: runId } = await startRun(kind, 1, `Banner for ${contact.full_name ?? "contact"}`);

    // ⚠ A RUN THAT NEVER BEATS LOSES ITS OWN LOCK. activeRunId() releases the guard after six
    // minutes of silence, and one banner is 4–8 minutes of art direction, copy, geometry and taste
    // gates — so a second click used to start a SECOND generation for the same contact, two
    // headless Chromes at once, which is how this machine ran itself out of memory. Beat once a
    // minute for as long as the work is really running.
    const beat = setInterval(() => {
      void updateRun(runId, { done: 0, total: 1, label: "Designing the banner…" });
    }, 60_000);
    if (typeof beat.unref === "function") beat.unref();

    void (async () => {
      try {
        const r = await generateBatch([lead.id]);
        // generateBatch does NOT throw when the design gates never pass — it logs and leaves the
        // old banner in place. Reporting "Banner built" there is a lie the card renders as success
        // next to an unchanged image, which is exactly how a failed banner looked like a working
        // one. Compare the stamp and say what actually happened.
        const after = bannerStamp((await bannerKit(contact)).banner);
        if (after > before) {
          await finishRun(runId, "done", { done: 1, total: 1, label: "Banner built" },
            { output: JSON.stringify(r) });
        } else {
          await finishRun(runId, "error", { done: 0, total: 1, label: "No banner" },
            { error: "The design never passed the layout and taste gates. Hit Generate again — each attempt re-rolls the art direction." });
        }
      } catch (e) {
        await finishRun(runId, "error", { done: 0, total: 1, label: "Banner failed" },
          { error: e instanceof Error ? e.message : "banner generation failed" });
      } finally {
        clearInterval(beat);
      }
    })();

    return NextResponse.json({ ok: true, runId, leadId: lead.id });
  } catch (e) {
    // A missing/unusable profile URL is the caller's problem to fix, not a server fault.
    const message = e instanceof Error ? e.message : "could not build the banner";
    return fail(message, /LinkedIn profile URL/.test(message) ? 400 : 500);
  }
}
