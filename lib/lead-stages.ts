// The Leads stage — everything that happens BEFORE anything is sent.
//
// WHY THIS MODULE EXISTS
//
// lib/funnel.ts already names the four stages a lead sits in (unscored → needs copy → weak fit →
// no channel) and counts them. What it does not do is hand you the PEOPLE in a stage, and every
// existing way of doing that reads the whole table: listContacts() uses fetchAllPages() on
// purpose, because its callers need the complete working set. The Leads page does not — it needs
// 50 rows and a total — and pointing it at listContacts() is exactly the mistake that made the
// old views take the better part of a minute on 1,453 live contacts. So the stage predicates live
// here once, applied to a PostgREST query rather than to an in-memory array, and both the page
// and the bulk runners share them.
//
// One definition, two shapes:
//   listLeadPage()   — a window of rows + an exact total, for the table.
//   pickForStage()   — the oldest N ids in a stage, for a bulk run.
//
// Keeping them in the same file is the point. When "unscored" changes meaning, the button and the
// table must change together or the button will process people the table never showed.

import { db } from "@/lib/db";
import type { Contact, ContactTier } from "@/lib/types";
import { CLOSED_CONTACT_STATUSES } from "@/lib/types";

/** PostgREST `in` list literal for the closed statuses. */
const CLOSED_LIST = "(" + (CLOSED_CONTACT_STATUSES as string[]).join(",") + ")";

export type LeadStage = "all" | "unscored" | "needs_copy" | "low_fit" | "no_channel" | "ready";

export const LEAD_STAGES: { key: LeadStage; label: string }[] = [
  { key: "all", label: "All live leads" },
  { key: "unscored", label: "Not scored yet" },
  { key: "needs_copy", label: "Scored, no copy" },
  { key: "low_fit", label: "Scored C — weak fit" },
  { key: "no_channel", label: "No email, no LinkedIn" },
  { key: "ready", label: "Scored + copy written" },
];

export type LeadSort = "score" | "created" | "name";

export interface LeadQuery {
  stage?: LeadStage;
  /** The LANE (standard | high_value) — NOT the fit grade. */
  tier?: ContactTier;
  /** The A/B/C FIT GRADE — NOT the lane. */
  scoreTier?: "A" | "B" | "C";
  q?: string;
  sort?: LeadSort;
  dir?: "asc" | "desc";
  offset?: number;
  limit?: number;
}

type Q = ReturnType<typeof baseQuery>;

/**
 * Live leads only: not parked, not finished with.
 *
 * `head` toggles between "give me the rows" and "give me only the count" — the stage-count strip
 * fires six of these at once and must not move six windows of row data to render six numbers.
 */
function baseQuery(head: boolean) {
  return db
    .from("contacts")
    .select("*", { count: "exact", ...(head ? { head: true } : {}) })
    .is("hold", null)
    .not("status", "in", CLOSED_LIST);
}

/** The stage predicates. This is the only place they are written down. */
function applyStage(q: Q, stage: LeadStage): Q {
  switch (stage) {
    case "unscored":
      return q.is("score", null);
    case "needs_copy":
      return q.not("score", "is", null).is("generated", null);
    case "low_fit":
      return q.eq("score_tier", "C");
    case "no_channel":
      return q.is("email", null).is("linkedin_url", null);
    case "ready":
      return q.not("score", "is", null).not("generated", "is", null);
    default:
      return q;
  }
}

function applyFilters(q: Q, opts: LeadQuery): Q {
  let out = applyStage(q, opts.stage ?? "all");
  // tier = lane, score_tier = fit grade. They are different axes and are never interchangeable;
  // conflating them is the single easiest mistake to make against this table.
  if (opts.tier) out = out.eq("tier", opts.tier);
  if (opts.scoreTier) out = out.eq("score_tier", opts.scoreTier);
  if (opts.q?.trim()) {
    // Strip the LIKE wildcards out of the user's text — otherwise a stray "%" turns a search
    // into a full scan that matches everyone.
    const term = `%${opts.q.trim().replace(/[%_]/g, "")}%`;
    out = out.or(`full_name.ilike.${term},company.ilike.${term},email.ilike.${term}`);
  }
  return out;
}

export interface LeadPage {
  contacts: Contact[];
  /** Total matching the filters — NOT the number returned. The table prints both. */
  total: number;
  offset: number;
  limit: number;
}

/** One window of leads, sorted, with the true total behind it. */
export async function listLeadPage(opts: LeadQuery = {}): Promise<LeadPage> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);
  const dir = opts.dir ?? (opts.sort === "name" ? "asc" : "desc");
  const asc = dir === "asc";

  let q = applyFilters(baseQuery(false), opts);
  if (opts.sort === "name") q = q.order("full_name", { ascending: asc, nullsFirst: false });
  else if (opts.sort === "created") q = q.order("created_at", { ascending: asc });
  // Default: fit score. nullsFirst:false keeps the unscored at the bottom of a score sort in both
  // directions — an unscored contact is not a zero-scoring one and must not read as the worst lead
  // in the list.
  else q = q.order("score", { ascending: asc, nullsFirst: false });

  const { data, error, count } = await q.range(offset, offset + limit - 1);
  if (error) throw new Error(`listLeadPage: ${error.message}`);
  return { contacts: (data ?? []) as Contact[], total: count ?? 0, offset, limit };
}

/** How many people are sitting in each stage right now. Counts only — six head reads. */
export async function stageCounts(): Promise<Record<LeadStage, number>> {
  const entries = await Promise.all(
    LEAD_STAGES.map(async ({ key }) => {
      const { count, error } = await applyStage(baseQuery(true), key);
      if (error) throw new Error(`stageCounts(${key}): ${error.message}`);
      return [key, count ?? 0] as const;
    })
  );
  return Object.fromEntries(entries) as Record<LeadStage, number>;
}

/**
 * The contacts a bulk run should work on.
 *
 * OLDEST FIRST, deliberately. A lead that has sat unscored for three weeks is the one at risk of
 * never being scored at all; scoring newest-first means the back of the queue is never reached.
 */
export async function pickForStage(stage: LeadStage, limit: number): Promise<Contact[]> {
  const { data, error } = await applyStage(baseQuery(false), stage)
    .order("created_at", { ascending: true })
    .range(0, Math.max(limit, 1) - 1);
  if (error) throw new Error(`pickForStage: ${error.message}`);
  return (data ?? []) as Contact[];
}

/**
 * Hydrate an explicit id list.
 *
 * Chunked at 100 because a PostgREST `in.()` filter is serialised into the URL, and 500 uuids is
 * a 19 KB query string — long enough to be rejected by the gateway rather than by us.
 */
export async function contactsByIds(ids: string[]): Promise<Contact[]> {
  const out: Contact[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.from("contacts").select("*").in("id", ids.slice(i, i + 100));
    if (error) throw new Error(`contactsByIds: ${error.message}`);
    out.push(...((data ?? []) as Contact[]));
  }
  return out;
}
