import { route, ok, fail } from "@/lib/api";
import { isHosted } from "@/lib/runtime";
import { getAccount } from "@/lib/accounts";
import { getBrandKit, upsertBrandKit, enqueueBrandKitOrder, stageDone, STAGES, FORMAT_OPTIONS, type BrandKitPatch, type BrandKitJob } from "@/lib/brand-kit";
import { getQuestionnaireState } from "@/lib/onboarding/questionnaire";
import { ensureUploadFolder, getUploadFolder } from "@/lib/client-uploads";
// The env-only check: importing it from google-drive.ts pulled googleapis into every GET (~4 s cold).
import { driveConfigured } from "@/lib/onboarding/drive-config";
import { db } from "@/lib/db";

export const runtime = "nodejs";
export const maxDuration = 300;

function accountIdFrom(req: Request): string {
  const parts = new URL(req.url).pathname.split("/");
  return parts[parts.indexOf("accounts") + 1] ?? "";
}

/** GET /api/accounts/:id/brand-kit — the kit row, the stage list and which stages are done. */
type QState = { linked: boolean; submittedAt: string | null; submissionId: string | null; uploads: { photos: number; brand: number } };
type ContentState = { folders: { name: string; url: string }[]; counts: { horizontal: number | null; vertical: number | null; photos: number | null } };

/** Where the questionnaire stands, and what the client uploaded (counts by group), so the tab can
 *  say "submitted 25 Oct · 14 photos · 3 brand files" without a second page. */
async function questionnaireFor(id: string): Promise<QState | null> {
  try {
    const q = await getQuestionnaireState(id);
    if (!q) return null;
    const uploads = { photos: 0, brand: 0 };
    if (q.submissionId) {
      // Only the label: the counts are all this needs, not every column of every upload.
      const { data } = await db.from("material_uploads").select("label").eq("submission_id", q.submissionId);
      for (const u of (data ?? []) as { label: string | null }[]) uploads[u.label === "photos" ? "photos" : "brand"] += 1;
    }
    return { linked: Boolean(q.token), submittedAt: q.submittedAt, submissionId: q.submissionId, uploads };
  } catch { return null; /* the tab still renders */ }
}

/** The "Make content" panel: the client's Drive folders and library sizes, read where the format folders are.
 *  B-roll is counted per orientation: a 4:3 reel draws on the horizontal clips, a 9:16 one on the vertical. */
async function contentFor(id: string): Promise<ContentState> {
  try {
    const broll = (orientation: string) => db.from("client_media").select("*", { count: "exact", head: true }).eq("account_id", id).eq("source", "broll").eq("orientation", orientation);
    const [f, h, v, p] = await Promise.all([
      db.from("drive_folders").select("name, folder_url").eq("account_id", id).order("name"),
      broll("landscape"),
      broll("portrait"),
      db.from("client_photos").select("*", { count: "exact", head: true }).eq("account_id", id),
    ]);
    return {
      folders: ((f.data ?? []) as { name: string; folder_url: string | null }[]).filter((r) => r.folder_url).map((r) => ({ name: r.name, url: r.folder_url! })),
      counts: { horizontal: h.count ?? null, vertical: v.count ?? null, photos: p.count ?? null },
    };
  } catch { return { folders: [], counts: { horizontal: null, vertical: null, photos: null } }; /* the panel just shows fewer links */ }
}

export const GET = route(async (req) => {
  const id = accountIdFrom(req);
  // Every read at once: they are independent, and one after the other they added up to seconds.
  const [kit, questionnaire, upload, content] = await Promise.all([
    getBrandKit(id),
    questionnaireFor(id),
    getUploadFolder(id).catch(() => null),
    contentFor(id),
  ]);
  return ok({ kit, stages: STAGES, formats: FORMAT_OPTIONS, done: stageDone(kit), hosted: isHosted(), questionnaire, uploadFolderUrl: upload?.folderUrl ?? null, driveConfigured: driveConfigured(), content });
});

/** PUT — save inputs / tokens / notes / status, or append one rule ({ rule: "…" }). */
export const PUT = route(async (req) => {
  const id = accountIdFrom(req);
  const patch = (await req.json()) as BrandKitPatch;
  const kit = await upsertBrandKit(id, patch);
  return ok({ kit, done: stageDone(kit) });
});

/** POST { action: "propose" | "build" } — queue the heavy step; on the Mac, run it right away. */
export const POST = route(async (req) => {
  const id = accountIdFrom(req);
  const { action } = (await req.json()) as { action: BrandKitJob | "drive" };
  if (action === "drive") {
    // Create (or repair) the client's Drive upload folder right here: Drive API only, works hosted.
    try { const uf = await ensureUploadFolder(id); return ok({ uploadFolderUrl: uf.folderUrl }); }
    catch (e) { return fail((e as Error).message, 400); }
  }
  if (action !== "intake" && action !== "propose" && action !== "build") return fail("unknown action", 400);
  const account = await getAccount(id);
  if (!account) return fail("account not found", 404);
  const kit = await getBrandKit(id);
  if (action === "build" && !kit?.tokens) return fail("No tokens yet. Propose them or paste a brand.json first.", 400);
  if (action === "intake") {
    const q = await getQuestionnaireState(id);
    if (!q?.submissionId) return fail("No questionnaire answers yet. Create the questionnaire link at the top of their page and send it.", 400);
    await upsertBrandKit(id, { inputs: { submission_id: q.submissionId } });
  }
  const order = await enqueueBrandKitOrder(id, action, account.name);
  let ran: unknown = null;
  if (!isHosted()) {
    // The Mac answers the request itself: drain now so the UI sees progress instead of waiting for the hour.
    const { drainBrandKitOrders } = await import("@/lib/worker/brand-kit-jobs");
    ran = await drainBrandKitOrders(1);
  }
  return ok({ queued: true, order: order.id, ran, hosted: isHosted(), kit: await getBrandKit(id) });
});
