import fs from "fs";
import path from "path";
import { db } from "@/lib/db";
import { runClaude } from "@/lib/claude";
import { ALESSANDRO_TRANSCRIPTS, isAlessandroPath } from "@/lib/tracking-types";
import type { Meeting } from "@/lib/tracking-types";
import { vaultPath } from "@/lib/runtime";

const VAULT = vaultPath();

// The /alessandro-kb skill reads transcripts from ALESSANDRO_TRANSCRIPTS and writes topic files
// here. Both paths are the skill's contract — keep them in step with
// ~/.claude/skills/alessandro-kb/SKILL.md.
export const ALESSANDRO_KB = "Alessandro/Knowledge Base";

export { ALESSANDRO_TRANSCRIPTS, isAlessandroPath };

/** Resolve a vault-relative path to disk, refusing anything that escapes the vault. */
function resolveInVault(rel: string): string | null {
  const abs = path.resolve(VAULT, rel);
  return abs.startsWith(path.resolve(VAULT) + path.sep) ? abs : null;
}

/**
 * Move a meeting's transcript into Alessandro/Transcripts and point the row at its new home.
 * This is the same manual move the vault rules describe, done from the UI instead of Finder.
 * The file leaves Notes/Meetings, so scanMeetings() stops seeing it — no duplicate row.
 */
export async function attachToAlessandro(meetingId: string): Promise<{ ok: boolean; error?: string }> {
  const { data: meeting } = await db.from("meetings").select("*").eq("id", meetingId).single();
  if (!meeting) return { ok: false, error: "meeting not found" };
  const m = meeting as Meeting;

  if (isAlessandroPath(m.vault_path)) return { ok: true };

  const from = resolveInVault(m.vault_path);
  if (!from) return { ok: false, error: "bad vault path" };
  if (!fs.existsSync(from)) return { ok: false, error: `file missing: ${m.vault_path}` };

  const destDir = path.join(VAULT, ALESSANDRO_TRANSCRIPTS);
  fs.mkdirSync(destDir, { recursive: true });

  // Never clobber an existing transcript — suffix instead. Losing a call to a name collision
  // would be silent and unrecoverable.
  const base = path.basename(m.vault_path);
  let target = path.join(destDir, base);
  if (fs.existsSync(target) && path.resolve(target) !== path.resolve(from)) {
    const stem = base.replace(/\.md$/, "");
    let n = 2;
    while (fs.existsSync(target)) target = path.join(destDir, `${stem}_${n++}.md`);
  }

  try {
    fs.renameSync(from, target);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "move failed" };
  }

  const rel = path.relative(VAULT, target);
  const { error } = await db
    .from("meetings")
    .update({ vault_path: rel, account_id: null, status: "matched" })
    .eq("id", meetingId);
  if (error) {
    // Put the file back rather than leaving disk and DB disagreeing about where it lives.
    try { fs.renameSync(target, from); } catch {}
    return { ok: false, error: error.message };
  }
  return { ok: true };
}

/** Send a meeting back to the Meetings inbox, moving its file out of Alessandro/Transcripts. */
export async function detachFromAlessandro(meetingId: string): Promise<{ ok: boolean; error?: string }> {
  const { data: meeting } = await db.from("meetings").select("*").eq("id", meetingId).single();
  if (!meeting) return { ok: false, error: "meeting not found" };
  const m = meeting as Meeting;
  if (!isAlessandroPath(m.vault_path)) return { ok: true };

  const from = resolveInVault(m.vault_path);
  if (!from || !fs.existsSync(from)) return { ok: false, error: "file missing" };

  const destDir = path.join(VAULT, "Notes", "Meetings", "Unorganized");
  fs.mkdirSync(destDir, { recursive: true });
  const target = path.join(destDir, path.basename(m.vault_path));
  if (fs.existsSync(target)) return { ok: false, error: "a file with that name is already in the inbox" };

  try {
    fs.renameSync(from, target);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "move failed" };
  }

  const { error } = await db
    .from("meetings")
    .update({ vault_path: path.relative(VAULT, target), status: "unmatched", summary: null, processed_at: null })
    .eq("id", meetingId);
  if (error) {
    try { fs.renameSync(target, from); } catch {}
    return { ok: false, error: error.message };
  }
  return { ok: true };
}

export interface KbFile {
  name: string;
  size: number;
  updated_at: string;
}

/** The KB topic files as they exist on disk — this tab reads the vault, not the DB. */
export function listKbFiles(): KbFile[] {
  const dir = path.join(VAULT, ALESSANDRO_KB);
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(".md"));
  } catch {
    return [];
  }
  return names
    .map((name) => {
      const st = fs.statSync(path.join(dir, name));
      return { name, size: st.size, updated_at: st.mtime.toISOString() };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Read one KB topic file for display. */
export function readKbFile(name: string): string | null {
  // Basename-only — no traversal out of the KB folder via a crafted name.
  if (name !== path.basename(name) || !name.endsWith(".md")) return null;
  try {
    return fs.readFileSync(path.join(VAULT, ALESSANDRO_KB, name), "utf-8");
  } catch {
    return null;
  }
}

// One KB run at a time. The skill does read-modify-write on shared topic files, so two
// concurrent runs would interleave edits and lose one of them.
const inFlight = new Set<string>();
let kbBusy = false;

/**
 * Run the /alessandro-kb skill over one transcript, headless.
 *
 * We invoke the real skill rather than reimplementing its rules here so the KB written from
 * this button is identical to the KB written from the terminal. The skill edits vault files
 * itself, so unlike processMeeting() there's nothing to write back to Supabase beyond status.
 */
export async function processIntoKb(meetingId: string): Promise<{ ok: boolean; error?: string; report?: string }> {
  if (inFlight.has(meetingId)) return { ok: false, error: "already processing" };
  if (kbBusy) return { ok: false, error: "another KB run is in progress — one at a time" };

  const { data: meeting } = await db.from("meetings").select("*").eq("id", meetingId).single();
  if (!meeting) return { ok: false, error: "meeting not found" };
  const m = meeting as Meeting;
  if (!isAlessandroPath(m.vault_path)) return { ok: false, error: "not an Alessandro transcript" };

  const filename = path.basename(m.vault_path);
  const abs = resolveInVault(m.vault_path);
  if (!abs || !fs.existsSync(abs)) return { ok: false, error: "transcript file missing" };

  inFlight.add(meetingId);
  kbBusy = true;
  try {
    // The skill's own prose report is the value here — no JSON_CONTRACT, since we want the
    // "what was added where" summary to show in the UI.
    const report = await runClaude({
      prompt:
        `/alessandro-kb ${filename}\n\n` +
        `Process this transcript into the Knowledge Base following the skill exactly. ` +
        `Never delete or rewrite existing entries — only add. When you are done, end your reply ` +
        `with a short plain-text report: which KB files you changed, what you added to each, and ` +
        `any contradictions you flagged for review.`,
      allowedTools: ["Read", "Write", "Edit", "Grep", "Glob"],
      noMcp: true,
      // The skill reads a full transcript, then read-modify-writes several topic files.
      // 2 minutes (the runClaude default) is nowhere near enough.
      timeoutMs: 900_000,
    });

    const { error } = await db
      .from("meetings")
      .update({
        status: "processed",
        summary: report.slice(0, 4000),
        processed_at: new Date().toISOString(),
      })
      .eq("id", meetingId);
    if (error) return { ok: false, error: error.message };

    return { ok: true, report };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "kb run failed" };
  } finally {
    inFlight.delete(meetingId);
    kbBusy = false;
  }
}
