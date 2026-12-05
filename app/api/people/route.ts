import { route, ok, fail } from "@/lib/api";
import { createPerson, listPeople, type PeopleFilters, type Relationship } from "@/lib/people";
import { queueValue } from "@/lib/value-actions";

export const runtime = "nodejs";

/** GET /api/people?q&relationship&dream100=1&tag&channel&minFit&limit&offset&stage=1&crm=1&lite=1
 *  lite=1 (⌘K): a quick lookup, no exact count, no next touch, only the Dream 100 and people who aren't raw leads. */
export const GET = route(async (req) => {
  const u = new URL(req.url);
  const g = (k: string) => u.searchParams.get(k);
  const f: PeopleFilters = {
    q: g("q") ?? undefined,
    relationship: (g("relationship") as Relationship | "all" | "default" | null) ?? "default",
    dream100: g("dream100") === "1",
    market: g("market") === "en" ? "en" : g("market") === "sv" ? "sv" : undefined,
    tag: g("tag") ?? undefined,
    channel: (g("channel") as PeopleFilters["channel"]) ?? undefined,
    minFit: g("minFit") ? Number(g("minFit")) : undefined,
    limit: g("limit") ? Number(g("limit")) : undefined,
    offset: g("offset") ? Number(g("offset")) : undefined,
    withStage: g("stage") === "1",
    crm: g("crm") === "1",
    lite: g("lite") === "1",
  };
  return ok(await listPeople(f));
});

/** POST /api/people — quick add. */
export const POST = route(async (req) => {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return fail("expected a JSON body", 400);
  const p = await createPerson(body);
  // on the Dream 100 = straight into Create value, like the sourcer's people (Adam, 30 Oct 2026: "make sure that the
  // people I add manually are in the video creation when I leave you overnight")
  if (p.dream100) await queueValue(p.id).catch(() => {});
  return ok(p);
});
