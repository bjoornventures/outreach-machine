// Live call notes — what gets typed next to the plan while the call is happening.
//
// This replaces rewriting the whole plan into a notebook before every discovery call. The plan is
// generated once and tweaked in place (see PATCH on the call-prep route); THIS is the per-call
// layer that sits beside it: a note box per phase, ticks on the questions actually asked, and one
// scratch box for everything that doesn't belong to a phase.
//
// Notes live in their own column, not inside CallPrep, for two reasons that have already bitten:
// regenerating the plan would otherwise destroy the record of what was said, and one prospect has
// several calls (discovery, then the close) against one evolving plan.
//
// The vault is still the archive. Ending a call writes the notes as markdown into the prospect's
// `Calls/` folder next to the plan it was taken against.

import { randomUUID } from "node:crypto";
import { db } from "./db";
import { writeCallDoc } from "./prospect-vault";
import type { Account, CallNoteSession, CallPrep } from "./tracking-types";

/** The scratch box at the top — anything that isn't tied to a phase. */
export const SCRATCH_KEY = "_top";

export function readSessions(value: unknown): CallNoteSession[] {
  if (!Array.isArray(value)) return [];
  return (value as CallNoteSession[]).filter((s) => s && typeof s.id === "string");
}

export async function getSessions(accountId: string): Promise<CallNoteSession[]> {
  const { data } = await db.from("accounts").select("call_notes").eq("id", accountId).single();
  return readSessions((data as { call_notes?: unknown } | null)?.call_notes);
}

/**
 * One read-modify-write at a time per account.
 *
 * Every change reads the whole `call_notes` column, changes one session and writes the column back.
 * Two of those running together (an autosave landing while End call archives) would both read the
 * old column, and whichever wrote last would silently drop the other's change. The call screen
 * already sends its saves one by one; this chain covers everything that reaches the same server
 * process, whoever sent it.
 */
const chains = new Map<string, Promise<unknown>>();
function serial<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
  const next = (chains.get(accountId) ?? Promise.resolve()).catch(() => {}).then(fn);
  chains.set(accountId, next);
  void next.catch(() => {}).finally(() => { if (chains.get(accountId) === next) chains.delete(accountId); });
  return next;
}

async function saveSessions(accountId: string, sessions: CallNoteSession[]): Promise<void> {
  const { error } = await db.from("accounts").update({ call_notes: sessions }).eq("id", accountId);
  if (error) throw new Error(error.message);
}

/** The call currently in progress, if there is one. */
export function activeSession(sessions: CallNoteSession[]): CallNoteSession | null {
  return [...sessions].reverse().find((s) => !s.ended_at) ?? null;
}

/**
 * Start a call, or hand back the one already running.
 *
 * Idempotent on purpose: opening call mode is what starts a call, and opening it twice (a reload
 * mid-call, a second tab) must not fork the notes into two sessions.
 */
export async function startSession(accountId: string, title: string): Promise<CallNoteSession> {
  return serial(accountId, () => startSessionNow(accountId, title));
}

async function startSessionNow(accountId: string, title: string): Promise<CallNoteSession> {
  const sessions = await getSessions(accountId);
  const live = activeSession(sessions);
  if (live) return live;

  const session: CallNoteSession = {
    id: randomUUID(),
    title: title.trim() || "Discovery call",
    started_at: new Date().toISOString(),
    ended_at: null,
    notes: {},
    asked: [],
    vault_path: null,
  };
  await saveSessions(accountId, [...sessions, session]);
  return session;
}

/**
 * Merge a partial update into one session.
 *
 * `notes` merges key by key rather than replacing the map: the client autosaves whichever box was
 * just typed in, and a whole-map replace would let a stale tab wipe the phases it hadn't loaded.
 */
export async function patchSession(
  accountId: string,
  sessionId: string,
  patch: { title?: string; notes?: Record<string, string>; asked?: string[] },
): Promise<CallNoteSession | null> {
  return serial(accountId, () => patchSessionNow(accountId, sessionId, patch));
}

async function patchSessionNow(
  accountId: string,
  sessionId: string,
  patch: { title?: string; notes?: Record<string, string>; asked?: string[] },
): Promise<CallNoteSession | null> {
  const sessions = await getSessions(accountId);
  const i = sessions.findIndex((s) => s.id === sessionId);
  if (i === -1) return null;

  const next: CallNoteSession = {
    ...sessions[i],
    title: patch.title ?? sessions[i].title,
    notes: patch.notes ? { ...sessions[i].notes, ...patch.notes } : sessions[i].notes,
    asked: patch.asked ?? sessions[i].asked,
  };
  const all = [...sessions];
  all[i] = next;
  await saveSessions(accountId, all);
  return next;
}

/** End the call and archive it to the vault. The DB copy is what the UI reads; the vault is the record. */
export async function endSession(
  account: Account,
  sessionId: string,
): Promise<CallNoteSession | null> {
  return serial(account.id, () => endSessionNow(account, sessionId));
}

async function endSessionNow(
  account: Account,
  sessionId: string,
): Promise<CallNoteSession | null> {
  const sessions = await getSessions(account.id);
  const i = sessions.findIndex((s) => s.id === sessionId);
  if (i === -1) return null;

  const ended: CallNoteSession = { ...sessions[i], ended_at: new Date().toISOString() };

  // Best-effort, exactly like the plan's own vault write: a failed disk write must never throw away
  // notes taken during a live call.
  try {
    ended.vault_path = writeCallDoc(
      account,
      notesFilename(account, ended),
      notesMarkdown(account, ended, account.call_prep as CallPrep | null),
    );
  } catch (e) {
    console.error(`[call-notes] vault write for ${account.name} failed:`, e);
  }

  const all = [...sessions];
  all[i] = ended;
  await saveSessions(account.id, all);
  return ended;
}

/**
 * Local wall-clock, not UTC.
 *
 * A call taken at 10:53 in Bali writes `02:53` if you slice the ISO string, and eight hours is
 * enough to make a note read as the wrong call — or, near midnight, land in the wrong day's file.
 * sv-SE gives ISO-shaped output (YYYY-MM-DD HH:MM) from the machine's own timezone.
 */
function localStamp(iso: string): { day: string; time: string } {
  const d = new Date(iso);
  return {
    day: d.toLocaleDateString("sv-SE"),
    time: d.toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" }),
  };
}

function slug(s: string): string {
  return s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "call";
}

function notesFilename(account: Account, s: CallNoteSession): string {
  return `${localStamp(s.started_at).day}_${slug(s.title)}_notes.md`;
}

/**
 * The notes as a vault document.
 *
 * Written against the plan, not on their own: each phase's heading carries the phase's purpose and
 * the questions that were ticked, so six months later the note reads as a record of a conversation
 * rather than a list of orphan sentences. Phases with nothing written under them are skipped.
 */
export function notesMarkdown(account: Account, s: CallNoteSession, prep: CallPrep | null): string {
  const who = account.company ?? account.name;
  const L: string[] = [];

  L.push(`# ${s.title} — ${who}`);
  L.push("");
  const start = localStamp(s.started_at);
  L.push(`> ${start.day} ${start.time}${s.ended_at ? ` – ${localStamp(s.ended_at).time}` : ""}`);
  if (prep?.vault_path) L.push(`> Plan: [[${prep.vault_path.split("/").pop()?.replace(/\.md$/, "")}]]`);
  L.push("");

  const scratch = (s.notes[SCRATCH_KEY] ?? "").trim();
  if (scratch) {
    L.push("## Notes");
    L.push("");
    L.push(scratch);
    L.push("");
  }

  for (const ph of prep?.phases ?? []) {
    const body = (s.notes[ph.key] ?? "").trim();
    const asked = ph.questions
      .map((q, i) => ({ q, i }))
      .filter(({ i }) => s.asked.includes(`${ph.key}:${i}`));
    if (!body && !asked.length) continue;

    L.push(`## ${ph.key ? `${ph.key} · ` : ""}${ph.title}`);
    L.push("");
    if (asked.length) {
      L.push("**Asked:**");
      for (const { q } of asked) L.push(`- ${q.question}`);
      L.push("");
    }
    if (body) { L.push(body); L.push(""); }
  }

  // Notes taken before any plan existed still have to land somewhere readable.
  if (!prep) {
    for (const [k, v] of Object.entries(s.notes)) {
      if (k === SCRATCH_KEY || !v.trim()) continue;
      L.push(`## ${k}`);
      L.push("");
      L.push(v.trim());
      L.push("");
    }
  }

  return L.join("\n");
}
