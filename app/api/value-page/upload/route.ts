import { route, ok, fail } from "@/lib/api";
import { db } from "@/lib/db";
import { SLUG_RE } from "@/lib/value-page";

export const runtime = "nodejs";

/**
 * Where a screenshot or a mockup goes.
 *
 * The high-value page's blocks can hold images — a mockup of the site they should have, an
 * annotated shot of their ads, three of their posts rewritten. Those files have to be reachable by
 * a stranger's phone from a public page, and the two obvious shortcuts both fail: a Drive link
 * renders as a Google page, not an image, and a data: URI would put a megabyte of base64 into a
 * jsonb column that the page fetches on every request.
 *
 * So: Supabase Storage, one public bucket, and the block holds a URL like every other image on the
 * web. The dashboard writes with the SERVICE key; the public site only ever reads the resulting
 * public URL. The anon key the public site holds gains nothing from this route existing.
 */
export const BUCKET = "value-page-assets";

// Images and PDFs. Not "anything the browser will send" — this bucket is public, so the list is
// what the page can actually render, and everything else is a mistake worth catching here.
const TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "application/pdf": "pdf",
};

/** A full-page screenshot at 2x is comfortably under this; a video is not, and should not be here. */
const MAX_BYTES = 12 * 1024 * 1024;

export const POST = route(async (req) => {
  const form = await req.formData().catch(() => null);
  if (!form) return fail("Expected a file upload.", 400);

  const file = form.get("file");
  if (!(file instanceof File)) return fail("No file in the upload.", 400);

  const ext = TYPES[file.type];
  if (!ext) return fail(`${file.type || "That file type"} can't go on the page. PNG, JPG, WEBP, GIF, AVIF or PDF.`, 400);
  if (file.size > MAX_BYTES) {
    return fail(`That file is ${(file.size / 1024 / 1024).toFixed(1)} MB. The limit is ${MAX_BYTES / 1024 / 1024} MB — a screenshot should be well under it.`, 400);
  }

  // Group by slug so a page's files are findable, and so deleting a page later is one prefix.
  // An unsaved page has no slug yet; those land in _unfiled rather than being refused, because
  // refusing would mean Adam has to save an empty page before he can add the first screenshot.
  const rawSlug = String(form.get("slug") ?? "").trim();
  const folder = SLUG_RE.test(rawSlug) ? rawSlug : "_unfiled";

  // Random name, never the uploaded one: two "screenshot.png" files would collide, and an
  // attacker-shaped filename has no business in a public URL.
  const path = `${folder}/${crypto.randomUUID()}.${ext}`;

  const { error } = await db.storage.from(BUCKET).upload(path, file, {
    contentType: file.type,
    // Never overwrite. A random path makes a collision impossible anyway; this makes it loud if
    // that assumption ever stops holding.
    upsert: false,
    // These files are immutable — a new upload gets a new path — so they can be cached hard.
    cacheControl: "31536000",
  });
  if (error) {
    // The one failure worth naming: the bucket has to exist and be public before this works.
    if (/bucket/i.test(error.message)) {
      return fail(`Storage bucket "${BUCKET}" is missing. Create it in Supabase → Storage and mark it public.`, 500);
    }
    return fail(error.message, 500);
  }

  const { data } = db.storage.from(BUCKET).getPublicUrl(path);
  return ok({ url: data.publicUrl, path });
});
