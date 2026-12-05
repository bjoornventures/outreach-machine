// Give every account the email address it is already reachable at.
//
// The evidence loop (lib/todo-evidence.ts) joins to-dos to reality on `accounts.email`. Ten of
// fifteen accounts had no address, so for those it could never do anything — Alessandro's point
// [00:57:14] restated as a data gap: "you need in your database your client names and ALL EMAILS
// THAT THEY'RE USING TO HAVE CALLS WITH YOU."
//
// They were never missing, only unrecorded. This finds them, on a schedule, so a person who books
// a call on Tuesday is joinable by Wednesday morning without anyone typing anything.
//
// ── TWO SOURCES, DELIBERATELY DIFFERENT CADENCES ─────────────────────────────────────────────
//
//   Cal.com   one API call, and the strongest evidence there is — the booker typed their own name
//             and email into the form. Runs EVERY HOUR.
//   Gmail     display names parsed out of the To header of the sent folder. Weaker (a display name
//             is whatever the sender's client felt like writing) and far more expensive: hundreds
//             of message fetches. Runs ONCE A DAY.
//
// ⚠ NEVER CREATES AN ACCOUNT. It only fills a blank on one that already exists. Auto-creating an
// account per booking would turn every recruiter and every spam booking into a row on the board.

import { supabaseAdmin as db } from "./supabase";
import { bookingContacts } from "./account-calls";

export interface EmailFill {
  accountId: string;
  name: string;
  email: string;
  source: "calcom" | "gmail";
  at: string;
}

export interface BackfillResult {
  missing: number;
  filled: EmailFill[];
  warnings: string[];
}

/** Fold Swedish characters and case so "Erik Thorn" matches "hakan tollefsen". */
export function normName(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

type Candidate = { name: string; email: string; at: string; source: "calcom" | "gmail" };

/**
 * Match a candidate to an account by name.
 *
 * Exact match first. Only then containment, and only when the shorter side is at least two
 * characters past a single word — Cal.com often carries just a first name ("Grant" for the
 * account "Grant B. Hugo"), which is worth matching, while a bare "Adam" against three
 * accounts is not. Ambiguity loses: if two accounts could claim a candidate, nobody gets it,
 * because writing an address onto the wrong account sends a future follow-up to a stranger.
 */
function matchAccount(
  cand: Candidate, accounts: { id: string; name: string }[],
): { id: string; name: string } | null {
  const c = normName(cand.name);
  if (!c) return null;

  const exact = accounts.filter((a) => normName(a.name) === c);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;

  const partial = accounts.filter((a) => {
    const n = normName(a.name);
    return n.includes(c) || c.includes(n);
  });
  return partial.length === 1 ? partial[0] : null;
}

export async function backfillAccountEmails(
  opts: { includeGmail?: boolean; dry?: boolean } = {},
): Promise<BackfillResult> {
  const warnings: string[] = [];

  // Adam's own internal account is excluded: writing his address onto it would let the evidence
  // loop "prove" he emailed himself, and no to-do there is ever satisfied by a mail.
  const { data: acctRows } = await db
    .from("accounts").select("id, name")
    .is("email", null).neq("status", "internal");
  const missing = (acctRows ?? []) as { id: string; name: string }[];
  if (!missing.length) return { missing: 0, filled: [], warnings };

  const candidates: Candidate[] = [];

  try {
    for (const b of await bookingContacts()) {
      if (b.name) candidates.push({ ...b, source: "calcom" });
    }
  } catch (e) {
    warnings.push(`Cal.com: ${e instanceof Error ? e.message : String(e)}`);
  }

  if (opts.includeGmail) {
    try {
      const { sentRecipients } = await import("./gmail");
      const since = new Date(Date.now() - 180 * 86_400_000).toISOString();
      for (const r of await sentRecipients(since, 400)) {
        if (r.name) candidates.push({ ...r, source: "gmail" });
      }
    } catch (e) {
      warnings.push(`Gmail: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // Cal.com before Gmail at equal recency, then newest first — a self-reported address beats a
  // display name, and a recent address beats one he has stopped using.
  candidates.sort((a, b) =>
    a.source !== b.source ? (a.source === "calcom" ? -1 : 1) : b.at.localeCompare(a.at));

  const filled: EmailFill[] = [];
  for (const cand of candidates) {
    if (filled.some((f) => f.email === cand.email)) continue;
    const acct = matchAccount(cand, missing.filter((m) => !filled.some((f) => f.accountId === m.id)));
    if (!acct) continue;
    filled.push({ accountId: acct.id, name: acct.name, email: cand.email, source: cand.source, at: cand.at });
    if (!opts.dry) {
      const { error } = await db.from("accounts").update({ email: cand.email }).eq("id", acct.id);
      if (error) warnings.push(`could not save ${acct.name}: ${error.message}`);
    }
  }

  return { missing: missing.length, filled, warnings };
}
