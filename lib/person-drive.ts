// Where a person's files go in Google Drive. One folder per person, the canonical tree
// (03 - CLIENT SUCCESS/00 - CLIENTS/{ACTIVE,INACTIVE,LEADS}/<name>/01 Brand … 06 Onboarding), never loose in 00 - CLIENTS.
//
// 25 Nov 2026, Adam: "tidy Google Drive, Blueprints into each person's folder … fix /concept so new ones land right;
// move the client story folders from the Desktop into each client's Drive folder and link them on the dashboard".
// Every Brand Blueprint Doc had been made straight into 00 - CLIENTS (the root env id), six of them loose beside the
// buckets, and he could not find one. The story gifts for warm people lived on his Desktop.
//
// Worker / script side only (googleapis).

import { db } from "@/lib/db";
import { ensureClientTree, ensureFolder, type DriveBucket } from "@/lib/onboarding/google-drive";
import { ensureAccountDrive } from "@/lib/provision-client";

/** The Brand Blueprint is the brand's strategy document: it lives with the brand. */
export const BLUEPRINT_SUBFOLDER = "01 Brand";
/** Story gifts (a story sequence made for their event), one folder per gift inside. */
export const STORIES_FOLDER = "Stories";

const folderUrl = (id: string) => `https://drive.google.com/drive/folders/${id}`;
const cleanName = (raw: string) => raw.replace(/[/\\:*?"<>|]/g, "-").replace(/\s+/g, " ").trim().slice(0, 80) || "Unknown";

/**
 * The folder a new Brand Blueprint Doc is created in: `<person>/01 Brand`. With an account, the account's own folder
 * (made or adopted, recorded); without one (an onboarding submission no account points at), found or made by name
 * under ACTIVE, since only a client fills in the onboarding questionnaire.
 */
export async function blueprintFolderFor(opts: { accountId?: string | null; name: string; bucket?: DriveBucket }): Promise<string> {
  const tree = opts.accountId
    ? await ensureAccountDrive(opts.accountId)
    : await ensureClientTree(cleanName(opts.name), opts.bucket ?? "ACTIVE");
  const id = tree.subfolders[BLUEPRINT_SUBFOLDER];
  if (!id) throw new Error(`no ${BLUEPRINT_SUBFOLDER} folder in ${opts.name}'s Drive folder`);
  return id;
}

/**
 * A person's own Drive folder. A contact with an account uses the account's (LEADS while a prospect, ACTIVE as a
 * client); a contact without one gets LEADS/<full name>, the same tree, so the account made later adopts it by name.
 * The ids are recorded on the contact (0078) so the card can link it.
 */
export async function ensureContactDrive(contactId: string): Promise<{ folderId: string; folderUrl: string; name: string }> {
  const { data, error } = await db.from("contacts")
    .select("id,full_name,drive_folder_id,drive_folder_url,accounts(id)").eq("id", contactId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error(`no contact ${contactId}`);
  const c = data as unknown as { full_name: string | null; drive_folder_id: string | null; drive_folder_url: string | null; accounts: { id: string } | { id: string }[] | null };
  const acc = Array.isArray(c.accounts) ? c.accounts[0] ?? null : c.accounts;
  const name = cleanName(c.full_name ?? "");
  const tree = acc ? await ensureAccountDrive(acc.id) : await ensureClientTree(name, "LEADS", c.drive_folder_id);
  if (tree.folderId !== c.drive_folder_id || c.drive_folder_url !== tree.folderUrl) {
    const { error: upErr } = await db.from("contacts").update({ drive_folder_id: tree.folderId, drive_folder_url: tree.folderUrl }).eq("id", contactId);
    if (upErr) throw new Error(upErr.message);
  }
  return { folderId: tree.folderId, folderUrl: tree.folderUrl, name };
}

/** `<person>/Stories`, made if missing and linked on the contact (stories_folder_url). */
export async function ensureStoriesFolder(contactId: string): Promise<{ id: string; url: string; personFolderUrl: string; name: string }> {
  const person = await ensureContactDrive(contactId);
  const { id } = await ensureFolder(STORIES_FOLDER, person.folderId);
  const url = folderUrl(id);
  const { error } = await db.from("contacts").update({ stories_folder_url: url }).eq("id", contactId);
  if (error) throw new Error(error.message);
  return { id, url, personFolderUrl: person.folderUrl, name: person.name };
}
