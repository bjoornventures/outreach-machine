// Keep Obsidian and the document store in step — in the direction each document's OWNER dictates.
//
// Every document carries `owner` (migration 0043), and it decides everything here:
//
//   owner = 'vault'    Adam's writing. The FILE is the truth. This function reads it and pushes it
//                      up into the database, and never writes a byte over it. No footer either —
//                      it is his file and it should look like one in Obsidian.
//
//   owner = 'system'   Derived: Fathom transcripts, regenerated client context. The DATABASE is
//                      the truth, the file is a render, and overwriting it costs nothing because
//                      no human wrote it. These get the generated footer so Adam can see, in the
//                      file itself, that typing into it will not stick.
//
// ── WHY NOT LAST-WRITE-WINS ──────────────────────────────────────────────────
//
// The version of this file that ran on 8 Sept overwrote Adam's sales-call notes an hour before the
// call. The first fix compared mtime against updated_at and kept the newer side. That is better
// and still wrong: it GUESSES. Touch a file with a script, restore it from a backup, have a clock
// skew between the Mac and Postgres, and the guess goes the expensive way — silently, an hour
// before a call. Ownership is a fact about the document; a timestamp is evidence about an event.
// Prefer the fact.
//
// ── DELETIONS ARE NEVER INFERRED ─────────────────────────────────────────────
//
// A vault-owned document whose file has vanished is REPORTED, not acted on. It could be a delete,
// a rename, a folder move, or an Obsidian sync that has not finished. Only a hub-born document
// (source='hub') that has no file yet gets one written, because that one has never existed on disk
// and there is nothing to mistake it for.

import fs from "node:fs";
import path from "node:path";
import { db } from "@/lib/db";
import { MIRROR_MARK, stripMirrorFooter, updateDocument } from "@/lib/documents";
import { vaultPath } from "@/lib/runtime";

const VAULT = () => vaultPath();
const HUB = () => process.env.HUB_URL || "http://localhost:3007";

/** Reverse of the importer's filename→kind map, for documents that were born in the hub. */
const FILE_BY_KIND: Record<string, string> = {
  brand_map: "Brand Map", brand_blueprint: "Brand Blueprint", icp: "ICP",
  knowledge_base: "Knowledge Base", communication_guidelines: "Communication Guidelines",
  storyboard: "Storyboard", common_enemy: "Common Enemy", never_say: "Never Say",
  strategy: "Strategy", offer: "Offer Documentation", life_story: "Life Story",
  brand_assets: "Brand Assets", profile: "Profile", research: "Research", proposal: "Proposal",
  client_context: "Client Context",
};

type Doc = {
  id: string; account_id: string; kind: string; title: string; body: string; owner: string;
  source: string; checksum: string | null; vault_path: string | null; version: number;
  updated_at: string;
};

/** Only system-owned files carry this. A vault-owned file is left as plain markdown. */
function footer(d: Doc): string {
  return [
    "",
    MIRROR_MARK,
    "Generated from the database and rewritten automatically — edits here are NOT kept.",
    `document ${d.id}  ·  kind ${d.kind}  ·  v${d.version}  ·  updated ${d.updated_at}`,
    `Source of truth: ${HUB()}/accounts/${d.account_id}?tab=Documents`,
    "-->",
    "",
  ].join("\n");
}

export type MirrorResult = {
  /** system-owned files written down to disk */
  written: number;
  /** vault-owned files read up into the database */
  pulled: number;
  unchanged: number;
  /** hub-born documents given a file for the first time */
  seeded: number;
  skipped: number;
  notes: string[];
};

export async function mirrorVault(opts: { apply?: boolean } = {}): Promise<MirrorResult> {
  const apply = opts.apply ?? true;
  const vault = VAULT();

  const { data: docRows, error } = await db
    .from("documents")
    .select("id, account_id, kind, title, body, owner, source, checksum, vault_path, version, updated_at")
    .eq("status", "current");
  if (error) throw new Error(`mirrorVault: ${error.message}`);

  const { data: acctRows } = await db.from("accounts").select("id, vault_folder");
  const folderById = new Map<string, string>();
  for (const a of (acctRows ?? []) as { id: string; vault_folder: string | null }[]) {
    if (a.vault_folder) folderById.set(a.id, a.vault_folder);
  }

  const res: MirrorResult = { written: 0, pulled: 0, unchanged: 0, seeded: 0, skipped: 0, notes: [] };

  for (const d of (docRows ?? []) as Doc[]) {
    // vault_path is the provenance of an imported document AND its mirror target; a hub-born
    // document gets one derived from its account's folder.
    let rel = d.vault_path;
    if (!rel) {
      const folder = folderById.get(d.account_id);
      if (!folder) {
        res.skipped++;
        res.notes.push(`no vault folder for account ${d.account_id} — "${d.title}" not mirrored`);
        continue;
      }
      const name = FILE_BY_KIND[d.kind] ?? d.title.replace(/[/\\:*?"<>|]/g, "-").slice(0, 80);
      rel = path.join(folder, "_context", `${name}.md`);
    }

    // Notes/Meetings/ belongs to scripts/fathom_sync.py and nothing else writes there — the
    // standing rule for this vault. Transcript documents carry a vault_path pointing into it as
    // PROVENANCE (where the words came from), not as a mirror target, so they are read-only to us
    // in both directions: we never overwrite Fathom's file, and we never read Adam's edits back
    // out of one, because he does not edit them.
    if (rel.split(path.sep)[0] === "Notes" && rel.split(path.sep)[1] === "Meetings") {
      res.skipped++;
      continue;
    }

    const abs = path.join(vault, rel);
    const exists = fs.existsSync(abs);

    // ── vault-owned: the file wins, always ───────────────────────────────────
    if (d.owner !== "system") {
      if (!exists) {
        if (d.source === "hub") {
          // Born in the hub, never had a file. Give it one — plain, no footer, his to edit.
          if (apply) {
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            fs.writeFileSync(abs, d.body, "utf8");
            fs.chmodSync(abs, 0o644);
          }
          res.seeded++;
          res.notes.push(`seeded → ${rel}`);
        } else {
          res.skipped++;
          res.notes.push(`file missing, left alone → ${rel} ("${d.title}")`);
        }
        continue;
      }

      const onDisk = fs.readFileSync(abs, "utf8");
      // stripMirrorFooter is still applied on the way up: files imported before 0043 carry the old
      // read-only footer, and it must not be read back in as document content.
      const diskBody = stripMirrorFooter(onDisk);

      if (diskBody === d.body) {
        // Content agrees. If the file still carries a legacy footer, take it off — this is his
        // file now and it should not claim to be read-only.
        if (onDisk !== d.body && apply) {
          fs.writeFileSync(abs, d.body, "utf8");
          fs.chmodSync(abs, 0o644);
        }
        res.unchanged++;
        continue;
      }

      if (apply) await updateDocument(d.id, { body: diskBody });
      res.pulled++;
      res.notes.push(`pulled → "${d.title}" (${rel})`);
      continue;
    }

    // ── system-owned: the database wins ──────────────────────────────────────
    const want = d.body + footer(d);
    if (exists && fs.readFileSync(abs, "utf8") === want) { res.unchanged++; continue; }
    if (apply) {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, want, "utf8");
      fs.chmodSync(abs, 0o644);
    }
    res.written++;
  }

  return res;
}
