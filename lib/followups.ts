// The two nurtures that outlive the cold sequence — read in one place, because they are the two
// lists Adam has to remember on his own.
//
// Alessandro, 2026-09-06: the yes is the WhatsApp number, and the mechanic after that is "if you
// have 20 or 30 people on WhatsApp, just by following up on a weekly basis it's gonna land you a
// client." That is a list you keep for months. The nine post-Loom follow-ups are the same shape:
// the Loom is the most expensive thing given away, and letting the person who watched it go quiet
// costs more than any number of unsent cold messages.
//
// Both already existed — the WhatsApp queue and the Loom-sent column were both on /track. But
// /track is the COLD board: eleven columns of people who have never answered, ordered by a daily
// LinkedIn budget. The warmest two lists in the business were rows inside it, so they were only
// ever seen while doing something else. This module is what makes them a place of their own.
//
// No row shipping and no `select *`: both reads are bounded by "still running", which is a small
// set by construction, and both name their columns.

import { db } from "./db";
import { renderTemplate } from "@/lib/copy/index";
import { planByKey } from "./sequence-plan";
import { loomAttachment, type LoomAttachment } from "./loom-followup";

export interface LoomPerson {
  id: string;
  full_name: string | null;
  company: string | null;
  language: "sv" | "en" | null;
  linkedin_url: string | null;
  loom_url: string | null;
  loom_sent_at: string | null;
  whatsapp: string | null;
  /** How many have gone out, and how many there are. */
  step: number;
  total: number;
  /** The next pending follow-up: its touch id, when it is due, and the message itself. */
  touch_id: string | null;
  next_at: string | null;
  /** Whole days past due. 0 when it is not due yet. */
  overdue: number;
  copy: string | null;
  /** Every follow-up sent and still no answer — the sequence has nothing left to say. */
  exhausted: boolean;
  /** Days since the Loom went out. The number that makes a stalled row obvious. */
  age: number;
  /**
   * Set when this step is a GIF rather than text. `copy` is empty in that case, and the card
   * shows the search term instead of a copy button — there is nothing to paste.
   */
  attach: LoomAttachment | null;
}

type ContactRow = {
  id: string; full_name: string | null; first_name: string | null; company: string | null;
  website: string | null; language: "sv" | "en" | null; linkedin_url: string | null;
  loom_url: string | null; loom_sent_at: string | null; whatsapp: string | null;
};

type TouchRow = {
  id: string; contact_id: string; seq: number; template_key: string | null;
  status: string; due_at: string | null;
};

const COLS =
  "id, full_name, first_name, company, website, language, linkedin_url, loom_url, loom_sent_at, whatsapp";

const days = (iso: string | null) =>
  iso ? Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000)) : 0;

/**
 * Everyone who has the Loom and has not booked.
 *
 * `loom_sent_at` is the flag, and it is checked against `status` explicitly: a booked contact
 * keeps the timestamp forever and would otherwise sit in this list after the call was in the
 * diary. Same rule the board uses — see lib/track-board.ts.
 */
export async function loomLane(): Promise<LoomPerson[]> {
  const { data, error } = await db.from("contacts").select(COLS)
    .not("loom_sent_at", "is", null)
    .in("status", ["active", "replied", "ready", "scored"])
    .is("hold", null)
    .order("loom_sent_at", { ascending: true })
    .limit(300);
  if (error) throw new Error(error.message);

  const people = (data ?? []) as unknown as ContactRow[];
  if (!people.length) return [];

  const touches = new Map<string, TouchRow[]>();
  const ids = people.map((c) => c.id);
  for (let i = 0; i < ids.length; i += 100) {
    // Batched: an `.in()` with hundreds of ids builds a URL long enough to be rejected.
    const { data: ts, error: tErr } = await db.from("touches")
      .select("id, contact_id, seq, template_key, status, due_at")
      .in("contact_id", ids.slice(i, i + 100))
      .eq("sequence_key", "post_loom")
      .order("seq", { ascending: true });
    if (tErr) throw new Error(tErr.message);
    for (const t of (ts ?? []) as TouchRow[]) {
      const arr = touches.get(t.contact_id) ?? [];
      arr.push(t);
      touches.set(t.contact_id, arr);
    }
  }

  const total = planByKey("post_loom").length;
  const now = new Date().toISOString();

  const rows = people.map((c) => {
    const ts = touches.get(c.id) ?? [];
    const done = ts.filter((t) => t.status === "done").length;
    const next = ts.find((t) => t.status === "pending");
    // The copy is resolved from the CODE plan, never from the label frozen on the touch row —
    // an edited template has to reach the person who has not been written to yet.
    const copy = next?.template_key
      ? renderTemplate(next.template_key, {
          full_name: c.full_name, first_name: c.first_name, company: c.company,
          language: (c.language ?? "en") as "sv" | "en",
          website: c.website, loom_url: c.loom_url, value_snippet: null, asset_url: null,
        }).body.trim() || null
      : null;

    return {
      id: c.id,
      full_name: c.full_name,
      company: c.company,
      language: c.language,
      linkedin_url: c.linkedin_url,
      loom_url: c.loom_url,
      loom_sent_at: c.loom_sent_at,
      whatsapp: c.whatsapp,
      step: done,
      total,
      touch_id: next?.id ?? null,
      next_at: next?.due_at ?? null,
      overdue: next?.due_at && next.due_at <= now ? days(next.due_at) : 0,
      copy,
      // No pending touch and every one of them done — the sequence is spent. Distinct from
      // "nothing scheduled", which is a Loom that was logged before the sequence existed and is
      // the more dangerous case: it looks fine and will never come due again.
      exhausted: !next,
      age: days(c.loom_sent_at),
      // Keyed off seq, which IS the 1-based step number — the same key the copy registry uses.
      attach: next ? loomAttachment(next.seq) : null,
    };
  });

  // Overdue first, then whatever is due soonest, then the ones with nothing scheduled at all —
  // which sort last only because they are permanent, not because they matter least.
  return rows.sort((a, b) => {
    if (a.overdue !== b.overdue) return b.overdue - a.overdue;
    if (a.next_at && b.next_at) return a.next_at < b.next_at ? -1 : 1;
    if (a.next_at) return -1;
    if (b.next_at) return 1;
    return b.age - a.age;
  });
}
