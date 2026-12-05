import { route, ok, fail } from "@/lib/api";
import { db } from "@/lib/db";

export const runtime = "nodejs";

// POST /api/people/:id/value/upload { fileName, size, type } → { signedUrl, publicUrl }
// The browser PUTs the video straight into Storage (Vercel caps request bodies at 4.5 MB, so the
// file never passes through the hub). Bucket value-assets is public; the plan's limit is 50 MB.
const BUCKET = "value-assets";
const MAX = 50 * 1024 * 1024;
const idOf = (req: Request) => new URL(req.url).pathname.match(/\/api\/people\/([0-9a-f-]{36})/i)?.[1] ?? null;

export const POST = route(async (req) => {
  const id = idOf(req);
  if (!id) return fail("bad id", 400);
  const b = (await req.json().catch(() => ({}))) as { fileName?: string; size?: number; type?: string };
  const size = Number(b.size ?? 0);
  if (!size) return fail("empty file", 400);
  if (size > MAX) return fail(`That file is ${Math.round(size / 1048576)} MB; uploads stop at 50. Export smaller, or paste a Google Drive link instead.`, 413);
  const ext = (String(b.fileName ?? "").split(".").pop() || "mp4").toLowerCase().replace(/[^a-z0-9]/g, "") || "mp4";
  if (!["mp4", "mov", "webm", "m4v"].includes(ext)) return fail("Upload an mp4, mov or webm.", 400);
  const key = `${id}/video-${Date.now()}.${ext}`;
  const { data, error } = await db.storage.from(BUCKET).createSignedUploadUrl(key);
  if (error || !data) return fail(error?.message ?? "could not create upload url");
  return ok({ signedUrl: data.signedUrl, publicUrl: db.storage.from(BUCKET).getPublicUrl(key).data.publicUrl });
});
