import { route, ok, fail } from "@/lib/api";
import { db } from "@/lib/db";

export const runtime = "nodejs";

// POST /api/content-plan/:id/thumbnail { fileName, size } → { signedUrl, publicUrl }
// The browser PUTs the image straight into Storage (Vercel caps request bodies at 4.5 MB). Same public bucket as the
// Dream 100 value videos; a thumbnail is public the day the video goes out anyway.
const BUCKET = "value-assets";
const MAX = 20 * 1024 * 1024;
const idOf = (req: Request) => new URL(req.url).pathname.match(/\/api\/content-plan\/([0-9a-f-]{36})/i)?.[1] ?? null;

export const POST = route(async (req) => {
  const id = idOf(req);
  if (!id) return fail("bad id", 400);
  const b = (await req.json().catch(() => ({}))) as { fileName?: string; size?: number };
  const size = Number(b.size ?? 0);
  if (!size) return fail("empty file", 400);
  if (size > MAX) return fail("That image is over 20 MB. Export it as a JPG or PNG under 2 MB (YouTube's own limit).", 413);
  const ext = (String(b.fileName ?? "").split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!["jpg", "jpeg", "png", "webp"].includes(ext)) return fail("Upload a JPG, PNG or WebP.", 400);
  const key = `content/${id}/thumbnail-${Date.now()}.${ext}`;
  const { data, error } = await db.storage.from(BUCKET).createSignedUploadUrl(key);
  if (error || !data) return fail(error?.message ?? "could not create upload url");
  return ok({ signedUrl: data.signedUrl, publicUrl: db.storage.from(BUCKET).getPublicUrl(key).data.publicUrl });
});
