// Hosted hub vs Mac worker, at the door.
//
// The same codebase runs on Vercel (UI, database, portal) and on Adam's Mac (the worker: vault,
// Claude CLI, Puppeteer, LinkedIn browser, ffmpeg, long background runs). On the hosted copy the
// worker-only API routes must not even start: they would spawn processes that do not exist there,
// read a vault that is not mounted, or run for longer than a serverless function may. So they
// answer 202 with a reason, and the UI says "runs on the Mac worker". Nothing here applies on the
// worker itself. See lib/runtime.ts for the mode detection and the path helpers.
//
// Next 16 names this file proxy.ts (middleware.ts is the deprecated name). It runs on Node.

import { NextResponse, type NextRequest } from "next/server";

const hosted =
  process.env.HUB_MODE === "hosted" || (!process.env.HUB_MODE && Boolean(process.env.VERCEL));

/** Routes that only make sense on the worker, whatever the method. */
const WORKER_ONLY: RegExp[] = [
  /^\/api\/cron\/hourly(\/|$)/,
  /^\/api\/cron\/value(\/|$)/,
  /^\/api\/execute(\/|$)/,
  /^\/api\/sweep(\/|$)/,
  /^\/api\/meetings\/(scan|pull|process-pending)(\/|$)/,
  /^\/api\/meetings\/[^/]+\/(process|alessandro)(\/|$)/,
  /^\/api\/alessandro(\/|$)/,
  /^\/api\/outreach\/(cron|day|source|score|generate|banner|research)(\/|$)/,
  /^\/api\/linkedin\/(login|screenshots)(\/|$)/,
  /^\/api\/onboarding\/(generate|convert|meetings)(\/|$)/,
  /^\/api\/todos\/ingest(\/|$)/,
  /^\/api\/worker(\/|$)/,
  /^\/api\/local(\/|$)/,
  /^\/api\/sales-book(\/|$)/,
  // Content planner: the footage list reads the drive on the Mac.
  /^\/api\/content-plan\/footage(\/|$)/,
  /^\/api\/accounts\/[^/]+\/(assets\/generate|brand-assets(?!\/queue))(\/|$)/,
  // Content studio: everything that spawns, renders, uploads or reads the video projects.
  /^\/api\/content\/(agent\/run|broll|competitors\/scrape|editing|files\/stash|hooks\/(generate|match)|pipeline\/(generate|shotlist)|publish$|publish\/(?!status)|research\/(analyze-post|concepts|own\/patterns)|scheduler\/(regenerate-captions|thumbnail)|transcribe|trials\/variants\/generate|youtube\/(publish-bg|repurpose))(\/|$)/,
];

/**
 * Generating needs the Mac (Claude runs there), saving does not (7 Nov 2026: call-prep and concept were blocked for every method, so a
 * PATCH that only writes the database answered 202 on the hosted hub and the edits were silently lost). POST is the 202, the rest passes.
 */
const WORKER_ONLY_POST: RegExp[] = [
  /^\/api\/accounts\/[^/]+\/(concept|call-prep|overview|rank)(\/|$)/,
];

/** Mixed routes: reading is a database query, writing starts worker work. GET passes, the rest is 202. */
const WORKER_ONLY_UNLESS_GET: RegExp[] = [
  /^\/api\/content\/(clients|scripts|research|research\/own|trials\/batch)(\/|$)/,
];

function workerOnly(pathname: string, method: string): boolean {
  if (WORKER_ONLY.some((re) => re.test(pathname))) return true;
  if (method !== "GET" && WORKER_ONLY_UNLESS_GET.some((re) => re.test(pathname))) return true;
  if (method === "POST" && WORKER_ONLY_POST.some((re) => re.test(pathname))) return true;
  return false;
}

export default function proxy(request: NextRequest) {
  if (!hosted) return NextResponse.next();
  const { pathname } = request.nextUrl;
  if (!workerOnly(pathname, request.method)) return NextResponse.next();
  return NextResponse.json(
    {
      queued: false,
      reason: "worker",
      error: "This runs on the Mac worker, not on the hosted hub. Start it from the Mac, or wait for the hourly worker tick.",
    },
    { status: 202 },
  );
}

export const config = {
  matcher: ["/api/:path*"],
};
