import { route, ok, fail } from "@/lib/api";
import { importAccepted, getAcceptMarker, parseNames } from "@/lib/accept-import";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * The paste-a-screenshot-of-your-connections importer.
 *
 * ⚠ THIS BACKEND ALREADY EXISTED AND HAD NO ROUTE AND NO UI. `importAccepted` — the whole
 * newest-first, screenshot-down-to-the-marker workflow Adam has used since before the dashboard —
 * was written, complete, and reachable from nothing. The only acceptance path with a UI was the
 * Connections.csv importer, which is a different (and slower) motion: export a file from LinkedIn,
 * wait for the email, upload it. This is the one he actually does.
 *
 * GET  → the marker: whose name to stop screenshotting at, and when it was set.
 * POST → { names, dryRun? }. Names, one per line, newest first, straight off the screenshot.
 *
 * Zero account risk: nothing here touches LinkedIn. It reads names he typed.
 */
export const GET = route(async () => {
  const { marker, at } = await getAcceptMarker();
  return ok({ ok: true, marker, at });
});

export const POST = route(async (req) => {
  const body = (await req.json().catch(() => ({}))) as { names?: string; dryRun?: boolean };
  const raw = body.names ?? "";
  if (!raw.trim()) return fail("paste the names from your connections list first", 400);

  // Parse before importing so an obviously-wrong paste (a URL blob, a CSV) fails loudly rather
  // than importing zero people and reporting success.
  if (!parseNames(raw).length) {
    return fail("no names found in that paste — one full name per line, newest first", 400);
  }

  const result = await importAccepted(raw, { dryRun: body.dryRun });
  return ok({ ok: true, result });
});
