// The client-information document store — reads and writes for the `documents` table.
//
// This is the layer that replaced "a markdown file on Adam's laptop" as the source of truth for a
// client's brand map, ICP, knowledge base, research, proposal and call notes. The vault still shows
// all of it (scripts/mirror-vault.mts), read-only.
//
// ── WHY EVERY WRITE GOES THROUGH updateDocument() ────────────────────────────
//
// The `document_versions` trigger fires on UPDATE, so any write that reaches the table keeps
// history — but only this function recomputes `checksum`, and the checksum is what the mirror uses
// to tell "unchanged" from "Adam typed into a read-only file". A write that skipped it would make
// the mirror rescue a phantom local edit on every run.

import { supabaseAdmin } from "@/lib/supabase";
import { createHash } from "node:crypto";

export type DocumentKind =
  | "brand_map" | "brand_blueprint" | "icp" | "knowledge_base" | "communication_guidelines"
  | "storyboard" | "common_enemy" | "never_say" | "strategy" | "offer" | "life_story"
  | "brand_assets" | "profile" | "research" | "proposal" | "sales_call" | "call_prep"
  | "meeting_note" | "transcript" | "call_notes" | "client_context"
  | "analysis" | "script" | "caption" | "other";

/** Who is allowed to write this document. See migration 0043 — this is what stopped the mirror
 *  overwriting Adam's call notes. 'vault' means Obsidian is authoritative and the file is never
 *  written over; 'system' means the row is authoritative and the file is a disposable render. */
export type DocumentOwner = "vault" | "system";

export type DocumentRow = {
  id: string;
  account_id: string;
  kind: DocumentKind;
  owner: DocumentOwner;
  title: string;
  body: string;
  lang: "sv" | "en";
  status: "draft" | "current" | "archived";
  version: number;
  source: "vault_import" | "hub" | "agent" | "meeting" | "sync";
  vault_path: string | null;
  drive_file_id: string | null;
  checksum: string | null;
  created_at: string;
  updated_at: string;
};

/** List projection. `body` is deliberately absent — a client with 40 call notes is a lot of prose
 *  to ship to a browser that is about to render a list of titles. */
export type DocumentSummary = Omit<DocumentRow, "body"> & { bytes: number };

const LIST_COLUMNS =
  "id, account_id, kind, owner, title, lang, status, version, source, vault_path, drive_file_id, checksum, created_at, updated_at";

/** Human labels, in the order a client's documents make sense to read. */
export const KIND_LABELS: Record<DocumentKind, string> = {
  brand_map: "Brand Map", brand_blueprint: "Brand Blueprint", icp: "ICP",
  knowledge_base: "Knowledge Base", communication_guidelines: "Communication Guidelines",
  storyboard: "Storyboard", common_enemy: "Common Enemy", never_say: "Never Say",
  strategy: "Strategy", offer: "Offer", life_story: "Life Story", brand_assets: "Brand Assets",
  profile: "Profile", research: "Research", proposal: "Proposal", sales_call: "Sales Call",
  call_prep: "Call Prep", meeting_note: "Meeting Note", transcript: "Transcript",
  call_notes: "Call Notes", client_context: "Client Context", analysis: "Analysis",
  script: "Script", caption: "Caption", other: "Other",
};

export const KIND_ORDER: DocumentKind[] = [
  "brand_map", "brand_blueprint", "icp", "knowledge_base", "communication_guidelines",
  "storyboard", "common_enemy", "never_say", "strategy", "offer", "life_story", "brand_assets",
  "client_context", "profile", "research", "proposal", "sales_call", "call_prep",
  "call_notes", "transcript", "meeting_note", "analysis", "script", "caption", "other",
];

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

export async function listDocuments(accountId: string): Promise<DocumentSummary[]> {
  // `length(body)` rather than the body itself: the list wants to show size, not content.
  const { data, error } = await supabaseAdmin
    .from("documents")
    .select(LIST_COLUMNS)
    .eq("account_id", accountId)
    .neq("status", "archived")
    .order("kind")
    .order("title");
  if (error) throw new Error(`listDocuments: ${error.message}`);
  const rows = (data ?? []) as unknown as Omit<DocumentRow, "body">[];
  return rows.map((r) => ({ ...r, bytes: 0 })) as DocumentSummary[];
}

export async function getDocument(id: string): Promise<DocumentRow | null> {
  const { data, error } = await supabaseAdmin.from("documents").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(`getDocument: ${error.message}`);
  return (data as DocumentRow | null) ?? null;
}

export async function createDocument(input: {
  account_id: string; kind: DocumentKind; title: string; body?: string; lang?: "sv" | "en";
  owner?: DocumentOwner; source?: DocumentRow["source"]; vault_path?: string | null;
}): Promise<DocumentRow> {
  const body = input.body ?? "";
  const { data, error } = await supabaseAdmin
    .from("documents")
    .insert({
      account_id: input.account_id,
      kind: input.kind,
      title: input.title.trim() || KIND_LABELS[input.kind],
      body,
      lang: input.lang ?? "sv",
      status: "current",
      owner: input.owner ?? defaultOwnerFor(input.kind),
      source: input.source ?? "hub",
      vault_path: input.vault_path ?? null,
      checksum: sha256(body),
    })
    .select("*")
    .single();
  // The singleton index (0037) is the likely failure, and "duplicate key" is not a useful thing to
  // put in front of someone who just clicked New. Say which rule they hit.
  if (error) {
    throw new Error(
      error.message.includes("documents_singleton_kind_idx")
        ? `This client already has a current ${KIND_LABELS[input.kind]}. Edit it, or archive it first.`
        : `createDocument: ${error.message}`
    );
  }
  return data as DocumentRow;
}

/** The kinds a generator owns. Anything not in here defaults to Adam's ownership, which is the
 *  safe side: a wrong 'system' costs him his writing, a wrong 'vault' costs a stale render. */
export const SYSTEM_OWNED_KINDS: DocumentKind[] = ["transcript", "client_context"];

export function defaultOwnerFor(kind: DocumentKind): DocumentOwner {
  return SYSTEM_OWNED_KINDS.includes(kind) ? "system" : "vault";
}

export async function updateDocument(
  id: string,
  patch: { title?: string; body?: string; lang?: "sv" | "en"; status?: "draft" | "current" | "archived" }
): Promise<DocumentRow> {
  const next: Record<string, unknown> = { ...patch };
  // version and updated_at are the trigger's job, never the caller's.
  if (typeof patch.body === "string") next.checksum = sha256(patch.body);
  const { data, error } = await supabaseAdmin.from("documents").update(next).eq("id", id).select("*").single();
  if (error) throw new Error(`updateDocument: ${error.message}`);
  return data as DocumentRow;
}

export async function deleteDocument(id: string): Promise<void> {
  const { error } = await supabaseAdmin.from("documents").delete().eq("id", id);
  if (error) throw new Error(`deleteDocument: ${error.message}`);
}

export type DocumentVersion = {
  id: string; document_id: string; version: number; title: string | null; body: string; saved_at: string;
};

export async function listVersions(documentId: string): Promise<DocumentVersion[]> {
  const { data, error } = await supabaseAdmin
    .from("document_versions")
    .select("id, document_id, version, title, body, saved_at")
    .eq("document_id", documentId)
    .order("version", { ascending: false });
  if (error) throw new Error(`listVersions: ${error.message}`);
  return (data ?? []) as DocumentVersion[];
}

/** Full-text over title + body. `simple` config, because the corpus is Swedish and English mixed. */
export async function searchDocuments(query: string, accountId?: string): Promise<DocumentSummary[]> {
  let q = supabaseAdmin.from("documents").select(LIST_COLUMNS).textSearch("search", query, { type: "websearch", config: "simple" });
  if (accountId) q = q.eq("account_id", accountId);
  const { data, error } = await q.limit(50);
  if (error) throw new Error(`searchDocuments: ${error.message}`);
  return ((data ?? []) as unknown as Omit<DocumentRow, "body">[]).map((r) => ({ ...r, bytes: 0 })) as DocumentSummary[];
}

// ── The mirror footer contract ───────────────────────────────────────────────
//
// scripts/mirror-vault.mts appends this marker and a few lines of provenance to every file it
// writes into the vault. scripts/import-vault-docs.mts has to strip exactly the same thing before
// hashing, or it reads the mirror's own footer back in as document content — and since each import
// would then append to what the previous mirror wrote, the two scripts would inflate every
// document a little on every run. They share the definition for that reason; a second copy of the
// marker string is a second chance to get it wrong.

export const MIRROR_MARK = "<!-- ── generated ──";

/** The document body as the database holds it: everything above the generated footer. */
export function stripMirrorFooter(fileText: string): string {
  const i = fileText.indexOf(MIRROR_MARK);
  return i === -1 ? fileText : fileText.slice(0, i).replace(/\n$/, "");
}
