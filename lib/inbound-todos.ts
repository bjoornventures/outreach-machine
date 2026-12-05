// Inbound email becomes to-dos.
//
// Adam, 2026-09-07: "Why is there no Gmail connection to creating to-dos? ... from Erik, for
// example — if he sends me an email that we need to reschedule, then that gets into a to-do."
//
// He is right that the first pass was half the job. lib/todo-evidence.ts reads the SENT folder to
// close to-dos Adam has already acted on; nothing read the INBOX, so a commitment someone made TO
// him — or a request he now owes an answer to — never reached the list at all. That is the same
// hole he described to Alessandro on the 6 Sept call ("there's always something new from somewhere
// else, so I don't really use it"), one channel over.
//
// ── THE THREE THINGS THAT KEEP THIS FROM BECOMING NOISE ──────────────────────────────────────
//
// 1. ONLY PEOPLE ALREADY ON THE BOARD. The Gmail query is `from:` an explicit list of addresses
//    taken from `accounts.email`. A newsletter, a recruiter or a stranger is never fetched, let
//    alone read. Widening this to the whole inbox would turn the to-do list into an inbox, which
//    is the thing it exists to replace.
//
// 2. A WATERMARK PER ACCOUNT. `accounts.last_inbound_at` is both "when they last wrote" and "how
//    far this loop has read". Without it every tick re-reads the same mail and raises the same
//    commitment hourly, forever.
//
// 3. NO DUPLICATES ACROSS CHANNELS. A commitment already on the board — because the same thing was
//    said on a call Fathom recorded — must not be added again because it was then repeated in an
//    email. Matched the same way the meeting extractor does it: normalised containment, not string
//    equality, because a re-wording ADDS words.

import { supabaseAdmin as db } from "./supabase";
import { receivedFrom } from "./gmail";
import { extractCommitments } from "./commitments";

export interface InboundResult {
  accountsChecked: number;
  mailsRead: number;
  created: { account: string; text: string; owner: string }[];
  warnings: string[];
}

/**
 * How far back to look when an account has never been read before.
 *
 * ⚠ SMALL ON PURPOSE. The dry run over 14 days produced Erik's reschedule — useful — alongside
 * "Vilgot Östlund to find a new time next week", from a thread that died 24 days ago. A first run
 * that dumps a dozen stale commitments on the board is precisely how Adam stops trusting the list,
 * and his whole complaint was that he does not use it. Three days catches anything still live and
 * dredges nothing. Older commitments still arrive the normal way: from the call that made them, or
 * by pasting the thread.
 */
const COLD_START_DAYS = 3;

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

/** Does an open to-do already say this? Containment both ways — a re-wording adds words. */
function alreadyOnTheBoard(candidate: string, existing: string[]): boolean {
  const c = new Set(norm(candidate).split(" ").filter((w) => w.length > 3));
  if (c.size === 0) return false;
  for (const e of existing) {
    const words = new Set(norm(e).split(" ").filter((w) => w.length > 3));
    if (words.size === 0) continue;
    let hit = 0;
    for (const w of c) if (words.has(w)) hit++;
    if (hit / c.size >= 0.7) return true;
  }
  return false;
}

export async function ingestInboundMail(opts: { dry?: boolean } = {}): Promise<InboundResult> {
  const warnings: string[] = [];
  const created: InboundResult["created"] = [];

  const { data: acctRows } = await db
    .from("accounts")
    .select("id, name, email, last_inbound_at")
    .not("email", "is", null);
  const accounts = (acctRows ?? []) as { id: string; name: string; email: string; last_inbound_at: string | null }[];
  if (!accounts.length) return { accountsChecked: 0, mailsRead: 0, created, warnings };

  const coldStart = new Date(Date.now() - COLD_START_DAYS * 86_400_000).toISOString();

  // ⚠ THE FLOOR APPLIES TO EVERY ACCOUNT, NOT JUST THE NEW ONES.
  //
  // `last_inbound_at` is also written by the outreach inbox, and it can be MONTHS old — Vilgot
  // Östlund's said 22 July. Reading from a watermark that stale would extract commitments out of
  // two months of dead threads on the first live tick and put a dozen stale rows on the board,
  // which is exactly how Adam stops opening this list. So the effective start is the LATER of the
  // account's watermark and the cold-start floor: old mail is treated as already handled, and the
  // watermark is simply moved forward.
  const startFor = (a: { last_inbound_at: string | null }) =>
    !a.last_inbound_at || a.last_inbound_at < coldStart ? coldStart : a.last_inbound_at;

  // One query for everyone, from the earliest effective start — Gmail takes an OR, and a request
  // per account would be a dozen round trips an hour to usually find nothing.
  const since = accounts.reduce((min, a) => (startFor(a) < min ? startFor(a) : min), startFor(accounts[0]));

  let mails;
  try {
    mails = await receivedFrom(accounts.map((a) => a.email), since);
  } catch (e) {
    warnings.push(e instanceof Error ? e.message : String(e));
    return { accountsChecked: accounts.length, mailsRead: 0, created, warnings };
  }

  for (const acct of accounts) {
    // The From header is "Name <addr>", so match on the address appearing anywhere in it.
    const mine = mails
      .filter((m) => m.from.includes(acct.email.toLowerCase()))
      .filter((m) => m.at > startFor(acct))
      .sort((a, b) => a.at.localeCompare(b.at));
    if (!mine.length) continue;

    const { data: openRows } = await db
      .from("todos").select("text").eq("account_id", acct.id).neq("state", "done");
    const existing = ((openRows ?? []) as { text: string }[]).map((r) => r.text);

    for (const mail of mine) {
      let rows;
      try {
        rows = await extractCommitments({
          text: `Subject: ${mail.subject}\n\n${mail.body}`,
          accountName: acct.name,
          origin: `email from ${acct.name}`,
        });
      } catch (e) {
        warnings.push(`${acct.name}: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }

      const fresh = rows.filter((r) => !alreadyOnTheBoard(r.text, existing));
      for (const r of fresh) {
        created.push({ account: acct.name, text: r.text, owner: r.owner });
        existing.push(r.text);
      }
      if (fresh.length && !opts.dry) {
        await db.from("todos").insert(fresh.map((r) => ({ ...r, account_id: acct.id })));
      }
    }

    // Advance the watermark even when nothing came out: mail that produced no commitment has
    // still been read, and re-reading it every hour is a model call spent to learn that again.
    if (!opts.dry) {
      const newest = mine[mine.length - 1].at;
      await db.from("accounts").update({ last_inbound_at: newest }).eq("id", acct.id);
    }
  }

  return { accountsChecked: accounts.length, mailsRead: mails.length, created, warnings };
}
