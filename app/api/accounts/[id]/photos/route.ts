import { route, ok } from "@/lib/api";
import { db } from "@/lib/db";

export const runtime = "nodejs";

function accountIdFrom(req: Request): string {
  const parts = new URL(req.url).pathname.split("/");
  return parts[parts.indexOf("accounts") + 1] ?? "";
}

export interface ClientPhoto {
  id: string; photo_id: string; source_name: string | null; drive_file_id: string | null; drive_url: string | null;
  width: number | null; height: number | null; orientation: string | null; taken_at: string | null;
  chapter: string | null; quality: number | null; use_for: string[]; tags: Record<string, unknown>; updated_at: string;
  thumb: string | null;   // Drive's own thumbnail (viewer must be signed in to a Google account that can open the file)
}

/** GET /api/accounts/:id/photos — the client's photo library (client_photos), newest first, plus chapter counts. */
export const GET = route(async (req) => {
  const id = accountIdFrom(req);
  const url = new URL(req.url);
  const chapter = url.searchParams.get("chapter");
  let q = db.from("client_photos")
    .select("id, photo_id, source_name, drive_file_id, drive_url, width, height, orientation, taken_at, chapter, quality, use_for, tags, updated_at")
    .eq("account_id", id).order("taken_at", { ascending: false, nullsFirst: false }).limit(2000);
  if (chapter) q = q.eq("chapter", chapter);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Omit<ClientPhoto, "thumb">[];
  const photos: ClientPhoto[] = rows.map((r) => ({ ...r, thumb: r.drive_file_id ? `https://drive.google.com/thumbnail?id=${r.drive_file_id}&sz=w480` : null }));
  const { data: all } = await db.from("client_photos").select("chapter, quality, drive_file_id").eq("account_id", id);
  const counts: Record<string, number> = {};
  let onDrive = 0;
  for (const r of (all ?? []) as { chapter: string | null; drive_file_id: string | null }[]) {
    counts[r.chapter ?? "untagged"] = (counts[r.chapter ?? "untagged"] ?? 0) + 1;
    if (r.drive_file_id) onDrive++;
  }
  const { data: folder } = await db.from("drive_folders").select("folder_url").eq("account_id", id).eq("name", "01 Brand/Photo Library").maybeSingle();
  return ok({ photos, counts, total: (all ?? []).length, onDrive, libraryFolderUrl: (folder as { folder_url: string | null } | null)?.folder_url ?? null });
});
