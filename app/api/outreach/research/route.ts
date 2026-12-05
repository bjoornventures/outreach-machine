import { NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { buildResearchReport, renderResearchMarkdown, researchHeadline } from "@/lib/outreach-research";
import { vaultPath } from "@/lib/runtime";

export const runtime = "nodejs";
export const maxDuration = 300;

// Same default the rest of the dashboard uses (lib/prospect-vault.ts) so one machine has one vault.
const VAULT = vaultPath();

// Beside the other outreach docs. ONE file, replaced every run — a dated file per week would be 52
// stale analyses a year, and the only one anybody reads is the newest.
const REPORT_DIR = path.join(VAULT, "Business", "Brand Marketing", "Outreach & Sales");
const REPORT_FILE = "Outreach Research.md";

/**
 * POST /api/outreach/research — run the weekly research loop.
 *
 * Token-gated, not session-gated: a launchd curl has no cookie. Same token as the autopilot.
 *
 * ⚠ Runs INLINE, unlike /api/outreach/cron. It is a handful of Supabase reads and some arithmetic —
 * seconds, not the fifteen-plus minutes a send batch takes — so the detached-run machinery would be
 * pure overhead, and the caller genuinely wants the answer in the response.
 *
 * ?days=N to change the window, ?write=0 to compute without touching the vault.
 */
export async function POST(req: Request) {
  return run(req);
}

/** GET does the same thing, so the report can be read from a browser without a session. */
export async function GET(req: Request) {
  return run(req);
}

async function run(req: Request) {
  const url = new URL(req.url);
  const token = req.headers.get("x-cron-token") ?? url.searchParams.get("token");
  if (!process.env.CRON_TOKEN || token !== process.env.CRON_TOKEN) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const days = Math.max(1, Math.min(90, Number(url.searchParams.get("days") ?? 7)));
  const write = url.searchParams.get("write") !== "0";

  let report;
  try {
    report = await buildResearchReport(days);
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "research failed" },
      { status: 500 },
    );
  }

  let written: string | null = null;
  let writeError: string | null = null;
  if (write) {
    try {
      fs.mkdirSync(REPORT_DIR, { recursive: true });
      const full = path.join(REPORT_DIR, REPORT_FILE);
      fs.writeFileSync(full, renderResearchMarkdown(report), "utf8");
      written = full;
    } catch (e) {
      // A failed vault write must not lose the analysis — it is returned either way, and the
      // headline still reaches the cron log. The vault lives under ~/Documents, which launchd
      // agents have historically been refused access to; that is a warning, not a failure.
      writeError = e instanceof Error ? e.message : String(e);
    }
  }

  return NextResponse.json({
    ok: true,
    headline: researchHeadline(report),
    notes: report.notes,
    written,
    writeError,
    report,
  });
}
