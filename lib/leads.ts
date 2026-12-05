import { supabaseAdmin, fetchAllPages } from "./supabase";
import { LEAD_STATUSES } from "./supabase";
import type {
  Lead, LeadStatus, LeadScore, ScoreBreakdown, LeadTier,
  Asset, AssetType, OutreachEvent, OutreachEventType, OutreachSettings,
  Channel, SequenceStatus,
} from "./supabase";
import type { SourcedProfile } from "./linkedin";
import { usernameFromUrl } from "./linkedin";
import { computeFollowup, DEFAULT_GAPS } from "./followup";
import { computeLoomFollowup, LOOM_GAP_DAYS, LOOM_STEPS } from "./loom-followup";
import { upsertAccountFromLead } from "./import-outreach";

// ── leads ──────────────────────────────────────────────────────────────────

/**
 * Every lead column EXCEPT raw_profile, plus the two scalars anything list-shaped actually wants
 * out of it.
 *
 * raw_profile is the cached enrichment bundle — about, posts, company description, the lot. Measured
 * Aug 2026 it is 79% of a lead row (297 KB of 377 KB across 200 rows), and `select("*")` shipped it
 * to every caller: /api/leads alone moved ~5 MB per call and the score page re-called it every 12 s
 * while a run was live. That is what blew the Supabase free-tier egress cap.
 *
 * Nothing in a list needs the bundle. The UI needs the avatar and "was this lead ever enriched"
 * (`enriched_at` is set on every EnrichedLead, so it's the honest presence flag); the scorer and the
 * connect runner never read raw_profile at all. Only the kit generator does — it passes { full: true }.
 */
// Measured 12 Aug 2026 on the 418 board leads:
//   with search_profile     86 000 ms   3.4 MB
//   without                  ~8 000 ms   431 KB
// search_profile is the complete raw HarvestAPI payload cached at source time. It is ~7/8 of a lead
// row and NOTHING that lists leads renders it — but it was shipping on every board refresh, which is
// every button click on the Follow-ups tab. Same mistake raw_profile made before it, one column over.
const LEAD_LIST_COLUMNS_BASE = [
  "id", "full_name", "headline", "company", "profile_url", "linkedin_username", "degree", "source",
  "location", "country", "language", "banner_language", "status", "sector_group", "connect_sent_at",
  "accepted_at", "created_at", "updated_at", "channel", "contact_handle", "is_important", "is_warm",
  "warm_at", "warm_note", "loom_sent", "loom_sent_at", "last_messaged_at", "message_count",
  "next_followup_at", "sequence_status", "loom_step", "loom_next_at", "loom_status",
  "rp_photo_url:raw_profile->>photoUrl",
  "rp_enriched_at:raw_profile->>enriched_at",
];
const LEAD_LIST_COLUMNS = LEAD_LIST_COLUMNS_BASE.join(",");
// Opt-in. The scorer genuinely needs it: cachedProfile() reuses this payload instead of re-buying
// the $0.004 profile scrape, so a pipeline read that silently dropped it would cost real money on
// every lead. Only the pipeline asks for it.
const LEAD_LIST_COLUMNS_WITH_SEARCH = [...LEAD_LIST_COLUMNS_BASE, "search_profile"].join(",");

// search_profile is optional here because the default projection omits it (see above); only the
// pipeline's withSearchProfile read carries it.
type SlimLeadRow = Omit<Lead, "raw_profile" | "search_profile"> & {
  search_profile?: Record<string, unknown> | null;
  rp_photo_url: string | null;
  rp_enriched_at: string | null;
};

/** Rebuild the two-field raw_profile stub so slim rows stay shape-compatible with `Lead`. */
function fromSlimRow(row: SlimLeadRow): Lead {
  const { rp_photo_url, rp_enriched_at, ...lead } = row;
  return {
    ...lead,
    search_profile: lead.search_profile ?? null,
    raw_profile: rp_enriched_at ? { photoUrl: rp_photo_url, enriched_at: rp_enriched_at } : null,
  };
}

// Paginated: an explicit limit is honoured as-is, everything else is read in full. Without this the
// list silently stopped at PostgREST's 1000-row page — which reads exactly like "that's all of them".
//
// `full` returns real raw_profile bundles. Only pass it where the bundle is genuinely consumed —
// a slim stub reads as "already enriched" to code that only null-checks it, so the wrong caller
// would silently build a kit from two fields instead of the profile.
export async function listLeads(
  opts: { status?: LeadStatus[]; limit?: number; full?: boolean; withSearchProfile?: boolean } = {},
): Promise<Lead[]> {
  if (opts.full) {
    return fetchAllPages<Lead>((from, to) => {
      let q = supabaseAdmin.from("leads").select("*").order("created_at", { ascending: false }).range(from, to);
      if (opts.status?.length) q = q.in("status", opts.status);
      return q;
    }, { max: opts.limit });
  }
  const rows = await fetchAllPages<SlimLeadRow>((from, to) => {
    const cols = opts.withSearchProfile ? LEAD_LIST_COLUMNS_WITH_SEARCH : LEAD_LIST_COLUMNS;
    let q = supabaseAdmin.from("leads").select(cols).order("created_at", { ascending: false }).range(from, to);
    if (opts.status?.length) q = q.in("status", opts.status);
    // supabase-js can only infer row types from a literal select string; a built one degrades to
    // GenericStringError[]. SlimLeadRow is the contract — LEAD_LIST_COLUMNS must match it.
    return q as unknown as PromiseLike<{ data: SlimLeadRow[] | null; error: { message: string } | null }>;
  }, { max: opts.limit });
  return rows.map(fromSlimRow);
}

export interface ScreenshotImportMarker {
  full_name: string;
  company: string | null;
  profile_url: string | null;
  imported_at: string;
  newlyScoreable: number; // reconciled (connect_sent→accepted) + newly inserted this import
  total: number;          // people in the screenshot batch
}

/**
 * The "stop here next time" marker for Adam's screenshot-import workflow.
 *
 * Adam's LinkedIn Connections list is chronological, NEWEST at the top. He screenshots top→bottom and
 * sends the names; the importer reconciles matching pending leads → accepted (and inserts the truly
 * new ones), then records THIS marker = the TOP of the first screenshot (his newest connection).
 * Next time he screenshots from the new top and stops when he reaches that name.
 *
 * The marker is stored EXPLICITLY as an `outreach_events` row (event='screenshot_import', the marker
 * in `meta`) rather than inferred from lead rows — because the top person is usually already in the
 * system (sourced earlier), so there's no fresh lead row to read it from. Decoupling it from dedup is
 * what makes the boundary exact regardless of which people were new vs. reconciled.
 */
export async function getLastScreenshotImport(): Promise<ScreenshotImportMarker | null> {
  const { data, error } = await supabaseAdmin
    .from("outreach_events")
    .select("at, meta")
    .eq("event", "screenshot_import")
    .order("at", { ascending: false })
    .limit(1);
  if (error) throw new Error(error.message);
  const row = data?.[0] as { at: string; meta: Record<string, unknown> | null } | undefined;
  if (!row?.meta) return null;
  const m = row.meta;
  return {
    full_name: String(m.full_name ?? ""),
    company: (m.company as string) ?? null,
    profile_url: (m.profile_url as string) ?? null,
    imported_at: (m.imported_at as string) ?? row.at,
    newlyScoreable: Number(m.newlyScoreable ?? 0),
    total: Number(m.total ?? 0),
  };
}

/**
 * Find the lead that already owns a profile URL.
 *
 * Used by the paste-a-link flow to spot a duplicate BEFORE the unique index rejects it: the same
 * person can exist twice — once from the search actor (abbreviated name + URL) and once from a
 * Connections screenshot (full name, no URL) — and the collision is the only reliable signal that
 * the two rows are the same human. Selects * so the caller can carry the paid search_profile over.
 */
export async function findLeadByProfileUrl(profile_url: string): Promise<Lead | null> {
  const { data, error } = await supabaseAdmin
    .from("leads").select("*").eq("profile_url", profile_url).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as Lead) ?? null;
}

export async function getLead(id: string): Promise<Lead | null> {
  const { data, error } = await supabaseAdmin.from("leads").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as Lead) ?? null;
}

/** Insert sourced profiles, skipping any whose profile_url already exists. Returns inserted count. */
export async function insertSourced(profiles: SourcedProfile[], sector_group: string | null): Promise<number> {
  if (!profiles.length) return 0;
  const urls = profiles.map((p) => p.profile_url).filter(Boolean);
  // Chunked dedup — profile_url strings are longer than UUIDs, so use a smaller batch (see IN_CHUNK)
  // to keep the in.(...) URL under Cloudflare's limit as source runs grow.
  const seen = new Set<string>();
  for (const batch of chunk(urls, 100)) {
    const { data: existing } = await supabaseAdmin.from("leads").select("profile_url").in("profile_url", batch);
    for (const r of (existing ?? [])) seen.add((r as { profile_url: string }).profile_url);
  }

  const rows = profiles
    .filter((p) => p.profile_url && !seen.has(p.profile_url))
    .map((p) => ({
      full_name: p.full_name,
      headline: p.headline,
      company: p.company,
      profile_url: p.profile_url,
      linkedin_username: p.linkedin_username ?? usernameFromUrl(p.profile_url),
      degree: p.degree,
      source: "apify_search" as const,
      sector_group,
      status: "sourced" as LeadStatus,
      // Keep the Full-mode payload we already paid for (migration 0008). enrichLead reuses it
      // instead of re-buying the identical profile from the profile-scraper actor.
      search_profile: (p.raw ?? null) as unknown as Record<string, unknown> | null,
    }));

  if (!rows.length) return 0;
  // ignoreDuplicates guards the unique profile_url index against races.
  const insert = (r: typeof rows) => supabaseAdmin
    .from("leads")
    .upsert(r, { onConflict: "profile_url", ignoreDuplicates: true })
    .select("id");

  let { data, error } = await insert(rows);
  // Migration 0008 not applied yet: drop the new column and insert exactly as before, so sourcing
  // never breaks on a pending migration (Adam runs DDL by hand). The saving simply doesn't kick in.
  if (error && /search_profile/.test(error.message)) {
    console.warn("[leads] leads.search_profile missing — run migration 0008 to stop paying twice per profile");
    ({ data, error } = await insert(rows.map(({ search_profile: _drop, ...rest }) => rest) as typeof rows));
  }
  if (error) throw new Error(error.message);
  return data?.length ?? 0;
}

export async function updateLead(id: string, patch: Partial<Lead>): Promise<void> {
  const { error } = await supabaseAdmin.from("leads").update(patch).eq("id", id);
  if (!error) return;
  // Migration 0013 not applied yet (Adam runs DDL by hand): drop the column and write everything
  // else, exactly as the search_profile path does. Without this the SV/EN toggle on the Send card
  // would hard-fail on a pending migration — the manual flip just doesn't persist its lock yet.
  if (/language_locked/.test(error.message) && "language_locked" in patch) {
    console.warn("[leads] leads.language_locked missing — run migration 0013 so manual language flips survive re-enrichment");
    const { language_locked: _drop, ...rest } = patch;
    const retry = await supabaseAdmin.from("leads").update(rest).eq("id", id);
    if (retry.error) throw new Error(retry.error.message);
    return;
  }
  throw new Error(error.message);
}

export async function setStatus(id: string, status: LeadStatus, patch: Partial<Lead> = {}): Promise<void> {
  await updateLead(id, { status, ...patch });
}

// ── events (audit trail + throttle accounting) ───────────────────────────────
export async function logEvent(lead_id: string | null, event: OutreachEventType, meta?: Record<string, unknown>): Promise<void> {
  const { error } = await supabaseAdmin.from("outreach_events").insert({ lead_id, event, meta: meta ?? null });
  if (error) throw new Error(error.message);
}

export async function countEventsSince(event: OutreachEventType, sinceIso: string): Promise<number> {
  const { count, error } = await supabaseAdmin
    .from("outreach_events")
    .select("*", { count: "exact", head: true })
    .eq("event", event)
    .gte("at", sinceIso);
  if (error) throw new Error(error.message);
  return count ?? 0;
}

// How many connection requests have failed in a row at the most recent end of the
// timeline (a successful connect_sent resets the streak). Used as a circuit breaker in
// the connect route: a long run of failures almost always means LinkedIn's weekly invite
// limit was hit without surfacing the exact wording, so we stop instead of dumping every
// lead into manual fallback. Reading from the DB lets the streak span earlier batches in
// a "Send until limit" loop.
export async function recentConnectFailureStreak(): Promise<number> {
  // Only look at the last 20 minutes so the streak spans batches WITHIN an active
  // "Send until limit" loop, but stale failures from an earlier session don't pre-trip the
  // breaker (which previously made a fresh run stop instantly after old failures).
  const since = new Date(Date.now() - 20 * 60 * 1000).toISOString();
  const { data, error } = await supabaseAdmin
    .from("outreach_events")
    .select("event")
    .in("event", ["connect_sent", "connect_failed"])
    .gte("at", since)
    .order("at", { ascending: false })
    .limit(50);
  if (error) throw new Error(error.message);
  let streak = 0;
  for (const e of data ?? []) {
    if (e.event === "connect_sent") break; // a success breaks the run of failures
    streak++;
  }
  return streak;
}

export async function connectsToday(): Promise<number> {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  return countEventsSince("connect_sent", start.toISOString());
}

export async function connectsThisWeek(): Promise<number> {
  const start = new Date(); start.setDate(start.getDate() - 7);
  return countEventsSince("connect_sent", start.toISOString());
}

/** DMs + follow-ups sent today (for the daily message cap). */
export async function messagesToday(): Promise<number> {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const iso = start.toISOString();
  const [dms, follows] = await Promise.all([
    countEventsSince("dm_sent", iso),
    countEventsSince("follow_up_sent", iso),
  ]);
  return dms + follows;
}

/** Local YYYY-MM-DD (NOT toISOString — that's UTC and would roll the day over at 08:00 in Bali). */
function localDayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** First DMs only (no follow-ups) sent today — "new people I messaged today" on the Send tab. */
export async function dmsToday(): Promise<number> {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  return countEventsSince("dm_sent", start.toISOString());
}

/** dm_sent counts bucketed per LOCAL day, oldest first, including zero days. */
export async function dmsPerDay(days = 7): Promise<{ date: string; count: number }[]> {
  const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - (days - 1));
  const { data, error } = await supabaseAdmin
    .from("outreach_events")
    .select("at")
    .eq("event", "dm_sent")
    .gte("at", start.toISOString());
  if (error) throw new Error(error.message);
  const buckets = new Map<string, number>();
  for (let i = 0; i < days; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i);
    buckets.set(localDayKey(d), 0);
  }
  for (const row of (data ?? []) as { at: string }[]) {
    const k = localDayKey(new Date(row.at));
    if (buckets.has(k)) buckets.set(k, (buckets.get(k) ?? 0) + 1);
  }
  return [...buckets].map(([date, count]) => ({ date, count }));
}

/** Acceptance profile-polls done today (the only profile reads still hitting Adam's account). */
export async function profilePollsToday(): Promise<number> {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  return countEventsSince("profile_polled", start.toISOString());
}

export async function getLeadEventsFor(leadIds: string[]): Promise<Record<string, OutreachEvent[]>> {
  if (!leadIds.length) return {};
  const out: Record<string, OutreachEvent[]> = {};
  // Chunked (see IN_CHUNK): each lead sits in exactly one chunk, so per-lead event order is preserved.
  for (const ids of chunk(leadIds, IN_CHUNK)) {
    // Paginated too: a chunk of 200 leads carries far more than 200 events (every DM, follow-up and
    // status change), so the rows for one chunk routinely exceed a single PostgREST page.
    const data = await fetchAllPages<OutreachEvent>((from, to) => supabaseAdmin
      .from("outreach_events").select("*").in("lead_id", ids).order("at", { ascending: true }).range(from, to));
    for (const e of data) (out[e.lead_id] ??= []).push(e);
  }
  return out;
}

/** Total messages sent through the dashboard (initial + follow-ups). */
export async function countMessageEvents(): Promise<number> {
  const { count, error } = await supabaseAdmin
    .from("outreach_events").select("*", { count: "exact", head: true })
    .in("event", ["dm_sent", "follow_up_sent"]);
  if (error) throw new Error(error.message);
  return count ?? 0;
}

// ── funnel / metric counts (exact, via head-count — NOT bounded by the 1000-row fetch cap) ─────
// The Track board loads only the active-pipeline leads; these counts run over the WHOLE table so the
// funnel and status grid stay correct even after a big Connections.csv import pushes the lead count
// well past 1000 (which previously silently truncated every metric).
type CountQuery = PromiseLike<{ count: number | null }>;
const runCount = async (q: CountQuery): Promise<number> => (await q).count ?? 0;
const leadCount = () => supabaseAdmin.from("leads").select("*", { count: "exact", head: true });

/** Exact pipeline funnel counts over all leads. */
export async function funnelCounts(): Promise<{
  total: number; connected: number; accepted: number; acceptedFromInvites: number; messaged: number; replied: number;
}> {
  const [total, connected, accepted, acceptedFromInvites, messaged, replied] = await Promise.all([
    runCount(leadCount()),
    runCount(leadCount().not("connect_sent_at", "is", null)),
    runCount(leadCount().not("accepted_at", "is", null)),
    // Acceptance RATE only counts invites we actually sent that were then accepted (a CSV import marks
    // the whole network accepted with no connect_sent_at, which would push the rate over 100%).
    runCount(leadCount().not("connect_sent_at", "is", null).not("accepted_at", "is", null)),
    runCount(leadCount().in("status", ["message_sent", "replied", "call_booked", "closed"])),
    runCount(leadCount().in("status", ["replied", "call_booked", "closed"])),
  ]);
  return { total, connected, accepted, acceptedFromInvites, messaged, replied };
}

/** Exact per-status lead counts (for the funnel status grid). */
export async function leadStatusCounts(): Promise<Record<string, number>> {
  const entries = await Promise.all(
    LEAD_STATUSES.map(async (s) => [s, await runCount(leadCount().eq("status", s))] as const)
  );
  return Object.fromEntries(entries);
}

/** Exact score-tier counts over all scored leads. */
export async function tierCounts(): Promise<{ A: number; B: number; C: number }> {
  const tierCount = (t: string) =>
    runCount(supabaseAdmin.from("lead_scores").select("*", { count: "exact", head: true }).eq("tier", t));
  const [A, B, C] = await Promise.all([tierCount("A"), tierCount("B"), tierCount("C")]);
  return { A, B, C };
}

// ── follow-up agenda ─────────────────────────────────────────────────────────
/** Set the warm / important / loom flags. A loom always implies warm. */
export async function setFollowupFlags(
  id: string,
  patch: { is_important?: boolean; is_warm?: boolean; warm_note?: string | null; loom_sent?: boolean }
): Promise<void> {
  const now = new Date().toISOString();
  const upd: Partial<Lead> = {};
  if (typeof patch.is_important === "boolean") upd.is_important = patch.is_important;
  if (typeof patch.is_warm === "boolean") {
    upd.is_warm = patch.is_warm;
    if (patch.is_warm) upd.warm_at = now;
  }
  if (patch.warm_note !== undefined) upd.warm_note = patch.warm_note;
  if (typeof patch.loom_sent === "boolean") {
    upd.loom_sent = patch.loom_sent;
    if (patch.loom_sent) { upd.loom_sent_at = now; upd.is_warm = true; upd.warm_at = now; }
  }
  await updateLead(id, upd);
  if (patch.loom_sent) await logEvent(id, "loom_sent");
}

/** Record that a message/follow-up was sent now; advances the sequence + recomputes next due. */
export async function logMessageSent(id: string, atIso?: string): Promise<Lead> {
  const lead = await getLead(id);
  if (!lead) throw new Error("contact not found");
  const settings = await getSettings();
  const gaps = settings.followup_gaps?.length ? settings.followup_gaps : DEFAULT_GAPS;
  const at = atIso ? new Date(atIso).toISOString() : new Date().toISOString();
  const newCount = (lead.message_count ?? 0) + 1;
  const { next_followup_at, sequence_status } = computeFollowup(at, newCount, gaps);
  await updateLead(id, {
    last_messaged_at: at, message_count: newCount, next_followup_at, sequence_status,
    status: lead.status === "replied" ? "replied" : "message_sent",
  });
  await logEvent(id, newCount === 1 ? "dm_sent" : "follow_up_sent");
  return (await getLead(id))!;
}

export async function markContactReplied(id: string): Promise<void> {
  // Stops BOTH cadences — a reply ends whichever sequence the lead happened to be in.
  await updateLead(id, {
    sequence_status: "replied", next_followup_at: null, status: "replied",
    loom_status: "replied", loom_next_at: null,
  });
  await logEvent(id, "replied");
}

/** Give up — finished chasing with no reply. Lands in the Archive "No reply" bucket. */
export async function stopSequence(id: string): Promise<void> {
  await updateLead(id, { sequence_status: "complete", next_followup_at: null });
}

/**
 * A call is booked — the goal outcome of the whole funnel.
 *
 * This is the seam between outreach and the CRM. Before it existed, booking a call only flipped a
 * status on a lead row: nothing in the tracking half of the schema knew the prospect existed, so
 * their Fathom meeting had nothing to attach to and every piece of call prep started from a blank
 * page. That's exactly what happened with Clientco.
 *
 * So: stop both cadences, and create (or forward) the prospect account carrying the full scrape —
 * the same code path the hourly import uses. Returns the account id so the UI can link straight to
 * the prospect.
 */
export async function markCallBooked(id: string): Promise<{ accountId: string | null }> {
  await updateLead(id, {
    status: "call_booked", sequence_status: "complete", next_followup_at: null,
    loom_status: "replied", loom_next_at: null,
  });
  await logEvent(id, "call_booked");

  // The account is the point of the click, but a failure here must not lose the booking — the lead
  // is already marked, and the hourly import will pick the account up on the next pass.
  try {
    const lead = await getLead(id); // selects *, so raw_profile/search_profile come along
    if (!lead) return { accountId: null };
    const scores = await getScores([id]);
    const s = scores[id];
    const { id: accountId } = await upsertAccountFromLead(
      {
        id: lead.id,
        full_name: lead.full_name,
        headline: lead.headline,
        company: lead.company,
        profile_url: lead.profile_url,
        status: "call_booked",
        is_warm: lead.is_warm,
        warm_note: lead.warm_note,
        loom_sent: lead.loom_sent,
        language: lead.language,
        raw_profile: lead.raw_profile,
        search_profile: lead.search_profile,
      },
      s ? { lead_id: id, total: s.total, tier: s.tier, breakdown: s.breakdown } : null
    );
    return { accountId };
  } catch (e) {
    console.error(`[leads] call booked for ${id} but the prospect account failed:`, e);
    return { accountId: null };
  }
}

/** They said no — archived as declined. Ends both cadences. */
export async function markDeclined(id: string): Promise<void> {
  await updateLead(id, {
    status: "declined", sequence_status: "complete", next_followup_at: null,
    loom_status: "stopped", loom_next_at: null,
  });
}

/** Park for later — moves to the Snoozed tab; next_followup_at holds the resurface date. */
export async function snoozeContact(id: string, days = 14): Promise<void> {
  const until = new Date(Date.now() + days * 86400000).toISOString();
  await updateLead(id, { sequence_status: "snoozed", next_followup_at: until });
}

/** Bookmark to the Saved tab — no timer, just a manual list to revisit whenever. */
export async function saveForLater(id: string): Promise<void> {
  await updateLead(id, { sequence_status: "saved", next_followup_at: null });
}

// ── post-Loom sequence ───────────────────────────────────────────────────────
// The Loom is the biggest give in the funnel and used to be where the funnel stopped. These three
// functions are the whole loop: the Loom goes out, eight follow-ups go out two days apart, and it
// ends in a booked call or an explicit no. See lib/loom-followup.ts for the messages.

async function loomCadence(): Promise<{ gapDays: number; steps: number }> {
  const s = await getSettings();
  return {
    gapDays: s.loom_followup_gap_days || LOOM_GAP_DAYS,
    steps: s.loom_followup_steps || LOOM_STEPS,
  };
}

/** The Loom went out — start the sequence. */
export async function markLoomSent(id: string, atIso?: string): Promise<void> {
  const at = atIso ? new Date(atIso).toISOString() : new Date().toISOString();
  const { gapDays, steps } = await loomCadence();
  const { loom_next_at, loom_status } = computeLoomFollowup(at, 0, gapDays, steps);
  await updateLead(id, {
    loom_sent: true, loom_sent_at: at, loom_step: 0, loom_next_at, loom_status,
    // Warm by definition: they thumbs-upped and got a personal video. This is what puts them at the
    // top of the Follow-ups board.
    is_warm: true,
    // The pre-Loom DM cadence is over — leaving it running would queue a second, unrelated sequence
    // against the same person.
    sequence_status: "complete", next_followup_at: null,
  });
  await logEvent(id, "loom_sent");
}

/** One post-Loom follow-up went out — advance and reschedule. */
export async function logLoomFollowup(id: string, atIso?: string): Promise<void> {
  const lead = await getLead(id);
  if (!lead) throw new Error("contact not found");
  const at = atIso ? new Date(atIso).toISOString() : new Date().toISOString();
  const { gapDays, steps } = await loomCadence();
  const step = Math.min((lead.loom_step ?? 0) + 1, steps);
  const { loom_next_at, loom_status } = computeLoomFollowup(at, step, gapDays, steps);
  await updateLead(id, { loom_step: step, loom_next_at, loom_status, last_messaged_at: at });
  await logEvent(id, "loom_followup_sent");
}

/**
 * Take a lead out of the Loom sequence without an outcome (they replied, or Adam is done chasing).
 * `replied` is the good stop; `stopped` is the manual one.
 */
export async function stopLoomSequence(id: string, status: "replied" | "stopped" | "complete" = "stopped"): Promise<void> {
  await updateLead(id, { loom_status: status, loom_next_at: null });
}

/** Put a contact back into the active follow-up rotation. */
export async function resumeContact(id: string): Promise<void> {
  const lead = await getLead(id);
  if (!lead) throw new Error("contact not found");
  const settings = await getSettings();
  const gaps = settings.followup_gaps?.length ? settings.followup_gaps : DEFAULT_GAPS;
  const c = lead.last_messaged_at
    ? computeFollowup(lead.last_messaged_at, Math.max(1, lead.message_count), gaps)
    : { next_followup_at: null, sequence_status: "active" as const };
  // If the sequence was already exhausted, schedule one more touch now so it surfaces.
  const next = c.next_followup_at ?? new Date().toISOString();
  await updateLead(id, {
    sequence_status: "active",
    next_followup_at: next,
    status: lead.status === "call_booked" || lead.status === "declined" ? "message_sent" : lead.status,
  });
}

/**
 * Add a manual contact (any platform). Three entry points:
 *   - default            → not reached out yet → status "to_contact" (Track "To reach out" column)
 *   - first_message_at    → you already messaged them → status "message_sent" (enters follow-up flow)
 *   - inbound             → THEY messaged you first → status "replied" (Track "Responded" for triage)
 */
export async function addManualContact(input: {
  full_name: string; channel: Channel; contact_handle?: string | null;
  profile_url?: string | null; company?: string | null; warm_note?: string | null;
  is_important?: boolean; is_warm?: boolean; loom_sent?: boolean;
  first_message_at?: string | null; inbound?: boolean;
}): Promise<Lead> {
  const now = new Date().toISOString();
  const settings = await getSettings();
  const gaps = settings.followup_gaps?.length ? settings.followup_gaps : DEFAULT_GAPS;

  let message_count = 0;
  let last_messaged_at: string | null = null;
  let next_followup_at: string | null = null;
  let sequence_status: SequenceStatus = "active";
  let status: LeadStatus = "to_contact"; // not reached out yet — surfaces in the "To reach out" column

  if (input.inbound) {
    // They reached out first → land in Responded for triage (yes/no/later). You haven't messaged them,
    // so message_count stays 0 and there's no follow-up timer.
    status = "replied";
    sequence_status = "replied";
  } else if (input.first_message_at) {
    last_messaged_at = new Date(input.first_message_at).toISOString();
    message_count = 1;
    status = "message_sent";
    const c = computeFollowup(last_messaged_at, 1, gaps);
    next_followup_at = c.next_followup_at;
    sequence_status = c.sequence_status;
  }

  const warm = input.is_warm || input.loom_sent || input.inbound || false;
  const row = {
    full_name: input.full_name,
    company: input.company ?? null,
    profile_url: input.profile_url?.trim() || `manual:${input.channel}:${crypto.randomUUID()}`,
    channel: input.channel,
    contact_handle: input.contact_handle ?? null,
    source: "manual" as const,
    status,
    is_important: input.is_important ?? false,
    is_warm: warm,
    warm_at: warm ? now : null,
    warm_note: input.warm_note ?? null,
    loom_sent: input.loom_sent ?? false,
    loom_sent_at: input.loom_sent ? now : null,
    last_messaged_at, message_count, next_followup_at, sequence_status,
  };
  const { data, error } = await supabaseAdmin.from("leads").insert(row).select("*").single();
  if (error) throw new Error(error.message);
  const lead = data as Lead;
  if (message_count > 0) await logEvent(lead.id, "dm_sent");
  if (input.inbound) await logEvent(lead.id, "replied", input.warm_note ? { text: input.warm_note } : undefined);
  if (input.loom_sent) await logEvent(lead.id, "loom_sent");
  return lead;
}

// ── scores ───────────────────────────────────────────────────────────────────
export function tierFor(total: number): LeadTier {
  if (total >= 70) return "A";
  if (total >= 40) return "B";
  return "C";
}

export async function upsertScore(args: {
  lead_id: string; total: number; breakdown: ScoreBreakdown; disqualified: boolean; reason: string | null;
}): Promise<void> {
  const row = {
    lead_id: args.lead_id,
    total: args.total,
    tier: tierFor(args.total),
    breakdown: args.breakdown,
    disqualified: args.disqualified,
    reason: args.reason,
    scored_at: new Date().toISOString(),
  };
  const { error } = await supabaseAdmin.from("lead_scores").upsert(row, { onConflict: "lead_id" });
  if (error) throw new Error(error.message);
}

// Supabase filters go in the URL, and a big `in.(<uuid,…>)` list overflows Cloudflare's ~8KB URL
// limit → the request just "fetch failed"s once the lead table grows (hit at ~413 leads). Split ID
// lists into chunks so each query's URL stays small. 150 UUIDs ≈ 5.5KB, comfortably under the cap.
const IN_CHUNK = 150;
function chunk<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

/** Clear a lead's disqualified flag — used when Adam generates for a DQ'd lead (decides to pursue). */
export async function clearDisqualified(leadId: string): Promise<void> {
  const { error } = await supabaseAdmin.from("lead_scores").update({ disqualified: false }).eq("lead_id", leadId);
  if (error) throw new Error(error.message);
}

export async function getScores(leadIds: string[]): Promise<Record<string, LeadScore>> {
  if (!leadIds.length) return {};
  const out: Record<string, LeadScore> = {};
  for (const ids of chunk(leadIds, IN_CHUNK)) {
    const { data, error } = await supabaseAdmin.from("lead_scores").select("*").in("lead_id", ids);
    if (error) throw new Error(error.message);
    for (const s of (data ?? []) as LeadScore[]) out[s.lead_id] = s;
  }
  return out;
}

// ── assets ─────────────────────────────────────────────────────────────────
export async function saveAsset(lead_id: string, type: AssetType, content: string, variant = 1): Promise<void> {
  const { error } = await supabaseAdmin.from("assets").insert({ lead_id, type, content, variant });
  if (error) throw new Error(error.message);
}

/** Replace the most recent asset of a type for a lead (used to edit the DM); inserts if none exists. */
export async function updateAssetContent(lead_id: string, type: AssetType, content: string): Promise<void> {
  const { data, error } = await supabaseAdmin
    .from("assets").select("id").eq("lead_id", lead_id).eq("type", type)
    .order("created_at", { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  if (data?.length) {
    const { error: upErr } = await supabaseAdmin.from("assets").update({ content }).eq("id", data[0].id);
    if (upErr) throw new Error(upErr.message);
  } else {
    await saveAsset(lead_id, type, content);
  }
}

export async function getAssets(lead_id: string): Promise<Asset[]> {
  const { data, error } = await supabaseAdmin
    .from("assets").select("*").eq("lead_id", lead_id).order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as Asset[];
}

// ── settings (single row id=1) ───────────────────────────────────────────────
export async function getSettings(): Promise<OutreachSettings> {
  const { data, error } = await supabaseAdmin.from("settings").select("*").eq("id", 1).maybeSingle();
  if (error) throw new Error(error.message);
  return data as OutreachSettings;
}

export async function updateSettings(patch: Partial<OutreachSettings>): Promise<OutreachSettings> {
  const { data, error } = await supabaseAdmin
    .from("settings").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", 1).select("*").single();
  if (error) throw new Error(error.message);
  return data as OutreachSettings;
}
