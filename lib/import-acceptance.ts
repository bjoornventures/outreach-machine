// LinkedIn acceptance detection for the unified model.
//
// A connect request that has gone out sits at "done, outcome: pending" — sent, waiting on them.
// The DM step behind it is deliberately blocked until that outcome becomes `accepted`, because
// a queue that offers you a DM to someone who never connected is a queue you learn to ignore.
//
// The problem this fixes: NOTHING in the new system could set that outcome. Acceptance was
// detected by importing LinkedIn's Connections.csv, and that importer writes to `leads`. After
// the migration, 737 contacts were stuck at "waiting" with 1,137 DMs blocked behind them — a
// third of the pipeline, frozen, with no way forward.
//
// Why a CSV and not a check against the account: the per-profile degree poll is exactly the
// "fetched an unusually large amount of profile information" behaviour that restricted the
// account four times. The export costs one page load and carries zero account risk, which is
// why it replaced the poll in the first place.

import { db } from "@/lib/db";
import { fetchAllPages } from "@/lib/supabase";
import { parseConnections } from "@/lib/import-connections";
import { normLinkedIn } from "@/lib/contacts";
import { scheduleNextStep } from "@/lib/touches";
import type { Contact, Touch } from "@/lib/types";

export interface AcceptanceResult {
  parsed: number;
  matched: number;
  /** Connect touches flipped from "sent, waiting" to "accepted". */
  accepted: number;
  /** DM steps that became workable as a result. */
  unblocked: number;
  /** Connections we hold no contact for — pipeline that exists on LinkedIn but not here. */
  unknown: number;
  /** Already recorded as accepted; left alone. */
  alreadyAccepted: number;
  samples: string[];
}

export async function importAcceptance(
  csv: string, opts: { dryRun?: boolean } = {}
): Promise<AcceptanceResult> {
  const conns = parseConnections(csv);
  const res: AcceptanceResult = {
    parsed: conns.length, matched: 0, accepted: 0, unblocked: 0,
    unknown: 0, alreadyAccepted: 0, samples: [],
  };
  if (!conns.length) return res;

  // A partial column list narrows the row type, so page over the full row and let the
  // Contact type stand — the alternative is a cast that hides a genuine mismatch later.
  const contacts = await fetchAllPages<Contact>((f, t) =>
    db.from("contacts").select("*").range(f, t));

  // Match on the normalised URL first, then on the username — the export and the scraper
  // disagree on casing and percent-encoding often enough that URL-only matching misses people.
  const byUrl = new Map<string, Contact>();
  const byUser = new Map<string, Contact>();
  for (const c of contacts) {
    const u = normLinkedIn(c.linkedin_url);
    if (u) byUrl.set(u, c);
    if (c.linkedin_username) byUser.set(c.linkedin_username.toLowerCase(), c);
  }

  const hits: Contact[] = [];
  for (const conn of conns) {
    const c = byUrl.get(normLinkedIn(conn.url) ?? "") ?? byUser.get(conn.username.toLowerCase());
    if (!c) { res.unknown += 1; continue; }
    hits.push(c);
  }
  res.matched = hits.length;
  if (!hits.length) return res;

  // Their connect touches, in one batched read.
  const ids = [...new Set(hits.map((c) => c.id))];
  const touches: Touch[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await db.from("touches")
      .select("*").in("contact_id", ids.slice(i, i + 100)).eq("channel", "linkedin_connect");
    touches.push(...((data ?? []) as Touch[]));
  }

  for (const t of touches) {
    if (t.outcome === "accepted") { res.alreadyAccepted += 1; continue; }
    const c = hits.find((x) => x.id === t.contact_id);
    if (res.samples.length < 15 && c) res.samples.push(c.full_name ?? c.id);
    if (opts.dryRun) { res.accepted += 1; continue; }

    // A connection in the export is a confirmed 1st degree, so the connect is done AND accepted
    // whatever state we thought it was in — including one we never recorded as sent.
    await db.from("touches").update({
      status: "done", outcome: "accepted",
      completed_at: t.completed_at ?? new Date().toISOString(), due_at: null,
    }).eq("id", t.id);
    await db.from("contacts").update({ linkedin_status: "connected" }).eq("id", t.contact_id);
    res.accepted += 1;

    // Date the DM now that it is genuinely workable. Without this it stays undated and the
    // person moves from "blocked" straight to "invisible", which is worse.
    const next = await scheduleNextStep(t.contact_id, t.seq, t.sequence_key);
    if (next) res.unblocked += 1;
  }
  return res;
}
