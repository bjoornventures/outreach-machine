import { db, outreachDb, outreachConfigured } from "@/lib/db";
import { fetchAllPages } from "@/lib/supabase";
import { slugify, uniqueSlug } from "@/lib/accounts";
import { ensureProspectFolders, writeIndexNote } from "@/lib/prospect-vault";
import type { Account, AccountStatus } from "@/lib/tracking-types";

/**
 * The ONLY outreach lead status that earns an account: a booked call.
 *
 * This used to be seven statuses plus `is_warm` — "a real relationship exists". It doesn't. Someone
 * who accepted a connection request has no relationship; someone scored by an AI has less than that.
 * One click of the sweep on 17 Aug turned 2 471 leads into **514 prospect accounts and 514 folders
 * in the Obsidian vault**, and the hourly cron was quietly heading for the same number on its own.
 *
 * A lead is a lead. It lives in `leads`, it's worked from the LinkedIn tabs, and it has everything
 * the funnel needs. An ACCOUNT is a different, heavier thing: a vault folder, call prep, meetings,
 * a knowledge base, to-dos. That's earned by booking a call — or by Adam adding someone by hand
 * (referrals, inbound, people he met), which goes through POST /api/prospects and is untouched here.
 */
const IMPORT_STATUSES = ["call_booked"];

export interface OutreachLead {
  id: string;
  full_name: string | null;
  headline: string | null;
  company: string | null;
  profile_url: string;
  status: string;
  is_warm: boolean | null;
  warm_note: string | null;
  loom_sent: boolean | null;
  raw_profile: Record<string, unknown> | null;
  search_profile?: Record<string, unknown> | null;
  language?: string | null;
}

export interface OutreachScore {
  lead_id: string;
  total: number | null;
  tier: string | null;
  breakdown: Record<string, unknown> | null;
}

function mapStatus(lead: OutreachLead): AccountStatus {
  if (lead.status === "call_booked") return "call_booked";
  if (lead.is_warm || lead.loom_sent) return "value_given";
  return "new";
}

// Only forward status TO call_booked from an earlier prospect stage. Never regress an account you've
// manually moved on to proposal/won/lost, and never touch a client — otherwise every hourly import
// drags a promoted account back to call_booked, a status the client-status readers don't handle.
const CALL_BOOKED_FORWARD_FROM: AccountStatus[] = ["new", "value_given"];

type ExistingAccount = { id: string; outreach_lead_id: string; status: AccountStatus; kind: string };

/**
 * Turn one outreach lead into a prospect account — the single path from the LinkedIn funnel into
 * the CRM.
 *
 * Called from two places and it must behave identically in both: the hourly bulk import, and the
 * "Booked call" button on a Track card (lib/leads.ts:markCallBooked). Duplicating this mapping was
 * how Clientco ended up with a meeting that couldn't be attached to anything — the account simply
 * never got created.
 *
 * Idempotent: keyed on outreach_lead_id, and it never clobbers fields Adam edited by hand.
 * Pass `existing` when the caller already has the account row (the bulk loop prefetches them all)
 * to skip the lookup.
 *
 * Returns the account id, or null if the insert failed.
 */
export async function upsertAccountFromLead(
  lead: OutreachLead,
  score?: OutreachScore | null,
  existing?: ExistingAccount | null
): Promise<{ id: string | null; created: boolean }> {
  const name = lead.full_name?.trim() || "Unknown";

  let current = existing;
  if (current === undefined) {
    const { data } = await db
      .from("accounts")
      .select("id, outreach_lead_id, status, kind")
      .eq("outreach_lead_id", lead.id)
      .maybeSingle();
    current = (data as ExistingAccount) ?? null;
  }

  if (current) {
    // Existing account: refresh score/status-forward only (don't clobber manual edits).
    const patch: Record<string, unknown> = {};
    if (score?.total != null) {
      patch.potential_score = score.total;
      patch.potential_tier = score.tier;
      patch.potential_breakdown = score.breakdown;
    }
    // The scrape is the raw material for call prep and the concept, so keep it fresh even on
    // accounts that already exist — a re-enriched lead has better data than the day it was imported.
    if (lead.raw_profile || lead.search_profile) {
      patch.profile_snapshot = { ...(lead.search_profile ?? {}), ...(lead.raw_profile ?? {}) };
    }
    if (
      lead.status === "call_booked" &&
      current.kind !== "client" &&
      CALL_BOOKED_FORWARD_FROM.includes(current.status)
    ) {
      patch.status = "call_booked";
    }
    if (Object.keys(patch).length) {
      const { error } = await db.from("accounts").update(patch).eq("id", current.id);
      if (error) return { id: null, created: false };
    }
    return { id: current.id, created: false };
  }

  const slug = await uniqueSlug(slugify(name));
  const account = {
    kind: "prospect" as const,
    name,
    company: lead.company,
    slug,
    linkedin_url: lead.profile_url,
    source: "outreach" as const,
    outreach_lead_id: lead.id,
    status: mapStatus(lead),
    language: lead.language ?? null,
    potential_score: score?.total ?? null,
    potential_tier: score?.tier ?? null,
    potential_breakdown: score?.breakdown ?? null,
    // Everything the qualifier already paid Apify for — headline, about, posts, company, engagement.
    // Call prep and the concept are written from this, so it must land on the account, not stay
    // stranded on the lead row in the outreach half of the schema.
    profile_snapshot:
      lead.raw_profile || lead.search_profile
        ? { ...(lead.search_profile ?? {}), ...(lead.raw_profile ?? {}) }
        : null,
    notes: lead.headline,
  };

  const { data: inserted, error: insErr } = await db
    .from("accounts")
    .insert(account)
    .select("*")
    .single();

  if (insErr || !inserted) return { id: null, created: false };
  const acc = inserted as Account;

  // Seed the KB with what outreach already knows, so the first call prep isn't starting cold.
  const seeds: { category: string; content: string }[] = [];
  if (lead.warm_note) seeds.push({ category: "fact", content: `Value given (from outreach): ${lead.warm_note}` });
  const about = (lead.raw_profile as { about?: string } | null)?.about;
  if (about) seeds.push({ category: "fact", content: `LinkedIn about: ${String(about).slice(0, 1500)}` });
  if (seeds.length) {
    await db.from("kb_entries").insert(seeds.map((s) => ({ ...s, account_id: acc.id })));
  }

  // The vault folder exists from the first second — see lib/prospect-vault.ts on why it isn't lazy.
  try {
    const folder = ensureProspectFolders(acc);
    await db.from("accounts").update({ vault_folder: folder }).eq("id", acc.id);
    writeIndexNote({ ...acc, vault_folder: folder });
  } catch (e) {
    // A vault write failing must never lose the account — the CRM row is the important half.
    console.error(`[accounts] vault folder for ${name} failed:`, e);
  }

  return { id: acc.id, created: true };
}

/**
 * Every lead with a booked call must have a prospect account. Create the ones that don't.
 *
 * markCallBooked() does this at the moment of the click, so this only ever catches two cases: leads
 * booked BEFORE that existed (Elias, Carl, Erik/Clientco all sit in this state), and the rare click
 * where the account insert failed after the lead was already marked.
 *
 * Cheap and idempotent — two narrow selects and a diff, usually finding nothing. Run on every load
 * of the Prospects tab so "I clicked Booked, where are they?" can never happen: the tab heals itself
 * rather than needing someone to remember to hit an import button.
 */
export async function reconcileBookedProspects(): Promise<{ created: string[] }> {
  const { data: booked } = await db
    .from("leads")
    .select("id, full_name, headline, company, profile_url, status, is_warm, warm_note, loom_sent, language, raw_profile, search_profile")
    .eq("status", "call_booked");
  const leads = (booked ?? []) as OutreachLead[];
  if (!leads.length) return { created: [] };

  const { data: existingRows } = await db
    .from("accounts")
    .select("outreach_lead_id")
    .in("outreach_lead_id", leads.map((l) => l.id));
  const have = new Set(((existingRows ?? []) as { outreach_lead_id: string }[]).map((r) => r.outreach_lead_id));

  const missing = leads.filter((l) => !have.has(l.id));
  if (!missing.length) return { created: [] };

  const scoresById = new Map<string, OutreachScore>();
  const { data: scores } = await db
    .from("lead_scores")
    .select("lead_id, total, tier, breakdown")
    .in("lead_id", missing.map((l) => l.id));
  for (const s of (scores ?? []) as OutreachScore[]) scoresById.set(s.lead_id, s);

  const created: string[] = [];
  for (const lead of missing) {
    // Force the prospect status: they booked a call, whatever the lead flags say.
    const { id } = await upsertAccountFromLead({ ...lead, status: "call_booked" }, scoresById.get(lead.id), null);
    if (id) created.push(lead.full_name ?? id);
  }
  return { created };
}

export interface ImportResult {
  imported: number;
  updated: number;
  skipped: number;
  error?: string;
}

/**
 * Pull relationship-stage leads from the outreach dashboard into accounts.
 * Idempotent: upserts by outreach_lead_id. Never touches manually-edited fields
 * on existing rows except score/tier (which outreach owns for cold prospects).
 */
export async function importFromOutreach(): Promise<ImportResult> {
  if (!outreachConfigured()) {
    return { imported: 0, updated: 0, skipped: 0, error: "OUTREACH_SUPABASE_* env vars not set" };
  }

  // Paginated — this is a whole-table sweep, so a silent 1000-row cut would drop leads from the
  // import without a word (see fetchAllPages).
  let leads: OutreachLead[];
  try {
    leads = await fetchAllPages<OutreachLead>((from, to) => outreachDb
      .from("leads")
      .select("id, full_name, headline, company, profile_url, status, is_warm, warm_note, loom_sent, language, raw_profile, search_profile")
      // Booked calls only. `is_warm.eq.true` used to be OR'd in here — a thumbs-up on a DM is not a
      // relationship, and warm leads are already surfaced where they belong, on the Follow-ups board.
      .in("status", IMPORT_STATUSES)
      .range(from, to));
  } catch (e) {
    return { imported: 0, updated: 0, skipped: 0, error: e instanceof Error ? e.message : "lead fetch failed" };
  }

  const leadIds = (leads ?? []).map((l: OutreachLead) => l.id);
  const scoresById = new Map<string, OutreachScore>();
  if (leadIds.length) {
    const { data: scores } = await outreachDb
      .from("lead_scores")
      .select("lead_id, total, tier, breakdown")
      .in("lead_id", leadIds);
    for (const s of (scores ?? []) as OutreachScore[]) scoresById.set(s.lead_id, s);
  }

  const { data: existingRows } = await db
    .from("accounts")
    .select("id, outreach_lead_id, status, kind")
    .not("outreach_lead_id", "is", null);
  const existing = new Map(
    ((existingRows ?? []) as { id: string; outreach_lead_id: string; status: AccountStatus; kind: string }[])
      .map((r) => [r.outreach_lead_id, r])
  );

  let imported = 0;
  let updated = 0;
  let skipped = 0;

  // The mapping itself lives in upsertAccountFromLead — the "Booked call" button runs the exact
  // same code, so a lead that arrives here and a lead Adam converts by hand produce the same account.
  for (const lead of (leads ?? []) as OutreachLead[]) {
    const { id, created } = await upsertAccountFromLead(
      lead,
      scoresById.get(lead.id),
      existing.get(lead.id) ?? null
    );
    if (!id) skipped++;
    else if (created) imported++;
    else updated++;
  }

  return { imported, updated, skipped };
}
