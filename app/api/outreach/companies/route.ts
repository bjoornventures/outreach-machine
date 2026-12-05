import { route, ok } from "@/lib/api";
import { db } from "@/lib/db";
import { qualifyScore, storedQualification, type Qualification } from "@/lib/qualify";
import type { Contact, TouchChannel } from "@/lib/types";

export const runtime = "nodejs";

// The company view. There is no company table — every row in this database is a PERSON — so a
// "company" here is a grouping computed at read time over `contacts.company_domain`, falling back
// to `contacts.company` when the domain is null (664 of 3,137 contacts carry a domain today).
//
// WHY THIS IS PAGED THE HARD WAY. The obvious implementation is "read every contact, group in
// memory, return page N". That is a whole-table read on a nano instance that has already been
// taken offline once by disk-IO exhaustion, and /api/outreach/reconcile once pulled 20MB on every
// page load doing exactly this kind of thing. So instead:
//
//   1. Order by (company_domain, company, id) with nulls LAST. That ordering is itself the
//      grouping — every row of a company is contiguous, domain-bearing companies first.
//   2. Read forward in small chunks from a row-offset cursor, only until enough COMPLETE groups
//      have accumulated, then stop and hand back the offset where the next page starts.
//   3. Never select("*"). `contacts.raw` holds the full LinkedIn search payload — kilobytes per
//      row — and the only part of it this view wants is `raw.qualification`, so PostgREST is
//      asked for that one JSON key rather than the blob around it.
//
// The result is a bounded read per page (~200-400 rows of ~12 short columns) no matter how big
// the table gets.

/**
 * Rows pulled per database round trip, sized off the page.
 *
 * Measured on the live table: 3,045 contacts with an employer collapse into 2,544 companies, so a
 * company averages 1.2 people. A chunk of `limit + 8` therefore fills a 25-company page on the
 * first trip in the common case while reading ~33 rows instead of the 200 a fixed chunk read —
 * and every one of those rows is egress nobody looked at.
 */
const chunkFor = (limit: number) => limit + 8;
/** A hard stop on round trips per page, so one enormous company cannot turn a page into a scan. */
const MAX_CHUNKS = 8;
/** People listed on a card. The COUNT is always the full group; this caps what is rendered. */
const MAX_PEOPLE = 12;

/** The exact columns this view needs. Anything added here is paid for on every page. */
const COLS = [
  "id", "full_name", "title", "company", "company_domain", "org_number",
  "country", "location", "linkedin_url", "email", "status", "tier", "score_tier",
  "loom_sent_at", "replied_at", "booked_at",
  // JSON sub-selects: the two keys wanted out of two columns that are otherwise blobs.
  "qualification:raw->qualification",
  "revenue_ksek:registry->revenue_ksek",
  "employees:registry->employees",
].join(",");

interface Row {
  id: string;
  full_name: string | null;
  title: string | null;
  company: string | null;
  company_domain: string | null;
  org_number: string | null;
  country: string | null;
  location: string | null;
  linkedin_url: string | null;
  email: string | null;
  status: string;
  tier: string;
  score_tier: string | null;
  loom_sent_at: string | null;
  replied_at: string | null;
  booked_at: string | null;
  qualification: Qualification | null;
  revenue_ksek: number | null;
  employees: number | null;
}

export interface CompanyPerson {
  id: string;
  name: string;
  title: string | null;
  status: string;
  tier: string;
  score_tier: string | null;
  /** Channel PRESENCE, not the address. The card answers "can he be reached there", and the
   *  dashboard has no LinkedIn or Instagram send button — four account restrictions on record. */
  has_linkedin: boolean;
  has_email: boolean;
  loom_sent_at: string | null;
  replied_at: string | null;
  booked_at: string | null;
  /** The soonest pending touch that has a date on it. null = nothing scheduled for this person. */
  next: { channel: TouchChannel; label: string; due_at: string } | null;
}

export interface CompanyCard {
  /** The grouping key — the domain, or the lowercased company name when there is no domain. */
  key: string;
  name: string;
  domain: string | null;
  org_number: string | null;
  location: string | null;
  country: string | null;
  people: number;
  /** True when the group was cut off by MAX_PEOPLE — `people` is still the real count. */
  truncated: boolean;
  /**
   * Qualification, from lib/qualify.ts. TODAY THIS IS NULL FOR EVERY COMPANY — Phase 1 has not
   * run, so no contact carries `raw.qualification` yet. The card is built to read correctly with
   * it absent rather than to show off a value that does not exist.
   */
  qualification: Qualification | null;
  /** qualifyScore() of the above, 0-10, or null when the qualification says nothing. */
  score: number | null;
  /** Swedish filed accounts, when the registry lookup has run. Also empty everywhere today. */
  registry: { revenue_ksek: number | null; employees: number | null } | null;
  reached: { linkedin: number; email: number; replied: number; loom: number; booked: number };
  /** The soonest pending dated touch anywhere in the company — "what is next here". */
  next: { channel: TouchChannel; label: string; due_at: string; who: string } | null;
  persons: CompanyPerson[];
}

export interface CompaniesPage {
  ok: true;
  companies: CompanyCard[];
  /** Opaque. Pass it straight back as ?cursor= to get the next page. */
  cursor: string | null;
  /** How many contact rows this page actually read, so the cost is visible rather than assumed. */
  rows_read: number;
}

function decodeCursor(raw: string | null): number {
  if (!raw) return 0;
  const n = Number(Buffer.from(raw, "base64url").toString("utf8"));
  return Number.isFinite(n) && n >= 0 ? n : 0;
}
const encodeCursor = (offset: number) => Buffer.from(String(offset)).toString("base64url");

function groupKey(r: Row): string {
  return (r.company_domain?.trim().toLowerCase() || r.company?.trim().toLowerCase() || "").slice(0, 200);
}

/**
 * One page of companies.
 *
 * Exported separately from the handler so it can be exercised against the live database by a
 * script without going through the auth cookie — the shape of this response has to be provable.
 */
export async function loadCompanies(opts: {
  cursor?: string | null;
  q?: string | null;
  limit?: number;
}): Promise<CompaniesPage> {
  const limit = Math.max(1, Math.min(opts.limit ?? 25, 50));
  const start = decodeCursor(opts.cursor ?? null);
  // PostgREST's `or=` filter is a comma-separated s-expression, so a comma, a bracket or a
  // wildcard typed into the search box would be parsed as filter syntax rather than as text.
  // Stripped rather than escaped: nobody searches for a company by punctuation.
  const q = (opts.q ?? "").replace(/[,()*%\\]/g, " ").trim().slice(0, 80);

  // Ordered groups, read forward in chunks. `nullsFirst: false` matters twice over: it keeps the
  // 664 domain-bearing contacts at the front (the ones worth looking at), and it means the
  // ordering never interleaves a null between two rows of the same company.
  const rows: Row[] = [];
  let offset = start;
  let exhausted = false;

  const chunk = chunkFor(limit);
  for (let i = 0; i < MAX_CHUNKS; i++) {
    let sel = db.from("contacts").select(COLS)
      .or("company_domain.not.is.null,company.not.is.null")   // a person with no employer is not a company
      .order("company_domain", { ascending: true, nullsFirst: false })
      .order("company", { ascending: true, nullsFirst: false })
      .order("id", { ascending: true })
      .range(offset, offset + chunk - 1);
    if (q) sel = sel.or(`company.ilike.%${q}%,company_domain.ilike.%${q}%`);

    const { data, error } = await sel;
    if (error) throw new Error(error.message);
    const batch = (data ?? []) as unknown as Row[];
    rows.push(...batch);
    offset += batch.length;
    if (batch.length < chunk) { exhausted = true; break; }

    // Enough for `limit` groups PLUS one more, which is how we know the last complete group ends.
    const keys = new Set(rows.map(groupKey));
    if (keys.size > limit) break;
  }

  // Slice off the trailing group unless the table ran out — it may continue into the next chunk,
  // and a company split across two pages is a company whose headcount reads wrong on both.
  const keysInOrder: string[] = [];
  for (const r of rows) { const k = groupKey(r); if (keysInOrder[keysInOrder.length - 1] !== k) keysInOrder.push(k); }

  // …unless the trailing group is the ONLY group, in which case dropping it would return an empty
  // page with no cursor and the view would stall forever on a single very large company.
  const completeGroups = exhausted ? limit : Math.max(1, Math.min(limit, keysInOrder.length - 1));
  const keep = new Set(keysInOrder.slice(0, completeGroups));
  // Taken as a strict PREFIX, not a filter. The cursor is a row offset, so the page has to be the
  // first N rows of the ordering and nothing else — a filter would silently pull in a later row
  // that happened to share a key and put the next page's offset out by that many rows.
  let cut = 0;
  while (cut < rows.length && keep.has(groupKey(rows[cut]))) cut++;
  const paged = rows.slice(0, cut);
  const nextOffset = start + paged.length;
  const more = !exhausted || rows.length > paged.length;

  // Touches for the people on this page only, and only the ones that are still pending AND dated.
  // Batched at 100 ids: `.in()` with thousands of UUIDs builds a URL long enough that PostgREST
  // rejects the request outright, which is a failure mode this codebase has already paid for.
  const nextByContact = new Map<string, { channel: TouchChannel; label: string; due_at: string }>();
  const ids = paged.map((r) => r.id);
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.from("touches")
      .select("contact_id,channel,label,due_at")
      .in("contact_id", ids.slice(i, i + 100))
      .eq("status", "pending")
      .not("due_at", "is", null)
      .order("due_at", { ascending: true });
    if (error) throw new Error(error.message);
    for (const t of (data ?? []) as { contact_id: string; channel: TouchChannel; label: string; due_at: string }[]) {
      // Ordered by due_at, so the first one seen for a contact is that contact's next step.
      if (!nextByContact.has(t.contact_id)) nextByContact.set(t.contact_id, { channel: t.channel, label: t.label, due_at: t.due_at });
    }
  }

  const byKey = new Map<string, Row[]>();
  for (const r of paged) {
    const k = groupKey(r);
    const list = byKey.get(k);
    if (list) list.push(r); else byKey.set(k, [r]);
  }

  const companies: CompanyCard[] = [];
  for (const [key, group] of byKey) {
    const persons: CompanyPerson[] = group.slice(0, MAX_PEOPLE).map((r) => ({
      id: r.id,
      name: r.full_name ?? "(no name)",
      title: r.title,
      status: r.status,
      tier: r.tier,
      score_tier: r.score_tier,
      has_linkedin: Boolean(r.linkedin_url),
      has_email: Boolean(r.email),
      loom_sent_at: r.loom_sent_at,
      replied_at: r.replied_at,
      booked_at: r.booked_at,
      next: nextByContact.get(r.id) ?? null,
    }));

    // The best qualification anyone at the company carries. It is a judgement about the COMPANY,
    // so whichever contact happens to hold it speaks for all of them; the highest score wins so
    // one stale "unknown" cannot bury a real verdict.
    let qualification: Qualification | null = null;
    let score: number | null = null;
    for (const r of group) {
      const stored = storedQualification({ raw: { qualification: r.qualification } } as Pick<Contact, "raw">);
      if (!stored) continue;
      const s = qualifyScore(stored);
      if (qualification === null || (s ?? -1) > (score ?? -1)) { qualification = stored; score = s; }
    }

    const reg = group.find((r) => r.revenue_ksek != null || r.employees != null);

    // Soonest next step across everyone here, and WHO owes it. "We've done LinkedIn at this
    // company, now email the others" is only legible if the card says whose turn it is.
    let next: CompanyCard["next"] = null;
    for (const p of persons) {
      if (!p.next) continue;
      if (!next || p.next.due_at < next.due_at) next = { ...p.next, who: p.name };
    }

    const first = group[0];
    companies.push({
      key,
      name: group.find((r) => r.company)?.company ?? first.company_domain ?? key,
      domain: first.company_domain,
      org_number: group.find((r) => r.org_number)?.org_number ?? null,
      location: group.find((r) => r.location)?.location ?? null,
      country: group.find((r) => r.country)?.country ?? null,
      people: group.length,
      truncated: group.length > MAX_PEOPLE,
      qualification,
      score,
      registry: reg ? { revenue_ksek: reg.revenue_ksek, employees: reg.employees } : null,
      reached: {
        linkedin: group.filter((r) => r.linkedin_url).length,
        email: group.filter((r) => r.email).length,
        replied: group.filter((r) => r.replied_at).length,
        loom: group.filter((r) => r.loom_sent_at).length,
        booked: group.filter((r) => r.booked_at).length,
      },
      next,
      persons,
    });
  }

  return {
    ok: true,
    companies,
    cursor: more && companies.length ? encodeCursor(nextOffset) : null,
    rows_read: rows.length,
  };
}

// GET /api/outreach/companies?cursor=&q=&limit=
export const GET = route(async (req) => {
  const p = new URL(req.url).searchParams;
  return ok(await loadCompanies({
    cursor: p.get("cursor"),
    q: p.get("q"),
    limit: p.get("limit") ? Number(p.get("limit")) : undefined,
  }));
});
