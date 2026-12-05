import { route, ok } from "@/lib/api";
import { db } from "@/lib/db";

export const runtime = "nodejs";

function accountIdFrom(req: Request): string {
  const parts = new URL(req.url).pathname.split("/");
  return parts[parts.indexOf("accounts") + 1] ?? "";
}

/** One item of the media brain: a client_media row (video / graphic / audio) or a client_photos row, same shape. */
export interface MediaItem {
  id: string; kind: "video" | "photo" | "graphic" | "audio"; source: string; name: string;
  orientation: string | null; place: string | null; category: string | null; shoot: string | null; taken_at: string | null;
  duration: number | null; width: number | null; height: number | null; description: string | null; tags: string[];
  quality: number | null; used_in: string | null; library_path: string | null;
  source_path: string | null; source_in: number | null; source_out: number | null; meta: Record<string, unknown>;
  drive_file_id: string | null; drive_url: string | null;
  thumb: string | null;     // Drive thumbnail (viewer signed in to a Google account that can open the file)
  preview: string | null;   // Drive's embeddable player / viewer
}

const thumb = (id: string | null, w = 480) => (id ? `https://drive.google.com/thumbnail?id=${id}&sz=w${w}` : null);
const ORIENT: Record<string, string> = { portrait: "portrait", landscape: "landscape", square: "square", horizontal: "landscape", vertical: "portrait" };

type MediaRow = {
  media_id: string; kind: MediaItem["kind"]; source: string; file_name: string; library_path: string | null; orientation: string | null;
  place: string | null; category: string | null; shoot: string | null; taken_at: string | null; duration: number | null;
  width: number | null; height: number | null; description: string | null; tags: string[] | null; quality: number | null;
  used_in: string | null; source_path: string | null; source_in: number | null; source_out: number | null; meta: Record<string, unknown> | null;
  drive_file_id: string | null; drive_url: string | null; poster_drive_id: string | null; updated_at: string;
};
type PhotoRow = {
  photo_id: string; source_name: string | null; local_path: string | null; drive_file_id: string | null; drive_url: string | null;
  width: number | null; height: number | null; orientation: string | null; taken_at: string | null; chapter: string | null;
  quality: number | null; use_for: string[] | null; tags: Record<string, unknown> | null;
};

/** GET /api/accounts/:id/media — every photo, video, graphic and audio file of the client, tags included. Filtering is client-side. */
export const GET = route(async (req) => {
  const id = accountIdFrom(req);
  const [{ data: media, error: mErr }, { data: photos, error: pErr }] = await Promise.all([
    db.from("client_media").select("*").eq("account_id", id).limit(10000),
    db.from("client_photos").select("photo_id, source_name, local_path, drive_file_id, drive_url, width, height, orientation, taken_at, chapter, quality, use_for, tags").eq("account_id", id).limit(5000),
  ]);
  if (mErr) throw new Error(mErr.message);
  if (pErr) throw new Error(pErr.message);
  const items: MediaItem[] = [];
  for (const r of (media ?? []) as MediaRow[]) {
    items.push({
      id: r.media_id, kind: r.kind, source: r.source, name: r.file_name, orientation: r.orientation ? ORIENT[r.orientation] ?? r.orientation : null,
      place: r.place, category: r.category, shoot: r.shoot, taken_at: r.taken_at ?? r.updated_at, duration: r.duration, width: r.width, height: r.height,
      description: r.description, tags: r.tags ?? [], quality: r.quality, used_in: r.used_in, library_path: r.library_path,
      source_path: r.source_path, source_in: r.source_in, source_out: r.source_out, meta: r.meta ?? {},
      drive_file_id: r.drive_file_id, drive_url: r.drive_url,
      thumb: thumb(r.poster_drive_id ?? r.drive_file_id),
      preview: r.drive_file_id ? `https://drive.google.com/file/d/${r.drive_file_id}/preview` : null,
    });
  }
  for (const p of (photos ?? []) as PhotoRow[]) {
    const t = p.tags ?? {};
    const str = (v: unknown) => (typeof v === "string" && v ? v : null);
    const tagWords = [str(t.mood), str(t.lighting), str(t.people)?.replace(/_/g, " "), ...(p.use_for ?? [])].filter(Boolean) as string[];
    items.push({
      id: p.photo_id, kind: "photo", source: "photo", name: p.source_name ?? p.photo_id, orientation: p.orientation,
      place: str(t.place), category: p.chapter, shoot: null, taken_at: p.taken_at, duration: null, width: p.width, height: p.height,
      description: [str(t.subject), str(t.setting)].filter(Boolean).join(" — ") || null, tags: tagWords, quality: p.quality,
      used_in: null, library_path: p.local_path, source_path: null, source_in: null, source_out: null, meta: t,
      drive_file_id: p.drive_file_id, drive_url: p.drive_url, thumb: thumb(p.drive_file_id),
      preview: p.drive_file_id ? `https://drive.google.com/file/d/${p.drive_file_id}/preview` : null,
    });
  }
  const { data: folders } = await db.from("drive_folders").select("name, folder_url").eq("account_id", id)
    .in("name", ["02 Raw/B-roll", "02 Raw/Footage", "01 Brand/Photo Library", "01 Brand/Graphics"]);
  return ok({ items, folders: Object.fromEntries(((folders ?? []) as { name: string; folder_url: string }[]).map((f) => [f.name, f.folder_url])) });
});
