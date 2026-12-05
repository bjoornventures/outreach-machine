// The prospect's folder in Obsidian.
//
// Division of labour, and the reason this file exists at all: THE VAULT HOLDS THE DOCUMENTS, THE
// DASHBOARD HOLDS THE STATE. Research, brand map, ICP, blueprint, call plans — markdown in the
// vault, editable in Obsidian, read back at request time. Status, todos, deals, cadence — Supabase.
// Nothing is authored in two places, so there is never a "which one is current" question.
//
// Every generator (call prep, brand assets, concept) writes through here. No route builds a vault
// path by hand — that is how you end up with "Clientco Group", "Clientco", and "clientco-group" as three
// different folders.
//
// The layout mirrors the hand-built Clientco folder exactly, because that one worked:
//
//   Business/Potential Clients/<Name>/
//   ├── <Name>.md          index note — frontmatter + wikilinks to everything
//   ├── _context/          the documents (read by lib/vault-context.ts)
//   │   └── Assets/        logos, screenshots, the exported banner
//   └── Calls/             call plans and transcripts

import fs from "fs";
import path from "path";
import type { Account } from "@/lib/tracking-types";
import { HUB_URL, isHosted, vaultPath } from "@/lib/runtime";

const VAULT = vaultPath();
const PROSPECTS = "Business/Potential Clients";
const CLIENTS = "Business/Clients";

type FolderIdent = Pick<Account, "name" | "company" | "kind"> & { vault_folder?: string | null };

/** Folder name for a prospect — their real name, not a slug. This is read by a human in Obsidian. */
export function prospectFolderName(account: Pick<Account, "name" | "company">): string {
  const raw = (account.company || account.name || "").trim();
  // Only strip what a filesystem genuinely can't take. Diacritics stay: "Bjöörn" is the name.
  return raw.replace(/[/\\:*?"<>|]/g, "-").replace(/\s+/g, " ").slice(0, 80) || "Unknown";
}

function norm(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");
}

/**
 * Find a folder that's already theirs.
 *
 * This is the difference between adopting Adam's existing work and silently orphaning it. Folders in
 * the vault are named however he named them: "Clientco Group" is Erik Thorn's COMPANY, "Henrik
 * Thorn" is a PERSON whose account carries the company Company 7CF8. Deriving a name from the
 * account and creating it blind would have produced a second, empty "Company 7CF8" folder next to
 * the Henrik Thorn one that already holds his Profile, Sales Call and Knowledge Base notes.
 *
 * So: explicit vault_folder wins, then a match on either the company or the person, under both
 * Clients and Potential Clients. Only when nothing matches do we create.
 */
export function findExistingFolder(account: FolderIdent): string | null {
  if (account.vault_folder && fs.existsSync(path.join(VAULT, account.vault_folder))) {
    return account.vault_folder;
  }
  const targets = [account.company, account.name].filter(Boolean).map((s) => norm(String(s)));
  if (!targets.length) return null;

  for (const base of [PROSPECTS, CLIENTS]) {
    let entries: string[] = [];
    try { entries = fs.readdirSync(path.join(VAULT, base)); } catch { continue; }
    for (const e of entries) {
      if (e.startsWith("_") || e.startsWith(".") || e.endsWith(".md")) continue;
      const n = norm(e);
      if (!n) continue;
      if (targets.some((t) => t === n || (t.length > 4 && n.includes(t)) || (n.length > 4 && t.includes(n)))) {
        return path.join(base, e);
      }
    }
  }
  return null;
}

/** Vault-relative folder for an account (`Business/Potential Clients/Clientco Group`). */
export function prospectVaultFolder(account: FolderIdent): string {
  const existing = findExistingFolder(account);
  if (existing) return existing;
  const base = account.kind === "client" ? CLIENTS : PROSPECTS;
  return path.join(base, prospectFolderName(account));
}

/** Absolute path on disk. */
export function prospectDir(account: FolderIdent): string {
  return path.join(VAULT, prospectVaultFolder(account));
}

export function contextDir(account: FolderIdent): string {
  return path.join(prospectDir(account), "_context");
}

export function callsDir(account: FolderIdent): string {
  return path.join(prospectDir(account), "Calls");
}

/**
 * Create the folder tree. Idempotent, and called the moment an account is created rather than
 * lazily on first generation — an empty, correctly-named folder in Obsidian is the signal that a
 * prospect exists and is waiting for work. A folder that only appears after the first AI run makes
 * the vault look emptier than the pipeline actually is.
 *
 * Returns the vault-relative folder so the caller can store it in accounts.vault_folder.
 */
export function ensureProspectFolders(account: FolderIdent): string {
  // Hosted: no vault here. Return the folder name so the row is right; the worker creates it.
  if (isHosted()) return prospectVaultFolder(account);
  const dir = prospectDir(account);
  fs.mkdirSync(path.join(dir, "_context", "Assets"), { recursive: true });
  fs.mkdirSync(path.join(dir, "Calls"), { recursive: true });
  return prospectVaultFolder(account);
}

function esc(v: string | null | undefined): string {
  if (!v) return '""';
  return `"${String(v).replace(/"/g, '\\"')}"`;
}

/**
 * Write (or rewrite) the index note.
 *
 * This is the note Adam opens. Frontmatter carries the state worth seeing without switching to the
 * dashboard; the body is wikilinks so Obsidian's graph shows the whole prospect — documents, calls
 * and the Fathom meeting notes — as one cluster.
 *
 * Rewritten on every generation, so it never drifts from what's actually on disk.
 */
export function writeIndexNote(
  account: Account,
  extras: { dashboardUrl?: string; meetings?: { title: string; vault_path: string }[] } = {}
): void {
  if (isHosted()) return;
  const dir = prospectDir(account);
  fs.mkdirSync(dir, { recursive: true });

  const listMd = (sub: string) => {
    try {
      return fs
        .readdirSync(path.join(dir, sub))
        .filter((f) => f.endsWith(".md"))
        .sort()
        .map((f) => `- [[${f.replace(/\.md$/, "")}]]`)
        .join("\n");
    } catch {
      return "";
    }
  };

  const context = listMd("_context");
  const calls = listMd("Calls");
  const meetings = (extras.meetings ?? [])
    .map((m) => `- [[${path.basename(m.vault_path).replace(/\.md$/, "")}|${m.title}]]`)
    .join("\n");

  const body = `---
type: prospect
status: ${esc(account.status)}
company: ${esc(account.company ?? account.name)}
tier: ${esc(account.potential_tier)}
score: ${account.potential_score ?? ""}
linkedin: ${esc(account.linkedin_url)}
website: ${esc(account.website)}
dashboard: ${esc(extras.dashboardUrl ?? `${HUB_URL}/prospects/${account.id}`)}
updated: ${esc(new Date().toISOString().slice(0, 10))}
---

# ${account.company ?? account.name}

${account.notes ? `${account.notes}\n` : ""}
## Context

${context || "_No documents yet — generate them from the Concept tab._"}

## Calls

${calls || "_No call plans yet — generate one from the Prep tab._"}

## Meetings

${meetings || "_No meetings attached yet._"}

---
*Index rewritten by the outreach dashboard. Edit the linked documents, not this file — it is regenerated.*
`;

  // Named after the FOLDER, not the account — when an existing folder was adopted the two differ
  // ("Henrik Thorn" the folder, "Company 7CF8" the company), and the index note has to sit inside
  // it under its own name or Obsidian shows a stray note instead of a folder index.
  fs.writeFileSync(path.join(dir, `${path.basename(dir)}.md`), body);
}

/** Write a `_context/` document. Returns the vault-relative path. */
export function writeContextDoc(account: Account, filename: string, markdown: string): string {
  const name0 = filename.endsWith(".md") ? filename : `${filename}.md`;
  if (isHosted()) return path.join(prospectVaultFolder(account), "_context", name0); // worker mirrors later
  const dir = contextDir(account);
  fs.mkdirSync(dir, { recursive: true });
  const name = filename.endsWith(".md") ? filename : `${filename}.md`;
  fs.writeFileSync(path.join(dir, name), markdown);
  return path.join(prospectVaultFolder(account), "_context", name);
}

/** Write a `Calls/` document. Returns the vault-relative path. */
export function writeCallDoc(account: Account, filename: string, markdown: string): string {
  const name0 = filename.endsWith(".md") ? filename : `${filename}.md`;
  if (isHosted()) return path.join(prospectVaultFolder(account), "Calls", name0); // worker mirrors later
  const dir = callsDir(account);
  fs.mkdirSync(dir, { recursive: true });
  const name = filename.endsWith(".md") ? filename : `${filename}.md`;
  fs.writeFileSync(path.join(dir, name), markdown);
  return path.join(prospectVaultFolder(account), "Calls", name);
}

/** Read a `_context/` doc back. The vault is the source of truth, so the dashboard reads it live. */
export function readContextDoc(account: Account, filename: string): string | null {
  if (isHosted()) return null;
  const name = filename.endsWith(".md") ? filename : `${filename}.md`;
  try {
    return fs.readFileSync(path.join(contextDir(account), name), "utf-8");
  } catch {
    return null;
  }
}

/**
 * A prospect became a client: move the folder from Potential Clients to Clients so the vault keeps
 * matching reality. Returns the new vault-relative folder, or null if there was nothing to move.
 */
export function promoteToClientFolder(account: Account): string | null {
  if (isHosted()) return null;
  const from = path.join(VAULT, PROSPECTS, prospectFolderName(account));
  const to = path.join(VAULT, CLIENTS, prospectFolderName(account));
  if (!fs.existsSync(from)) return null;
  if (fs.existsSync(to)) return path.join(CLIENTS, prospectFolderName(account)); // already there
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(from, to);
  return path.join(CLIENTS, prospectFolderName(account));
}
