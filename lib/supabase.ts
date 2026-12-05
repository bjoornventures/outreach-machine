import { createClient } from "@supabase/supabase-js";

// The client expects the bare project URL and appends /rest/v1 itself. Tolerate a pasted
// value that already includes the REST path or a trailing slash so a config slip can't 500.
function baseUrl(raw: string | undefined): string {
  const url = (raw || "https://placeholder.supabase.co").trim();
  return url.replace(/\/+$/, "").replace(/\/rest\/v1$/, "");
}

// A stalled connection (the Mac on Wi-Fi with no route, 29 Nov 2026) left every database call waiting forever: the loop's
// goal check sat two hours on one read. Every table call now gives up after 90 s and throws, so a script fails and says so.
// Storage (video uploads) keeps no limit: a large file can honestly take longer.
const DB_TIMEOUT_MS = 90_000;
function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (init?.signal || url.includes("/storage/v1/")) return fetch(input, init);
  return fetch(input, { ...init, signal: AbortSignal.timeout(DB_TIMEOUT_MS) });
}

// Server-only admin client (service-role key). Never import this from a client component —
// import shared types from "@/lib/types" instead.
export const supabaseAdmin = createClient(
  baseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL),
  process.env.SUPABASE_SERVICE_ROLE_KEY || "placeholder-key",
  { auth: { persistSession: false }, global: { fetch: fetchWithTimeout } }
);

/**
 * PostgREST caps every response at a fixed page size (1000 rows by default) and returns the first
 * page WITHOUT any error — a silent truncation. Once the leads table passed 1000 rows, whole-table
 * reads started seeing about 60% of the pipeline: the screenshot importer's name matcher couldn't
 * see leads in the tail, so 16 people who already had sourced rows (with profile URLs) were
 * re-inserted as name-only duplicates, and their banners would have been built from a company
 * guessed off the name alone.
 *
 * Use this for any read that isn't bounded by an id list or a small `.in(...)` batch. Takes a
 * FACTORY, not a builder: a PostgREST builder can't be safely re-executed, so each page needs a
 * freshly-built query.
 *
 *   const leads = await fetchAllPages<Lead>((from, to) =>
 *     supabaseAdmin.from("leads").select("*").range(from, to));
 *
 * `max` caps the total rows returned. Note that `.limit(n)` does NOT do this job: PostgREST clamps
 * every response to its page size, so `.limit(2000)` quietly returns 1000. Only paging gets past it.
 */
const PAGE_SIZE = 1000;
// The page factory's return type is deliberately loose. A PostgREST builder created with an
// explicit COLUMN LIST resolves to a narrowed row type, and its response union does not line up
// with a strict `{data: T[] | null; error: {message: string} | null}` — which pushed every caller
// toward `select("*")`. Reading whole rows to satisfy a type signature is how the migration page
// ended up pulling 20 MB of jsonb it never looked at, on a project that has already been taken
// down once by disk-IO exhaustion. Loosen the type; keep the projections.
export async function fetchAllPages<T>(
  page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
  opts: { max?: number } = {}
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; opts.max === undefined || from < opts.max; from += PAGE_SIZE) {
    const to = opts.max === undefined ? from + PAGE_SIZE - 1 : Math.min(from + PAGE_SIZE, opts.max) - 1;
    const { data, error } = await page(from, to);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < to - from + 1) break; // short page = end of the table
  }
  return opts.max === undefined ? out : out.slice(0, opts.max);
}

// Single source of truth for the data shapes lives in ./types (client-safe).
export * from "./types";
