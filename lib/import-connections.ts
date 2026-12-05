import { supabaseAdmin, fetchAllPages } from "./supabase";
import { usernameFromUrl } from "./linkedin";
import type { LeadStatus } from "./types";

function chunk<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

// A person in the connections export is a CONFIRMED 1st-degree connection. Any lead still in the
// pre-acceptance funnel therefore gets reconciled forward to "accepted" (→ the scoring tab). This
// is a far more reliable, zero-account-risk acceptance check than the per-profile MCP degree poll.
const PRE_ACCEPT: LeadStatus[] = ["sourced", "connect_queued", "connect_sent"];

export interface ImportResult {
  total: number;        // connections parsed from the CSV
  added: number;        // brand-new leads inserted as accepted
  backfilled: number;   // existing name-only leads that got their profile_url filled in
  reconciled: number;   // existing pending leads flipped → accepted (they'd accepted)
  alreadyInPipeline: number; // already accepted/scored/messaged — left as-is
}

/** Minimal CSV field splitter that respects double-quoted fields (company/position can hold commas). */
function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else { if (c === '"') q = true; else if (c === ",") { out.push(cur); cur = ""; } else cur += c; }
  }
  out.push(cur);
  return out;
}

/** Parse LinkedIn's Connections.csv — it has a 3-line "Notes:" preamble before the real header. */
export function parseConnections(csv: string): { full_name: string; url: string; username: string; company: string; position: string }[] {
  const lines = csv.split(/\r?\n/);
  const headerIdx = lines.findIndex((l) => /^First Name,\s*Last Name,\s*URL/i.test(l));
  if (headerIdx === -1) return [];
  const rows: { full_name: string; url: string; username: string; company: string; position: string }[] = [];
  for (const line of lines.slice(headerIdx + 1)) {
    if (!line.trim()) continue;
    const [first, last, url, , company, position] = splitCsv(line);
    if (!url || !/\/in\//.test(url)) continue;
    const username = usernameFromUrl(url.trim());
    if (!username) continue;
    const full_name = `${(first || "").trim()} ${(last || "").trim()}`.trim();
    if (!full_name) continue;
    rows.push({ full_name, url: url.trim(), username, company: (company || "").trim(), position: (position || "").trim() });
  }
  return rows;
}

/** Import a LinkedIn Connections.csv: add missing connections as `accepted`, reconcile pending ones. */
export async function importConnectionsCsv(csv: string): Promise<ImportResult> {
  const conns = parseConnections(csv);
  const res: ImportResult = { total: conns.length, added: 0, backfilled: 0, reconciled: 0, alreadyInPipeline: 0 };
  if (!conns.length) return res;

  // Match existing leads by ONLY the connections in this CSV — targeted queries, not a capped full
  // scan. Loading "the newest 5000 leads" silently dropped acceptances once the table grew past that:
  // an older pending lead who'd accepted wasn't in the map, so it was neither reconciled nor inserted
  // (the dup-safe upsert skips it). Querying by the CSV's usernames/URLs has no such ceiling.
  type Row = { id: string; status: string; linkedin_username: string | null; profile_url: string };
  const byUser = new Map<string, { id: string; status: string }>();
  const record = (l: Row) => {
    const u = (l.linkedin_username || usernameFromUrl(l.profile_url) || "").toLowerCase();
    if (u && !byUser.has(u)) byUser.set(u, { id: l.id, status: l.status });
  };
  const usernames = [...new Set(conns.map((c) => c.username.toLowerCase()))];
  for (const batch of chunk(usernames, 150)) {
    const { data } = await supabaseAdmin.from("leads")
      .select("id,status,linkedin_username,profile_url").in("linkedin_username", batch);
    for (const l of (data ?? []) as Row[]) record(l);
  }
  // Also match by profile_url for any lead whose username wasn't stored in linkedin_username.
  for (const batch of chunk(conns.map((c) => c.url), 100)) {
    const { data } = await supabaseAdmin.from("leads")
      .select("id,status,linkedin_username,profile_url").in("profile_url", batch);
    for (const l of (data ?? []) as Row[]) record(l);
  }

  const now = new Date().toISOString();
  // Name-only leads (source 'screenshot' — imported from Adam's Connections screenshots) have NO
  // profile_url or username, so the two lookups above can never match them. Without this pass the
  // CSV inserts a second row for the same person and the original stays URL-less forever — which is
  // why "open profile" 404'd on them. The CSV is the authoritative place their URL exists, so match
  // those rows by name and BACKFILL the URL onto the lead already carrying their kit + history.
  type NameRow = { id: string; status: string; full_name: string };
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const byName = new Map<string, { id: string; status: string } | null>(); // null = ambiguous, skip
  {
    // Paginated — a truncated scan here silently skips backfilling URLs onto the leads in the tail.
    const data = await fetchAllPages<NameRow>((from, to) => supabaseAdmin.from("leads")
      .select("id,status,full_name").is("profile_url", null).range(from, to));
    for (const l of data) {
      const k = norm(l.full_name);
      if (!k) continue;
      // Two URL-less leads with the same name — we can't tell which is which, so backfill neither
      // rather than risk stapling a stranger's profile onto a lead Adam is mid-conversation with.
      byName.set(k, byName.has(k) ? null : { id: l.id, status: l.status });
    }
  }

  const toInsert: Record<string, unknown>[] = [];
  const reconcileIds: string[] = [];
  const backfills: { id: string; url: string; username: string; status: string }[] = [];
  const seen = new Set<string>();
  const claimed = new Set<string>(); // a name-only lead can only absorb ONE csv row
  for (const c of conns) {
    const key = c.username.toLowerCase();
    if (seen.has(key)) continue; // CSV can contain dupes
    seen.add(key);
    const match = byUser.get(key);
    const named = match ? undefined : byName.get(norm(c.full_name));
    if (match) {
      if (PRE_ACCEPT.includes(match.status as LeadStatus)) reconcileIds.push(match.id);
      else res.alreadyInPipeline++;
    } else if (named && !claimed.has(named.id)) {
      claimed.add(named.id);
      backfills.push({ id: named.id, url: c.url, username: c.username, status: named.status });
    } else {
      toInsert.push({
        full_name: c.full_name, company: c.company || null, headline: c.position || null,
        profile_url: c.url, linkedin_username: c.username, degree: "1st",
        source: "manual", status: "accepted", accepted_at: now,
      });
    }
  }

  // Backfill URLs onto name-only leads. One update each (each carries a different URL), and the
  // status only moves FORWARD — a lead already at message_sent must not be dragged back to accepted.
  for (const b of backfills) {
    const patch: Record<string, unknown> = { profile_url: b.url, linkedin_username: b.username, degree: "1st" };
    if (PRE_ACCEPT.includes(b.status as LeadStatus)) { patch.status = "accepted"; patch.accepted_at = now; }
    const { error } = await supabaseAdmin.from("leads").update(patch).eq("id", b.id);
    // A unique-index clash means some other lead already owns that URL — leave this one name-only
    // rather than failing the whole import.
    if (!error) res.backfilled++;
  }

  // Reconcile pending → accepted (chunked update via id list).
  for (let i = 0; i < reconcileIds.length; i += 200) {
    const batch = reconcileIds.slice(i, i + 200);
    const { error } = await supabaseAdmin.from("leads")
      .update({ status: "accepted", accepted_at: now, degree: "1st" }).in("id", batch);
    if (error) throw new Error(error.message);
    res.reconciled += batch.length;
  }
  // Insert brand-new connections (ignore dup profile_url from races).
  for (let i = 0; i < toInsert.length; i += 200) {
    const batch = toInsert.slice(i, i + 200);
    const { data, error } = await supabaseAdmin.from("leads")
      .upsert(batch, { onConflict: "profile_url", ignoreDuplicates: true }).select("id");
    if (error) throw new Error(error.message);
    res.added += data?.length ?? 0;
  }
  return res;
}
