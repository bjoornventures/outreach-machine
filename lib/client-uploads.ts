// The client's Drive upload folder: one place they can drop everything (photos are too big for the
// questionnaire's 100 MB browser uploads), shared by link so no Google account is needed.
//
//   Clients/<bucket>/<name>/00 Upload/{Photos of you, Brand material, Documents}
//
// The questionnaire page shows the link, the Overview and the Brand kit tab show it too, and the
// Mac worker's intake job pulls whatever landed there into the brand folder next to the form uploads.
// Idempotent: find-or-create at every level, recorded in `drive_folders` under "00 Upload/…".
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { db } from "@/lib/db";
// Only the env check is imported up front. googleapis loads when Drive is actually called, so a
// route that just reads the recorded folder (the Brand kit tab's GET) does not pay for it.
import { driveConfigured } from "@/lib/onboarding/drive-config";

const driveLib = () => import("@/lib/onboarding/google-drive");

export const UPLOAD_FOLDER = "00 Upload";
/** Subfolder → intake group. Documents count as brand material: guidelines, decks, bios. */
export const UPLOAD_GROUPS: Record<string, "photos" | "brand"> = { "Photos of you": "photos", "Brand material": "brand", "Documents": "brand" };

export interface UploadFolder { folderId: string; folderUrl: string; subfolders: Record<string, string> }
export interface PulledFile { group: "photos" | "brand"; name: string; path: string }

const url = (id: string) => `https://drive.google.com/drive/folders/${id}`;

/** The recorded upload folder, or null when it was never created. */
export async function getUploadFolder(accountId: string): Promise<UploadFolder | null> {
  const { data } = await db.from("drive_folders").select("name, folder_id").eq("account_id", accountId).like("name", `${UPLOAD_FOLDER}%`);
  const rows = (data ?? []) as { name: string; folder_id: string }[];
  const root = rows.find((r) => r.name === UPLOAD_FOLDER);
  if (!root) return null;
  const subfolders: Record<string, string> = {};
  for (const r of rows) if (r.name.startsWith(`${UPLOAD_FOLDER}/`)) subfolders[r.name.slice(UPLOAD_FOLDER.length + 1)] = r.folder_id;
  return { folderId: root.folder_id, folderUrl: url(root.folder_id), subfolders };
}

/** Create (or adopt) the upload folder and share it by link. Throws only when Drive is not configured or the client has no Drive folder. */
export async function ensureUploadFolder(accountId: string): Promise<UploadFolder> {
  // A folder that is already recorded needs no root-folder setting, only the Google login: return it first. The
  // hosted hub has the login but no GOOGLE_DRIVE_CLIENTS_FOLDER_ID, and it is where the client drops their files.
  const existing = await getUploadFolder(accountId);
  if (existing && Object.keys(UPLOAD_GROUPS).every((k) => existing.subfolders[k])) return existing;
  if (!driveConfigured()) throw new Error("Google Drive is not configured on this host");

  const { ensureFolder, getDrive } = await driveLib();
  const { provisionClient } = await import("@/lib/provision-client");
  await provisionClient(accountId);   // find-or-create the client tree; records drive_folder_id
  const { data } = await db.from("accounts").select("drive_folder_id").eq("id", accountId).single();
  const clientFolder = (data as { drive_folder_id: string | null } | null)?.drive_folder_id;
  if (!clientFolder) throw new Error("This account has no Drive folder yet (Drive step skipped during provisioning)");

  const up = await ensureFolder(UPLOAD_FOLDER, clientFolder);
  const subfolders: Record<string, string> = {};
  for (const name of Object.keys(UPLOAD_GROUPS)) subfolders[name] = (await ensureFolder(name, up.id)).id;

  // Anyone with the link can add files. Set every time: cheap, and it repairs a share someone removed.
  try {
    await getDrive().permissions.create({ fileId: up.id, requestBody: { role: "writer", type: "anyone" } });
  } catch (e) {
    console.error("upload folder share:", (e as Error).message);
  }

  const rows = [
    { account_id: accountId, name: UPLOAD_FOLDER, folder_id: up.id, folder_url: url(up.id) },
    ...Object.entries(subfolders).map(([name, id]) => ({ account_id: accountId, name: `${UPLOAD_FOLDER}/${name}`, folder_id: id, folder_url: url(id) })),
  ];
  const { error } = await db.from("drive_folders").upsert(rows, { onConflict: "account_id,name" });
  if (error) throw new Error(error.message);
  return { folderId: up.id, folderUrl: url(up.id), subfolders };
}

/** Pull every file from the upload subfolders into the intake dirs (skips files already there). Google Docs and Slides come down as PDF. */
export async function syncUploadFolder(accountId: string, dest: { photos: string; brand: string }): Promise<PulledFile[]> {
  if (!driveConfigured()) return [];
  const uf = await getUploadFolder(accountId);
  if (!uf) return [];
  const { getDrive, downloadDriveFile } = await driveLib();
  const drive = getDrive();
  const out: PulledFile[] = [];
  for (const [sub, group] of Object.entries(UPLOAD_GROUPS)) {
    const id = uf.subfolders[sub];
    if (!id) continue;
    const res = await drive.files.list({ q: `'${id}' in parents and trashed = false`, fields: "files(id, name, mimeType)", pageSize: 1000 });
    for (const f of res.data.files ?? []) {
      if (!f.id || f.mimeType === "application/vnd.google-apps.folder") continue;
      const isDoc = f.mimeType === "application/vnd.google-apps.document" || f.mimeType === "application/vnd.google-apps.presentation";
      if ((f.mimeType ?? "").startsWith("application/vnd.google-apps.") && !isDoc) continue;
      const safe = ((f.name ?? f.id) + (isDoc ? ".pdf" : "")).replace(/[^\w.\-]+/g, "_").slice(0, 120);
      const destPath = path.join(dest[group], `${f.id.slice(0, 8)}-${safe}`);
      if (!fs.existsSync(destPath)) {
        try {
          if (isDoc) {
            const r = await drive.files.export({ fileId: f.id, mimeType: "application/pdf" }, { responseType: "stream" });
            await pipeline(r.data as NodeJS.ReadableStream, fs.createWriteStream(destPath));
          } else await downloadDriveFile(f.id, destPath);
        } catch (e) { console.error("upload folder pull:", f.name, (e as Error).message); continue; }
      }
      out.push({ group, name: safe, path: destPath });
    }
  }
  return out;
}
