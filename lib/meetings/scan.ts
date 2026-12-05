import fs from "fs";
import path from "path";
import { db } from "@/lib/db";
import { fetchAllPages } from "@/lib/supabase";
import { vaultPath } from "@/lib/runtime";

const VAULT = vaultPath();
const MEETINGS_DIR = path.join(VAULT, "Notes", "Meetings");

export interface ParsedMeeting {
  vaultPath: string; // relative to vault root
  title: string | null;
  date: string | null; // ISO
  fathomUrl: string | null;
  participants: string[];
}

/** Minimal frontmatter parser for the fixed Fathom sync format (no YAML dep). */
export function parseFrontmatter(raw: string): {
  title: string | null;
  date: string | null;
  recordingStart: string | null;
  fathomUrl: string | null;
  participants: string[];
  speakers: string[];
} {
  const out = {
    title: null as string | null,
    date: null as string | null,
    recordingStart: null as string | null,
    fathomUrl: null as string | null,
    participants: [] as string[],
    speakers: [] as string[],
  };
  if (!raw.startsWith("---")) return out;
  const end = raw.indexOf("\n---", 3);
  if (end === -1) return out;
  const block = raw.slice(3, end);

  let listTarget: "participants" | "speakers" | null = null;
  for (const line of block.split("\n")) {
    const listItem = line.match(/^\s+-\s+(..*)$/);
    if (listItem && listTarget) {
      out[listTarget].push(stripQuotes(listItem[1].trim()));
      continue;
    }
    const kv = line.match(/^([a-z_]+):\s*(.*)$/);
    if (!kv) continue;
    const [, key, value] = kv;
    listTarget = null;
    if (key === "participants") listTarget = "participants";
    else if (key === "speakers") listTarget = "speakers";
    else if (key === "title") out.title = stripQuotes(value.trim());
    else if (key === "date") out.date = stripQuotes(value.trim());
    else if (key === "recording_start") out.recordingStart = stripQuotes(value.trim());
    else if (key === "fathom_url") out.fathomUrl = stripQuotes(value.trim());
  }
  return out;
}

function stripQuotes(s: string): string {
  return s.replace(/^["']|["']$/g, "");
}

/**
 * Derive a meeting's instant from its frontmatter.
 *
 * `recording_start` is Fathom's `recording_start_time` with the timezone dropped by
 * fathom_sync.py — it is ALWAYS UTC ("2026-07-17T07:54:03Z" → "2026-07-17 07:54"). Parsing it
 * without the Z makes JS read it as local time, which shifted every meeting by the machine's
 * offset and pushed early-UTC calls onto the previous day (a 07:54Z call showed as the 16th
 * from UTC+8). Append the Z so the stored instant is the real one.
 */
export function meetingDateFromFrontmatter(fm: { recordingStart: string | null; date: string | null }): string | null {
  if (fm.recordingStart) {
    const iso = fm.recordingStart.replace(" ", "T") + ":00Z";
    const d = new Date(iso);
    if (!isNaN(d.getTime())) return d.toISOString();
  }
  // `date` is a bare calendar day, also UTC-derived (Fathom's created_at sliced to 10 chars).
  if (fm.date) {
    const d = new Date(fm.date + "T00:00:00Z");
    if (!isNaN(d.getTime())) return d.toISOString();
  }
  return null;
}

function walkMd(dir: string): string[] {
  const results: string[] = [];
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) results.push(...walkMd(full));
    else if (e.isFile() && e.name.endsWith(".md")) results.push(full);
  }
  return results;
}

/** Read a meeting's full markdown from its vault-relative path. */
export function readMeetingFile(vaultPath: string): string | null {
  // Guard against traversal — the path must stay inside the vault.
  const abs = path.resolve(VAULT, vaultPath);
  if (!abs.startsWith(path.resolve(VAULT) + path.sep)) return null;
  try {
    return fs.readFileSync(abs, "utf-8");
  } catch {
    return null;
  }
}

/** Extract the transcript body (after "## Transcript"), capped for prompting. */
export function extractTranscript(raw: string, maxChars = 60000): string {
  const idx = raw.indexOf("## Transcript");
  const body = idx === -1 ? raw : raw.slice(idx + "## Transcript".length);
  return body.trim().slice(0, maxChars);
}

/**
 * Walk the vault Meetings folder and upsert one meetings row per file.
 * New files land as status 'unmatched'. Existing rows are left untouched
 * (the vault file is immutable once synced; we never write back to it).
 */
export async function scanMeetings(): Promise<{ found: number; added: number }> {
  const files = walkMd(MEETINGS_DIR);
  if (!files.length) return { found: 0, added: 0 };

  const relPaths = files.map((f) => path.relative(VAULT, f));
  const { data: existingRows } = await db
    .from("meetings")
    .select("vault_path")
    .in("vault_path", relPaths);
  const existing = new Set(((existingRows ?? []) as { vault_path: string }[]).map((r) => r.vault_path));

  let added = 0;
  for (let i = 0; i < files.length; i++) {
    const rel = relPaths[i];
    if (existing.has(rel)) continue;
    let raw: string;
    try {
      raw = fs.readFileSync(files[i], "utf-8");
    } catch {
      continue;
    }
    const fm = parseFrontmatter(raw);

    const { error } = await db.from("meetings").insert({
      vault_path: rel,
      title: fm.title,
      meeting_date: meetingDateFromFrontmatter(fm),
      fathom_url: fm.fathomUrl,
      participants: [...new Set([...fm.participants, ...fm.speakers])],
      status: "unmatched",
    });
    if (!error) added++;
  }
  return { found: files.length, added };
}

/**
 * Retire meeting rows that can never be processed, so they stop consuming the hourly batch.
 *
 * A row is retired when it claims to belong to an account but does not — `status = 'matched'`
 * with a null `account_id`. That pairing is not supposed to exist: matchUnmatched writes both
 * fields in one update. It arose historically, when Alessandro's group-coaching transcripts were
 * still synced into Notes/Meetings, got matched, and were later moved to Alessandro/Transcripts/.
 * Sixteen of them sat in the queue failing on "meeting has no account" every hour since.
 *
 * 'ignored' is the honest status: these are real recordings, they are simply not client work.
 * Alessandro's calls have their own lane — the KB at /kb/alessandro, fed by
 * app/api/meetings/[id]/alessandro — and nothing here touches the transcripts themselves.
 *
 * Deliberately does NOT delete. A row carries the vault_path that stops the scanner re-adding the
 * file on the next tick; dropping it would re-create the same stuck row within the hour.
 */
export async function retireOrphanedMeetings(): Promise<{ retired: number; paths: string[] }> {
  const { data } = await db
    .from("meetings")
    .select("id, vault_path")
    .eq("status", "matched")
    .is("account_id", null);
  const rows = (data ?? []) as { id: string; vault_path: string }[];
  if (!rows.length) return { retired: 0, paths: [] };

  const { error } = await db
    .from("meetings")
    .update({ status: "ignored" })
    .in("id", rows.map((r) => r.id));
  if (error) return { retired: 0, paths: [] };
  return { retired: rows.length, paths: rows.map((r) => r.vault_path) };
}

/**
 * Re-derive every row's meeting_date from its vault file and correct any that drifted.
 *
 * Driven off the ROWS, not the Meetings folder, so it also reaches transcripts that have been
 * moved out (Alessandro's, for one). Only meeting_date is touched — status, account, and
 * summary are yours. Fixes dates written by the old local-time parse, which pushed early-UTC
 * calls onto the previous day.
 */
export async function repairMeetingDates(): Promise<number> {
  // Paginated — repairing only the first 1000 rows would look like a completed repair.
  const rows = await fetchAllPages<{ id: string; vault_path: string; meeting_date: string | null }>(
    (from, to) => db.from("meetings").select("id, vault_path, meeting_date").range(from, to));

  let repaired = 0;
  for (const row of rows) {
    const raw = readMeetingFile(row.vault_path);
    if (!raw) continue;
    const when = meetingDateFromFrontmatter(parseFrontmatter(raw));
    if (!when) continue;
    // Compare instants, not strings: Postgres hands back "+00:00" where toISOString() emits
    // "Z", so a string compare would call every row wrong and rewrite them on every scan.
    const current = row.meeting_date ? new Date(row.meeting_date).getTime() : null;
    if (current === new Date(when).getTime()) continue;
    const { error } = await db.from("meetings").update({ meeting_date: when }).eq("id", row.id);
    if (!error) repaired++;
  }
  return repaired;
}
