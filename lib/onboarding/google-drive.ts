import { google, docs_v1 } from 'googleapis'
import fs from 'fs'
import { pipeline } from 'stream/promises'

const CLIENTS_FOLDER_ID = process.env.GOOGLE_DRIVE_CLIENTS_FOLDER_ID!

function getAuth() {
  const oauth2 = new google.auth.OAuth2(
    process.env.GOOGLE_OAUTH_CLIENT_ID!,
    process.env.GOOGLE_OAUTH_CLIENT_SECRET!,
  )
  oauth2.setCredentials({
    refresh_token: process.env.GOOGLE_OAUTH_REFRESH_TOKEN!,
  })
  return oauth2
}

export function getDrive() {
  return google.drive({ version: 'v3', auth: getAuth() })
}

// ── Drive browsing + download (Editing-tab clip picker) ──────────────────────
export interface DriveEntry { id: string; name: string; mimeType: string; size: number; isFolder: boolean }

/**
 * List one Drive folder's subfolders + video files (for the Editing-tab Drive browser).
 * Returns the folder's own name + parent ids so the UI can render a breadcrumb / "up".
 */
export async function listDriveFolder(folderId: string): Promise<{ name: string; parents: string[]; entries: DriveEntry[] }> {
  const drive = getDrive()
  let name = 'My Drive'
  let parents: string[] = []
  if (folderId && folderId !== 'root') {
    try {
      const meta = await drive.files.get({ fileId: folderId, fields: 'id, name, parents' })
      name = meta.data.name ?? name
      parents = meta.data.parents ?? []
    } catch {}
  }
  const id = folderId || 'root'
  const res = await drive.files.list({
    q: `'${id}' in parents and trashed = false`,
    fields: 'files(id, name, mimeType, size)',
    orderBy: 'folder, name',
    pageSize: 1000,
  })
  const entries: DriveEntry[] = (res.data.files ?? [])
    .filter(f => f.mimeType === 'application/vnd.google-apps.folder' || (f.mimeType ?? '').startsWith('video/'))
    .map(f => ({
      id: f.id!,
      name: f.name ?? f.id!,
      mimeType: f.mimeType ?? '',
      size: Number(f.size ?? 0),
      isFolder: f.mimeType === 'application/vnd.google-apps.folder',
    }))
  return { name, parents, entries }
}

/** Stream a Drive file's bytes to a local path on disk. */
export async function downloadDriveFile(fileId: string, destPath: string): Promise<void> {
  const drive = getDrive()
  const res = await drive.files.get({ fileId, alt: 'media' }, { responseType: 'stream' })
  await pipeline(res.data as NodeJS.ReadableStream, fs.createWriteStream(destPath))
}

function getDocs() {
  return google.docs({ version: 'v1', auth: getAuth() })
}

async function createFolder(name: string, parentId: string): Promise<string> {
  const drive = getDrive()
  const res = await drive.files.create({
    requestBody: {
      name,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [parentId],
    },
    fields: 'id',
  })
  return res.data.id!
}

// createClientFolder() lived here. It built the SECOND, conflicting client tree described above
// and had no callers left; ensureClientTree() is the one tree now. Removed rather than deprecated,
// because a second folder-maker that still compiles is a second folder-maker someone will call.

/**
 * Upload text content as a Google Doc to a specific folder in Drive.
 * Drive auto-converts plain text to a native Google Doc.
 */
export async function uploadMarkdownToDrive(
  content: string,
  fileName: string,
  folderId: string
): Promise<string> {
  const drive = getDrive()
  const { Readable } = await import('stream')
  const stream = Readable.from([Buffer.from(content, 'utf-8')])
  const docName = fileName.replace(/\.md$/, '')

  const res = await drive.files.create({
    requestBody: {
      name: docName,
      mimeType: 'application/vnd.google-apps.document',
      parents: [folderId],
    },
    media: {
      mimeType: 'text/plain',
      body: stream,
    },
    fields: 'id, webViewLink',
  })

  return res.data.webViewLink || `https://docs.google.com/document/d/${res.data.id}`
}

/**
 * Upload a binary file (audio, image, video) to a folder in Drive.
 */
export async function uploadFileToDrive(
  buffer: Buffer,
  fileName: string,
  mimeType: string,
  folderId: string
): Promise<{ id: string; webViewLink: string }> {
  const drive = getDrive()
  const { Readable } = await import('stream')
  const stream = Readable.from([buffer])

  const res = await drive.files.create({
    requestBody: {
      name: fileName,
      parents: [folderId],
    },
    media: {
      mimeType,
      body: stream,
    },
    fields: 'id, webViewLink',
  })

  return {
    id: res.data.id!,
    webViewLink: res.data.webViewLink || `https://drive.google.com/file/d/${res.data.id}`,
  }
}

/**
 * Open a resumable upload session for ONE file in a folder and return its URL. The browser sends
 * the bytes straight to Google with that URL (Vercel's request limit is 4.5 MB, a client's video is
 * gigabytes). The URL can do nothing but finish this one file, so it is safe to hand to the page.
 * `origin` must be the page's origin: Google only answers the browser's PUT for the origin that
 * opened the session.
 */
export async function startResumableUpload(
  fileName: string, mimeType: string, size: number, folderId: string, origin: string,
): Promise<string> {
  const { token } = await getAuth().getAccessToken()
  if (!token) throw new Error('No Google access token')
  const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': mimeType,
      'X-Upload-Content-Length': String(size),
      Origin: origin,
    },
    body: JSON.stringify({ name: fileName, parents: [folderId] }),
  })
  const url = res.headers.get('location')
  if (!res.ok || !url) throw new Error(`Drive upload session: ${res.status} ${(await res.text()).slice(0, 200)}`)
  return url
}

/**
 * Finds the ID of a named subfolder within a parent folder.
 * Returns null if not found.
 */
export async function findSubfolderByName(
  parentId: string,
  name: string
): Promise<string | null> {
  const drive = getDrive()
  const res = await drive.files.list({
    q: `'${parentId}' in parents and name = '${name.replace(/'/g, "\\'")}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
    fields: 'files(id, name)',
    pageSize: 1,
  })
  return res.data.files?.[0]?.id ?? null
}

/**
 * Creates a Google Doc from HTML content.
 * Drive automatically converts the HTML to a native Google Doc format.
 * Returns the Google Doc's webViewLink.
 */
export async function createGoogleDoc(
  htmlContent: string,
  fileName: string,
  folderId: string
): Promise<string> {
  const drive = getDrive()
  const { Readable } = await import('stream')
  const stream = Readable.from([Buffer.from(htmlContent, 'utf-8')])

  const res = await drive.files.create({
    requestBody: {
      name: fileName,
      mimeType: 'application/vnd.google-apps.document',
      parents: [folderId],
    },
    media: {
      mimeType: 'text/html',
      body: stream,
    },
    fields: 'id, webViewLink',
  })

  return res.data.webViewLink || `https://docs.google.com/document/d/${res.data.id}`
}

// ─── Google Docs template helpers ────────────────────────────────────────────

/**
 * Accepts either a bare Google Docs file ID or a full Docs URL
 * (e.g. `https://docs.google.com/document/d/ABC123.../edit`) and
 * returns the bare ID. Whitespace-trimmed.
 */
export function extractDocId(input: string | undefined | null): string | null {
  if (!input) return null
  const trimmed = input.trim()
  if (!trimmed) return null
  const match = trimmed.match(/\/d\/([a-zA-Z0-9_-]+)/)
  if (match) return match[1]
  // Strip any trailing query/fragment if someone pasted a weird URL
  return trimmed.replace(/[?#].*$/, '')
}

/**
 * Copies a Google Doc template into a target folder, renaming it.
 * Requires Docs API scope on the OAuth refresh token.
 */
export async function copyDocToFolder(
  templateId: string,
  newName: string,
  folderId: string
): Promise<{ docId: string; webViewLink: string }> {
  const drive = getDrive()

  // Copy the file. Drive ignores `parents` on copy, so we move in a follow-up.
  const copy = await drive.files.copy({
    fileId: templateId,
    requestBody: { name: newName },
    fields: 'id, parents',
  })

  const docId = copy.data.id!
  const previousParents = (copy.data.parents ?? []).join(',')

  await drive.files.update({
    fileId: docId,
    addParents: folderId,
    removeParents: previousParents || undefined,
    fields: 'id, parents, webViewLink',
  })

  const meta = await drive.files.get({
    fileId: docId,
    fields: 'webViewLink',
  })

  return {
    docId,
    webViewLink: meta.data.webViewLink ?? `https://docs.google.com/document/d/${docId}`,
  }
}

/**
 * Replace simple `{{PLACEHOLDER}}`-style strings across a Google Doc
 * (headers, body, footers all included).
 */
export async function replaceDocPlaceholders(
  docId: string,
  replacements: Record<string, string>
): Promise<void> {
  const docs = getDocs()
  const requests: docs_v1.Schema$Request[] = Object.entries(replacements).map(
    ([find, replace]) => ({
      replaceAllText: {
        containsText: { text: find, matchCase: true },
        replaceText: replace,
      },
    })
  )

  if (requests.length === 0) return
  await docs.documents.batchUpdate({
    documentId: docId,
    requestBody: { requests },
  })
}

/**
 * Deletes all body content from a Google Doc, leaving a single empty
 * paragraph so the document stays valid. Page setup, default fonts,
 * headers, and footers are preserved (they live outside the body).
 *
 * Returns the index at which new content should be inserted (always 1
 * for a freshly-cleared doc).
 */
export async function clearDocBody(docId: string): Promise<number> {
  const docs = getDocs()
  const doc = await docs.documents.get({ documentId: docId })
  const content = doc.data.body?.content ?? []

  let firstStart: number | null = null
  let lastEnd = 0
  for (const el of content) {
    if (!el.paragraph && !el.table) continue
    if (firstStart === null && typeof el.startIndex === 'number') {
      firstStart = el.startIndex
    }
    if (typeof el.endIndex === 'number') {
      lastEnd = Math.max(lastEnd, el.endIndex)
    }
  }

  if (firstStart === null || lastEnd <= firstStart + 1) {
    // Body is already empty (or has only one paragraph with one \n).
    return firstStart ?? 1
  }

  // Keep the trailing \n of the last paragraph so the doc remains valid.
  const deleteEnd = lastEnd - 1

  await docs.documents.batchUpdate({
    documentId: docId,
    requestBody: {
      requests: [
        {
          deleteContentRange: {
            range: { startIndex: firstStart, endIndex: deleteEnd },
          },
        },
      ],
    },
  })

  return firstStart
}

/**
 * Fetches the plain-text body of a Google Doc for use as a prompt reference.
 */
export async function readDocPlainText(docId: string): Promise<string> {
  const docs = getDocs()
  const res = await docs.documents.get({ documentId: docId })
  const content = res.data.body?.content ?? []
  const parts: string[] = []

  for (const el of content) {
    const para = el.paragraph
    if (!para?.elements) continue
    for (const run of para.elements) {
      if (run.textRun?.content) parts.push(run.textRun.content)
    }
  }

  return parts.join('').replace(/\u000b/g, '\n').trim()
}

interface PlaceholderLocation {
  /** Start index of the placeholder text */
  startIndex: number
  /** End index of the placeholder text */
  endIndex: number
  /** True if the placeholder occupies its own paragraph */
  isOwnParagraph: boolean
  /** Paragraph boundaries including trailing newline (used when deleting the whole paragraph) */
  paragraphStart: number
  paragraphEnd: number
}

async function findPlaceholderLocation(
  docId: string,
  placeholder: string
): Promise<PlaceholderLocation | null> {
  const docs = getDocs()
  const doc = await docs.documents.get({ documentId: docId })
  const content = doc.data.body?.content ?? []

  for (const el of content) {
    const para = el.paragraph
    if (!para?.elements) continue
    const paragraphStart = el.startIndex ?? 0
    const paragraphEnd = el.endIndex ?? paragraphStart
    let paragraphText = ''
    for (const run of para.elements) {
      paragraphText += run.textRun?.content ?? ''
    }
    const idx = paragraphText.indexOf(placeholder)
    if (idx === -1) continue

    const startIndex = paragraphStart + idx
    const endIndex = startIndex + placeholder.length
    const strippedParagraph = paragraphText.replace(/\n$/, '')
    const isOwnParagraph = strippedParagraph.trim() === placeholder
    return { startIndex, endIndex, isOwnParagraph, paragraphStart, paragraphEnd }
  }

  return null
}

/**
 * Inserts a sequence of Docs API requests at a `{{PLACEHOLDER}}` location
 * and removes the placeholder. The caller supplies a builder that returns the
 * requests to insert at the location's start index.
 *
 * If the placeholder has its own paragraph, the whole paragraph (including its
 * trailing newline) is deleted before insertion. Otherwise only the placeholder
 * text is deleted.
 */
export async function replacePlaceholderWithRequests(
  docId: string,
  placeholder: string,
  buildRequests: (insertIndex: number) => docs_v1.Schema$Request[]
): Promise<void> {
  const docs = getDocs()
  const location = await findPlaceholderLocation(docId, placeholder)
  if (!location) {
    throw new Error(
      `Placeholder "${placeholder}" not found in template doc ${docId}. ` +
        `Make sure the template contains the literal text ${placeholder}.`
    )
  }

  const deleteRange = location.isOwnParagraph
    ? { startIndex: location.paragraphStart, endIndex: location.paragraphEnd }
    : { startIndex: location.startIndex, endIndex: location.endIndex }

  const insertIndex = deleteRange.startIndex

  const deleteRequest: docs_v1.Schema$Request = {
    deleteContentRange: {
      range: deleteRange,
    },
  }

  const insertRequests = buildRequests(insertIndex)

  await docs.documents.batchUpdate({
    documentId: docId,
    requestBody: {
      requests: [deleteRequest, ...insertRequests],
    },
  })
}

// ── The canonical client tree ────────────────────────────────────────────────
//
// Alessandro, 6 Sept: "with active clients, I have the same folder structure in every single
// client. It's always the same. So now, when my Claude wants to get a logo from a client, it's not
// going to have me giving it feedback a thousand times to find the right logo."
//
// ⚠ THIS FILE USED TO DEFINE TWO DIFFERENT CLIENT TREES, and they disagreed at every level.
// `createClientFolder()` built `01 Onboarding / 02 Brand Assets / 03 Profile Optimization /
// 04 Content/Videos/{Talking,B-roll}`; `ensureClientTree()` built a flat `01 Brand / 02 Raw /
// 03 Edited / 04 Posted / 05 Docs`. Both ran against the same client folders, so "02" meant Brand
// Assets or Raw footage depending on which code path got there first — the exact ambiguity a fixed
// structure exists to remove.
//
// The merge below is a SUPERSET, not a pick, because the deleted tree had a live dependency:
// client-dashboard/lib/drive.ts uploads what a client sends through the portal into
// `04 Content/Videos/{Talking,B-roll}`. Those two leaves survive as `02 Raw/{Talking, B-roll}` and
// client-dashboard was updated to match. Onboarding's two intake folders survive as `06 Onboarding`.
//
// ⚠ The bucket names are UPPERCASE. Drive's `name =` query is case-sensitive, so 'Active' and
// 'ACTIVE' are two different folders — and the tree Adam actually looks at (00 - CLIENTS/ACTIVE)
// is the uppercase one. Lowercase here would silently start a parallel set of client folders
// beside the real ones.

/** Where a client sits in the Drive tree. Mirrors how Adam files them, not `accounts.status`. */
export type DriveBucket = 'ACTIVE' | 'INACTIVE' | 'LEADS'

/**
 * The one client tree. Numbered so Drive sorts it for us; nested where a leaf is addressed
 * directly by another app.
 */
export const CLIENT_TREE: Record<string, readonly string[]> = {
  '01 Brand': [],
  '02 Raw': ['Talking', 'B-roll'],
  '03 Edited': [],
  '04 Posted': [],
  '05 Docs': [],
  '06 Onboarding': ['Recordings & Transcripts', 'Uploaded Materials'],
}

/** Top-level names only. Kept as a separate export because callers iterate the top level. */
export const CLIENT_TREE_FOLDERS = Object.keys(CLIENT_TREE) as readonly string[]

/** True when the OAuth + root-folder env this file needs is actually configured. Lives in an
 *  env-only module so callers can ask without loading googleapis. */
export { driveConfigured } from './drive-config'

/**
 * Find-or-create one folder by name under a parent. The find half is what makes provisioning
 * idempotent: running it twice must not leave two "Clientco" folders, because the second one would be
 * empty and half the app would start writing into it.
 */
export async function ensureFolder(name: string, parentId: string): Promise<{ id: string; created: boolean }> {
  const existing = await findSubfolderByName(parentId, name)
  if (existing) return { id: existing, created: false }
  return { id: await createFolder(name, parentId), created: true }
}

/**
 * The folder an account already points at IS that client's folder. Looking it up by name in the
 * new bucket instead made a second, empty tree the moment a lead became a client (24 Nov 2026: the
 * account kept LEADS/<name>, `drive_folders` got ACTIVE/<name>, and the upload folder landed in the
 * lead one). So: keep the recorded folder; when it sits in LEADS and they are a client now, move it
 * to its new drawer, unless a folder of that name is already there. Anywhere else it stays where it
 * is (Adam may have filed it by hand). Null = no usable recorded folder, find-or-create by name.
 */
async function adoptClientFolder(
  folderId: string | null | undefined, clientName: string, bucket: DriveBucket, bucketId: string, root: string,
): Promise<{ id: string; created: boolean } | null> {
  if (!folderId) return null
  const drive = getDrive()
  let parents: string[]
  try {
    const { data } = await drive.files.get({ fileId: folderId, fields: 'id, parents, trashed' })
    if (data.trashed) return null
    parents = data.parents ?? []
  } catch (e) {
    // Only "not found" means the folder is gone. A rate limit or a dropped connection must not start a second
    // tree by name: let the Drive step fail and run again.
    const err = e as { code?: number | string; status?: number; response?: { status?: number } }
    if ((err.response?.status ?? err.status ?? Number(err.code)) === 404) return null
    throw e
  }
  if (bucket !== 'LEADS' && !parents.includes(bucketId)) {
    try {
      const leads = await findSubfolderByName(root, 'LEADS')
      if (leads && parents.includes(leads) && !(await findSubfolderByName(bucketId, clientName))) {
        await drive.files.update({ fileId: folderId, addParents: bucketId, removeParents: leads, fields: 'id' })
      }
    } catch (e) {
      console.error('client folder move:', (e as Error).message) // it stays usable where it is
    }
  }
  return { id: folderId, created: false }
}

/**
 * Create (or adopt) `Clients/<bucket>/<name>/{01 Brand … 05 Docs}` and return the client folder.
 *
 * `created` is false when the client folder was already there — the caller stores the id either
 * way, but only a genuine creation is worth reporting as work done. Missing subfolders are filled
 * in on every run, so a folder someone deleted by hand comes back.
 */
export async function ensureClientTree(
  clientName: string,
  bucket: DriveBucket = 'ACTIVE',
  existingFolderId?: string | null,
): Promise<{ folderId: string; folderUrl: string; created: boolean; subfolders: Record<string, string> }> {
  const root = process.env.GOOGLE_DRIVE_CLIENTS_FOLDER_ID
  if (!root) throw new Error('GOOGLE_DRIVE_CLIENTS_FOLDER_ID is not set')

  const bucketFolder = await ensureFolder(bucket, root)
  const client =
    (await adoptClientFolder(existingFolderId, clientName, bucket, bucketFolder.id, root)) ??
    (await ensureFolder(clientName, bucketFolder.id))

  // Returned so the caller can record them in `drive_folders`. Without the ids, "put this in their
  // 01 Brand" costs a Drive search every single time, which is the guessing this tree exists to
  // eliminate. Keys are the path within the client folder ('02 Raw/Talking'), because that is how
  // a caller names a leaf.
  const subfolders: Record<string, string> = {}
  for (const [sub, leaves] of Object.entries(CLIENT_TREE)) {
    const subFolder = await ensureFolder(sub, client.id)
    subfolders[sub] = subFolder.id
    for (const leaf of leaves) subfolders[`${sub}/${leaf}`] = (await ensureFolder(leaf, subFolder.id)).id
  }

  return {
    folderId: client.id,
    folderUrl: `https://drive.google.com/drive/folders/${client.id}`,
    created: client.created,
    subfolders,
  }
}
