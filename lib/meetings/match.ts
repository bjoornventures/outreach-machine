import { db } from "@/lib/db";
import { fetchAllPages } from "@/lib/supabase";
import type { Account, Meeting } from "@/lib/tracking-types";

/** The vault owner appears in every call — never a match signal. */
const OWNER_NAME = process.env.OWNER_NAME || "Adam Bjöörn";

function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

interface Candidate {
  account: Account;
  nameNorm: string;
  nameParts: string[];
  companyNorm: string | null;
}

/**
 * Match a meeting to an account by comparing account names/companies against
 * the meeting's title + participants + speakers. CONSERVATIVE by design:
 * only a full-name hit (all name parts present in one candidate string) or a
 * company-name hit in the title auto-attaches. Anything weaker stays in the
 * inbox for one-click manual attach.
 */
export function matchMeetingToAccount(meeting: Meeting, accounts: Account[]): Account | null {
  const ownerNorm = normalize(OWNER_NAME);
  const haystacks: string[] = [
    ...(meeting.title ? [meeting.title] : []),
    ...((meeting.participants ?? []) as string[]),
  ]
    .map(normalize)
    .filter((h) => h && h !== ownerNorm);

  if (!haystacks.length) return null;

  const candidates: Candidate[] = accounts
    .filter((a) => normalize(a.name) !== ownerNorm) // owner's own brand: manual attach only
    .map((a) => ({
      account: a,
      nameNorm: normalize(a.name),
      nameParts: normalize(a.name).split(" ").filter((p) => p.length > 1),
      companyNorm: a.company ? normalize(a.company) : null,
    }));

  const hits: Account[] = [];
  for (const c of candidates) {
    const fullNameHit = c.nameParts.length > 0 && haystacks.some((h) => c.nameParts.every((p) => h.includes(p)));
    const titleNorm = meeting.title ? normalize(meeting.title) : "";
    const companyHit = Boolean(c.companyNorm && c.companyNorm.length > 3 && titleNorm.includes(c.companyNorm));
    if (fullNameHit || companyHit) hits.push(c.account);
  }

  // Ambiguous (two accounts hit) → leave for manual attach.
  return hits.length === 1 ? hits[0] : null;
}

/** Run the matcher over all unmatched meetings. Returns how many were attached. */
export async function matchUnmatched(): Promise<number> {
  // Both reads are whole-table and paginated (see fetchAllPages): a truncated ACCOUNTS list is the
  // dangerous one — a meeting would be compared against a partial roster and silently left unmatched.
  const meetings = await fetchAllPages<Meeting>((from, to) =>
    db.from("meetings").select("*").eq("status", "unmatched").range(from, to));
  if (!meetings.length) return 0;

  const accounts = await fetchAllPages<Account>((from, to) =>
    db.from("accounts").select("*").range(from, to));
  if (!accounts.length) return 0;

  let attached = 0;
  for (const m of meetings) {
    const account = matchMeetingToAccount(m, accounts);
    if (!account) continue;
    const { error } = await db
      .from("meetings")
      .update({ account_id: account.id, status: "matched" })
      .eq("id", m.id);
    if (!error) attached++;
  }
  return attached;
}
