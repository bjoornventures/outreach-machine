import fs from "fs";
import path from "path";
import type { Account } from "@/lib/tracking-types";
import { vaultPath } from "@/lib/runtime";

const VAULT = vaultPath();

export interface VaultDoc {
  name: string; // filename without .md
  content: string;
}

function normalize(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
}

/** Locate an account's vault folder: explicit vault_folder, else fuzzy match under Clients / Potential Clients. */
export function resolveVaultFolder(account: Account): string | null {
  if (account.vault_folder) {
    const abs = path.join(VAULT, account.vault_folder);
    if (fs.existsSync(abs)) return account.vault_folder;
  }
  const target = normalize(account.name);
  for (const base of ["Business/Clients", "Business/Potential Clients"]) {
    const absBase = path.join(VAULT, base);
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(absBase);
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.startsWith("_")) continue;
      if (normalize(e) === target || normalize(e).includes(target) || target.includes(normalize(e))) {
        return path.join(base, e);
      }
    }
  }
  return null;
}

/** Read all _context markdown docs for an account (read-only; never writes). */
export function loadVaultContext(account: Account, maxCharsPerDoc = 12000): VaultDoc[] {
  const folder = resolveVaultFolder(account);
  if (!folder) return [];
  const ctxDir = path.join(VAULT, folder, "_context");
  let files: string[] = [];
  try {
    files = fs.readdirSync(ctxDir).filter((f) => f.endsWith(".md"));
  } catch {
    return [];
  }
  const docs: VaultDoc[] = [];
  for (const f of files) {
    try {
      const content = fs.readFileSync(path.join(ctxDir, f), "utf-8").slice(0, maxCharsPerDoc);
      docs.push({ name: f.replace(/\.md$/, ""), content });
    } catch {}
  }
  return docs;
}

/** Flatten vault docs into a prompt block. */
export function contextToPromptBlock(docs: VaultDoc[]): string {
  if (!docs.length) return "";
  return docs.map((d) => `### ${d.name}\n${d.content}`).join("\n\n");
}
