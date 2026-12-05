import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { getSubmission } from "@/lib/onboarding-db";
import { isHosted } from "@/lib/runtime";
import { db } from "@/lib/db";
import fs from "fs";
import path from "path";

export const runtime = "nodejs";

// A generation that crashed mid-run leaves status="generating" with no reset. Treat a "generating"
// older than this window as dead so the card stops spinning and the Generate button re-enables.
const GENERATE_STALE_MS = 20 * 60 * 1000;

// Lists the brand-asset .md files generated so far for a submission, plus its status, so the path
// strip can rebuild progress after the user navigates away.
//
// Two sources: on the Mac the files are read from the vault folder the generation writes into; on
// the hosted hub (no vault) the same answer comes from the database: the status from the
// submission row, the Blueprint link from its drive_folder_url, and the files from the documents
// the generation copies onto the client's account.
export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const id = searchParams.get("submission_id");
  if (!id) return NextResponse.json({ error: "submission_id required" }, { status: 400 });

  const sub = await getSubmission(id);
  if (!sub) return NextResponse.json({ status: "unknown", files: [] });

  const stale = Date.now() - new Date(sub.updated_at).getTime() > GENERATE_STALE_MS;
  const generating = sub.status === "generating" && !stale;

  let files: string[] = [];
  let blueprintUrl: string | null = null;

  if (isHosted()) {
    blueprintUrl = sub.drive_folder_url ?? null;
    const { data: acc } = await db.from("accounts").select("id").eq("onboarding_submission_id", id).limit(1);
    const accountId = ((acc ?? []) as { id: string }[])[0]?.id;
    if (accountId) {
      const { data: docs } = await db.from("documents").select("title, vault_path")
        .eq("account_id", accountId).neq("status", "archived");
      files = ((docs ?? []) as { title: string; vault_path: string | null }[])
        .map((d) => (d.vault_path ? path.basename(d.vault_path) : `${d.title}.md`))
        .filter((f) => f.endsWith(".md"));
    }
  } else {
    // Loaded here, not at the top: the generator pulls in the vault and Drive code the hosted path never needs.
    const { onboardingContextDir, siblingSubmissions } = await import("@/lib/onboarding/generate-assets");
    const ctxDir = onboardingContextDir(sub, (await siblingSubmissions(sub)).length > 0);
    try {
      if (fs.existsSync(ctxDir)) files = fs.readdirSync(ctxDir).filter(f => f.endsWith(".md"));
      blueprintUrl = fs.readFileSync(path.join(ctxDir, "Brand Blueprint.url"), "utf8").trim();
    } catch {}
  }

  const finished = sub.status === "assets_generated" || sub.status === "converted";
  return NextResponse.json({
    status: sub.status,
    files,
    blueprintUrl,
    done: files.includes("Brand Concept.md") || (isHosted() && finished),
    generating,
    generationStalled: sub.status === "generating" && stale,
  });
}
