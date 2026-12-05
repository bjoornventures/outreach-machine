// Fathom transcripts become documents, so the database knows what was actually SAID.
//
// Before this, `meetings` held a row per call — title, date, participants, a summary, a happiness
// score — and the words themselves lived in a markdown file on one laptop. That is the gap between
// a database that stores meetings and one that is alive: an agent asked "what did Erik say about
// the commission" could find that the call happened and not what was in it.
//
// ── THESE ARE SYSTEM-OWNED, AND THEY ARE THE REASON `owner` EXISTS ───────────
//
// A transcript is machine output. Nobody edits one, and if anyone did, the edit would be a
// falsification rather than a correction. So it is the one document kind where the database can be
// authoritative without ever fighting Adam for a file — which is exactly the distinction migration
// 0043 drew after the mirror ate his call notes.
//
// ── BUT THE FILE IS STILL FATHOM'S, NOT OURS ─────────────────────────────────
//
// Notes/Meetings/ is written by scripts/fathom_sync.py on its own hourly cron, and the standing
// rule for this vault is that nothing else writes into that folder. So this reads those files and
// never writes them; mirrorVault refuses to write there too. The `vault_path` on these rows is
// provenance — where the text came from — not a mirror target.

import fs from "node:fs";
import path from "node:path";
import { db } from "@/lib/db";
import { fetchAllPages } from "@/lib/supabase";
import { vaultPath } from "@/lib/runtime";

const VAULT = () => vaultPath();

type MeetingRow = {
  id: string; account_id: string | null; vault_path: string;
  title: string | null; meeting_date: string | null; status: string;
};

export type TranscriptSyncResult = {
  created: number; updated: number; unchanged: number; missing: number; notes: string[];
};

/** `2026-08-11 — Call 2 (Sales)`. Dated, because (account, kind, title) is the uniqueness rule for
 *  repeatable kinds and two calls with the same Fathom title are otherwise the same document. */
function documentTitle(m: MeetingRow): string {
  const day = (m.meeting_date ?? "").slice(0, 10);
  const name = (m.title ?? path.basename(m.vault_path, ".md")).trim();
  return day ? `${day} — ${name}` : name;
}

export async function syncTranscriptDocuments(): Promise<TranscriptSyncResult> {
  const res: TranscriptSyncResult = { created: 0, updated: 0, unchanged: 0, missing: 0, notes: [] };
  const vault = VAULT();

  // Only matched meetings: a transcript with no account has nowhere to live, and guessing an
  // account here would file a prospect's call under the wrong client — the exact failure the
  // importer was written to refuse.
  const meetings = await fetchAllPages<MeetingRow>((from, to) =>
    db.from("meetings")
      .select("id, account_id, vault_path, title, meeting_date, status")
      .not("account_id", "is", null)
      .in("status", ["matched", "processed"])
      .range(from, to));
  if (!meetings.length) return res;

  // One read of the existing transcript rows rather than a query per meeting: this runs every
  // hour and the table only grows.
  const { data: existingRows } = await db
    .from("documents")
    .select("id, vault_path, checksum, account_id")
    .eq("kind", "transcript");
  const byPath = new Map<string, { id: string; checksum: string | null; account_id: string }>();
  for (const r of (existingRows ?? []) as { id: string; vault_path: string | null; checksum: string | null; account_id: string }[]) {
    if (r.vault_path) byPath.set(r.vault_path, { id: r.id, checksum: r.checksum, account_id: r.account_id });
  }

  const { createHash } = await import("node:crypto");
  const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
  const { updateDocument, createDocument } = await import("@/lib/documents");

  for (const m of meetings) {
    const abs = path.join(vault, m.vault_path);
    if (!fs.existsSync(abs)) {
      // A meeting row whose file has moved. Reported, never guessed at — the row stays, because
      // deleting it would lose the summary and to-dos already extracted from it.
      res.missing++;
      res.notes.push(`file gone → ${m.vault_path}`);
      continue;
    }

    const body = fs.readFileSync(abs, "utf8");
    const existing = byPath.get(m.vault_path);

    if (existing) {
      if (existing.checksum === sha256(body)) { res.unchanged++; continue; }
      await updateDocument(existing.id, { body });
      res.updated++;
      continue;
    }

    // Fathom titles most calls "Adam Bjöörns Zoom-möte", so date + title collides often — and the
    // colliding rows are usually the same call filed under two paths (one left in Unorganized, one
    // moved into a client folder and renamed). Falling back to the FILENAME is what tells them
    // apart, because the filename is the thing that was actually made distinct. Dropping the
    // second one instead would mean the vault has a transcript the database has never heard of,
    // which is the failure this whole feeder exists to remove.
    for (const title of [documentTitle(m), `${documentTitle(m)} · ${path.basename(m.vault_path, ".md")}`]) {
      try {
        await createDocument({
          account_id: m.account_id!,
          kind: "transcript",
          title,
          body,
          owner: "system",
          source: "sync",
          vault_path: m.vault_path,
        });
        res.created++;
        break;
      } catch (e) {
        const msg = String((e as Error).message ?? e);
        if (!msg.includes("documents_account_kind_title_idx")) {
          res.notes.push(`skipped "${title}" — ${msg.slice(0, 120)}`);
          break;
        }
        // Fell through to the filename-qualified title; if THAT collides too, the two rows really
        // are the same document and the second one is noise.
        if (title !== documentTitle(m)) res.notes.push(`duplicate transcript, not imported → ${m.vault_path}`);
      }
    }
  }

  return res;
}
