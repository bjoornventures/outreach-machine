// Client review of the brand documents, through Google Docs.
//
// The .md files are what the client's Claude Code reads, but nobody reviews a markdown file. So:
//   1. publishReviewDocs  — every brand document becomes a Google Doc in the client's Drive,
//                           "<client folder>/Brand documents (review)". Nothing is shared by this
//                           step. The ones that matter most (ICP, Brand Map) are numbered first and
//                           marked "review this".
//      shareReviewFolder  — Adam's press: the client's email gets edit access to the folder (no
//                           Google notification; Adam sends the link himself). Never "anyone".
//   2. the client edits them, says they are done
//   3. pullReviewDocs     — each Google Doc comes back as markdown into its document row (a new
//                           version, so the old text is one click away) and into the vault .md file.
//
// Worker-only (Drive OAuth and the vault live on the Mac); the hosted hub queues it, see
// lib/worker/review-jobs.ts. Idempotent: a doc that already has a Google Doc is never overwritten
// by publish — that would erase the client's edits — only a missing one is created.
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { db } from "@/lib/db";
import { getDrive, ensureFolder, driveConfigured } from "@/lib/onboarding/google-drive";
import { provisionClient } from "@/lib/provision-client";
import { updateDocument, type DocumentKind } from "@/lib/documents";
import { requireWorker, vaultPath } from "@/lib/runtime";

export const REVIEW_FOLDER = "Brand documents (review)";

/** The brand documents a client reviews, in reading order. `must` = the ones they have to check. */
export const REVIEW_KINDS: { kind: DocumentKind; must: boolean }[] = [
  { kind: "icp", must: true },
  { kind: "brand_map", must: true },
  { kind: "offer", must: false },
  { kind: "storyboard", must: false },
  { kind: "knowledge_base", must: false },
  { kind: "communication_guidelines", must: false },
];

const folderUrl = (id: string) => `https://drive.google.com/drive/folders/${id}`;
const docUrl = (id: string) => `https://docs.google.com/document/d/${id}/edit`;

type Row = { id: string; kind: DocumentKind; title: string; body: string; lang: "sv" | "en"; vault_path: string | null; drive_file_id: string | null };

async function reviewRows(accountId: string): Promise<Row[]> {
  const { data, error } = await db.from("documents").select("id, kind, title, body, lang, vault_path, drive_file_id")
    .eq("account_id", accountId).eq("status", "current").in("kind", REVIEW_KINDS.map((k) => k.kind));
  if (error) throw new Error(error.message);
  const order = REVIEW_KINDS.map((k) => k.kind);
  return ((data ?? []) as Row[]).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
}

/** The review folder recorded for the account, or null. */
export async function getReviewFolder(accountId: string): Promise<{ id: string; url: string } | null> {
  const { data } = await db.from("drive_folders").select("folder_id").eq("account_id", accountId).eq("name", REVIEW_FOLDER).maybeSingle();
  const id = (data as { folder_id: string } | null)?.folder_id;
  return id ? { id, url: folderUrl(id) } : null;
}

export interface ReviewState {
  folderUrl: string | null;
  docs: { id: string; kind: DocumentKind; title: string; must: boolean; googleDocUrl: string | null }[];
}

/** What the Documents tab shows: the folder and which documents have a Google Doc. Database only. */
export async function reviewState(accountId: string): Promise<ReviewState> {
  const [folder, rows] = await Promise.all([getReviewFolder(accountId), reviewRows(accountId)]);
  return {
    folderUrl: folder?.url ?? null,
    docs: rows.map((r) => ({
      id: r.id, kind: r.kind, title: r.title,
      must: REVIEW_KINDS.find((k) => k.kind === r.kind)?.must ?? false,
      googleDocUrl: r.drive_file_id ? docUrl(r.drive_file_id) : null,
    })),
  };
}

function docName(r: Row, i: number, lang: "sv" | "en"): string {
  const must = REVIEW_KINDS.find((k) => k.kind === r.kind)?.must;
  const flag = must ? (lang === "sv" ? " (granska)" : " (please review)") : "";
  return `${String(i + 1).padStart(2, "0")} ${r.title}${flag}`;
}

/** Create the missing Google Docs. Returns the folder link and how many were created. */
export async function publishReviewDocs(accountId: string): Promise<{ folderUrl: string; created: number; total: number }> {
  requireWorker("Google Docs review");
  if (!driveConfigured()) throw new Error("Google Drive is not configured on this machine");
  const rows = await reviewRows(accountId);
  if (!rows.length) throw new Error("No brand documents to review yet");

  let folder = await getReviewFolder(accountId);
  if (!folder) {
    await provisionClient(accountId);
    const { data } = await db.from("accounts").select("drive_folder_id").eq("id", accountId).single();
    const clientFolder = (data as { drive_folder_id: string | null } | null)?.drive_folder_id;
    if (!clientFolder) throw new Error("This account has no Drive folder yet");
    const f = await ensureFolder(REVIEW_FOLDER, clientFolder);
    folder = { id: f.id, url: folderUrl(f.id) };
    const { error } = await db.from("drive_folders").upsert({ account_id: accountId, name: REVIEW_FOLDER, folder_id: f.id, folder_url: folder.url }, { onConflict: "account_id,name" });
    if (error) throw new Error(error.message);
  }
  const drive = getDrive();

  let created = 0;
  for (const [i, r] of rows.entries()) {
    if (r.drive_file_id) continue;
    // Drive converts markdown to a real Google Doc: headings, bold and lists survive the trip.
    const res = await drive.files.create({
      requestBody: { name: docName(r, i, r.lang), mimeType: "application/vnd.google-apps.document", parents: [folder.id] },
      media: { mimeType: "text/markdown", body: Readable.from([Buffer.from(r.body, "utf8")]) },
      fields: "id",
    });
    const id = res.data.id;
    if (!id) continue;
    await db.from("documents").update({ drive_file_id: id }).eq("id", r.id);
    // Take Drive's markdown as the baseline (same content, Drive's formatting), so a later pull
    // only finds a difference where the client actually changed something.
    const baseline = await exportMarkdown(id);
    if (baseline.trim() && baseline.trim() !== r.body.trim()) await writeBack(r, baseline);
    created += 1;
  }
  return { folderUrl: folder.url, created, total: rows.length };
}

/** Give one email edit access to the review folder (and so every doc in it). No Google email: Adam sends the link. */
export async function shareReviewFolder(accountId: string, email: string): Promise<{ folderUrl: string; email: string }> {
  requireWorker("Google Docs review");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("That is not an email address");
  const folder = await getReviewFolder(accountId);
  if (!folder) throw new Error("Create the Google Docs first");
  await getDrive().permissions.create({
    fileId: folder.id, sendNotificationEmail: false,
    requestBody: { role: "writer", type: "user", emailAddress: email },
  });
  return { folderUrl: folder.url, email };
}

/** Markdown out of a Google Doc, the way Drive exports it, tidied. */
async function exportMarkdown(fileId: string): Promise<string> {
  const res = await getDrive().files.export({ fileId, mimeType: "text/markdown" }, { responseType: "text" });
  return String(res.data ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\\([\\`*_{}[\]()#+\-.!|$=~<>])/g, "$1")   // Drive escapes punctuation the source never escaped
    .replace(/\n{3,}/g, "\n\n")
    .trim() + "\n";
}

/** New text → the document row (a new version) and the vault file. Vault-owned files are the
 *  truth for the mirror, so the file has to change too or the next mirror run would undo this. */
async function writeBack(r: Row, md: string): Promise<void> {
  await updateDocument(r.id, { body: md });
  if (r.vault_path) {
    const full = path.join(vaultPath(), r.vault_path);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, md, "utf8");
  }
}

/**
 * Bring the client's edits back: each Google Doc → its document row (new version) and the vault
 * .md file the client's Claude Code reads. Unchanged docs are skipped.
 */
export async function pullReviewDocs(accountId: string): Promise<{ updated: string[]; unchanged: number }> {
  requireWorker("Google Docs review");
  if (!driveConfigured()) throw new Error("Google Drive is not configured on this machine");
  const rows = (await reviewRows(accountId)).filter((r) => r.drive_file_id);
  if (!rows.length) throw new Error("No Google Docs yet: create them first");
  const updated: string[] = [];
  let unchanged = 0;
  for (const r of rows) {
    const md = await exportMarkdown(r.drive_file_id!);
    if (!md.trim() || md.trim() === r.body.trim()) { unchanged += 1; continue; }
    await writeBack(r, md);
    updated.push(r.title);
  }
  return { updated, unchanged };
}
