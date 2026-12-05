import { route, ok, fail } from "@/lib/api";
import { importAcceptance } from "@/lib/import-acceptance";

export const runtime = "nodejs";
export const maxDuration = 300;

// POST /api/outreach/acceptance  { csv: string, dryRun?: boolean }
//
// Zero account risk: this reads a file LinkedIn gave you, not the account. The per-profile
// degree poll it replaced is the behaviour that restricted the account four times.
export const POST = route(async (req) => {
  const body = (await req.json().catch(() => ({}))) as { csv?: string; dryRun?: boolean };
  if (!body.csv?.trim()) return fail("no CSV supplied", 400);
  const result = await importAcceptance(body.csv, { dryRun: body.dryRun });
  if (!result.parsed) {
    return fail("Could not find a connections header in that file — export Connections.csv from LinkedIn (Settings → Data privacy → Get a copy of your data).", 400);
  }
  return ok({ ok: true, result });
});
