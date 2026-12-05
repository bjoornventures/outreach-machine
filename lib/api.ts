import { NextResponse } from "next/server";
import { isAuthed } from "./auth";
import { WorkerOnlyError } from "./runtime";

/** Guard a route handler — returns a 401 response if the session cookie is missing/invalid. */
export async function requireAuth(): Promise<NextResponse | null> {
  if (await isAuthed()) return null;
  return NextResponse.json({ error: "unauthorized" }, { status: 401 });
}

export function ok(data: unknown) {
  return NextResponse.json(data);
}

/**
 * Make an error readable before it reaches a page.
 *
 * When Supabase times out, its gateway answers with a full Cloudflare HTML error page, and
 * supabase-js hands that entire document over as `error.message`. It was rendered verbatim
 * into the UI — a screenful of `<!DOCTYPE html>` where a sentence belonged, with the actual
 * cause (522, connection timed out) buried in the middle of it.
 */
export function humanizeError(message: string): string {
  const m = message ?? "";
  if (!/<html|<!DOCTYPE/i.test(m)) return m.length > 500 ? `${m.slice(0, 500)}…` : m;

  const code = m.match(/\b(5\d{2}|4\d{2})\b/)?.[1];
  const title = m.match(/<title>([^<]{0,120})<\/title>/i)?.[1]?.trim();
  if (code === "522" || /connection timed out/i.test(m)) {
    return "The database took too long to answer (522). The query asked for too much at once — reload, and if it keeps happening the page needs a narrower query.";
  }
  if (code === "504" || /gateway time-?out/i.test(m)) {
    return "The database gateway timed out (504). Reload; if it persists the query is too large.";
  }
  return `The database returned an error page${code ? ` (${code})` : ""}${title ? `: ${title}` : ""}.`;
}

export function fail(message: string, status = 500) {
  return NextResponse.json({ error: humanizeError(message) }, { status });
}

/** Wrap an async handler with auth + uniform error handling. */
export function route(handler: (req: Request) => Promise<NextResponse>) {
  return async (req: Request) => {
    const unauth = await requireAuth();
    if (unauth) return unauth;
    try {
      return await handler(req);
    } catch (e) {
      // A worker-only action called on the hosted hub is not a failure: say where it runs.
      if (e instanceof WorkerOnlyError) {
        return NextResponse.json({ queued: false, reason: "worker", error: e.message }, { status: 202 });
      }
      // Every thrown error goes through fail(), so an HTML error page from the database
      // becomes one sentence rather than a screenful of markup.
      return fail(e instanceof Error ? e.message : "internal error");
    }
  };
}
