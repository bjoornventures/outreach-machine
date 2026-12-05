// Shared batch logic for the Score → Generate → Send pipeline.
// Used by the per-batch routes AND the durable bulk runner (/api/score/run).

import {
  listLeads, getLead, getScores, updateLead, upsertScore, setStatus,
  logEvent, updateAssetContent, clearDisqualified,
} from "./leads";
import { enrichLead, canReuseSearchProfile, attachPosts, refreshCompany } from "./enrich";
import type { ApifyProfile } from "./apify";
import { scoreLead, prescoreLead } from "./scoring";
import { generateAssets, dmLanguageFor } from "./copy";
import { buildMessage } from "./message-template";
import { renderBannerFromHtml } from "./banner";
import { deriveBrandPalette } from "./brand";
import { designBannerHtml } from "./banner_design";
import { hasUsableProfileUrl, type Lead } from "./types";
import type { EnrichedLead } from "./enrich";

export const SCORE_BATCH = 5;
export const GENERATE_BATCH = 3;

// MANUAL PIVOT (2026-07-15): the account is never automated. The pipeline only does OFF-account
// prep — qualify (enrich+score) BEFORE Adam connects by hand, and generate the banner+DM kit AFTER
// he marks someone accepted. Sending is manual (paste-image kit on the Send tab). The old "send"
// mode + sendBatch (headless DM automation) are removed from the pipeline. See the design spec.
export type PipelineMode = "score" | "generate";
export const PENDING_STATUS: Record<PipelineMode, Lead["status"]> = {
  score: "sourced",     // qualify freshly-sourced leads BEFORE connecting
  generate: "accepted", // build the banner+DM kit once they accept
};

export interface BatchResult { processed: number; remaining: number; detail: Record<string, number> }

async function poolFor(status: Lead["status"], leadIds?: string[]): Promise<Lead[]> {
  if (leadIds?.length) {
    // Re-fetch by id AND re-check the stage. Without this, a per-lead "Send DM" and a bulk "Send all"
    // (or a second tab) each snapshot the same lead while it's still message_queued and both dispatch
    // → the prospect gets the DM twice. Requiring the lead to still be in the expected stage means the
    // first send flips it to message_sent and the second finds nothing to do.
    const leads = (await Promise.all(leadIds.map((id) => getLead(id)))).filter(Boolean) as Lead[];
    return leads.filter((l) => l.status === status);
  }
  // withSearchProfile: the scorer's cachedProfile() reuses this payload instead of re-buying the
  // $0.004 profile scrape. It is NOT in the default list projection any more (it was 7/8 of every
  // board refresh), so this read has to ask for it explicitly or every lead gets paid for twice.
  return listLeads({ status: [status], withSearchProfile: true });
}

/**
 * An OUTAGE, not a verdict on the lead.
 *
 * July 2026 post-mortem: 421 of the month's 653 disqualifications weren't fit judgments at all —
 * 246 were Apify "Monthly usage hard limit exceeded" 403s and 166 were `claude -p` session limits.
 * The batch loop caught them like any other error and stamped each lead `disqualified`, so a billing
 * wall Adam hit mid-run quietly destroyed ~412 leads he'd already PAID the search actor to source,
 * and the run ground on burning the rest of the queue the same way. Infrastructure state must never
 * be written into a lead's record: these leads stay `sourced` and the run stops.
 */
function isInfraOutage(e: unknown): boolean {
  const m = (e instanceof Error ? e.message : String(e)).toLowerCase();
  return (
    m.includes("usage hard limit") ||
    m.includes("platform-feature-disabled") ||
    m.includes("monthly usage") ||
    m.includes("session limit") ||
    m.includes("rate limit") ||
    m.includes("429") ||
    /http 5\d\d/.test(m) ||
    m.includes("timed out") ||
    m.includes("etimedout") ||
    m.includes("econnreset") ||
    m.includes("fetch failed")
  );
}

class InfraOutage extends Error {}

// Posts are the priciest actor (~$0.010/lead vs $0.004 for the company). We now defer them for
// EVERYONE on the first pass, not just solo companies: the rubric gets profile + company, and only
// leads it doesn't disqualify are worth buying a posting history for. 41% of enriched leads were
// disqualified anyway, and no dominant reason (sector, role, agency, solo) reads the posting data.
const SKIP_POSTS_FIRST_PASS = { skipPosts: () => true };

// One retry for the whole enrichment, since Apify actors occasionally return a transient 5xx/timeout.
// A hard usage-limit 403 is NOT transient — retrying it just doubles the failed calls and the wall
// clock, so it's rethrown immediately as an outage for the caller to abort the run on.
/**
 * The profile half of enrichment is already paid for. The search actor runs in Full mode and returns
 * the complete profile, which we now cache to leads.search_profile at source time (migration 0008);
 * re-buying it from the profile-scraper actor was a straight duplicate charge on every lead. Leads
 * sourced before 0008 (search_profile null) or sourced long ago fall back to the live scrape.
 */
function cachedProfile(lead: Lead): ApifyProfile | null {
  return canReuseSearchProfile(lead.search_profile, lead.created_at)
    ? (lead.search_profile as unknown as ApifyProfile)
    : null;
}

async function enrichWithRetry(lead: Lead): Promise<EnrichedLead> {
  const opts = { ...SKIP_POSTS_FIRST_PASS, profile: cachedProfile(lead) };
  try {
    return await enrichLead(lead.profile_url, lead.company, opts);
  } catch (e) {
    if (isInfraOutage(e)) throw new InfraOutage(e instanceof Error ? e.message : String(e));
    await new Promise((r) => setTimeout(r, 1500));
    try {
      return await enrichLead(lead.profile_url, lead.company, opts);
    } catch (e2) {
      if (isInfraOutage(e2)) throw new InfraOutage(e2 instanceof Error ? e2.message : String(e2));
      throw e2;
    }
  }
}

// QUALIFY (pre-connect): score freshly-sourced leads so Adam only spends manual connects on A/B fits.
// Two-stage to keep it cheap: a FREE heuristic pre-filter drops obvious no-fits, and only the
// survivors get paid Apify enrichment + the full rubric. Every lead is individually guarded — a
// single failure (a flaky Apify call, a deleted profile) drops THAT lead and the run keeps going;
// it must never throw and kill the whole run (a lone company-actor 502 once lost ~39 leads).
export async function scoreBatch(leadIds?: string[]): Promise<BatchResult> {
  const pool = await poolFor("sourced", leadIds);
  const batch = pool.slice(0, SCORE_BATCH);
  let scored = 0, disqualified = 0, errored = 0, stalled = 0, postsSaved = 0;
  for (const lead of batch) {
    // Stage 1 — free regex pre-filter. Drop clear no-fits WITHOUT paying to enrich them.
    const pre = prescoreLead(lead);
    if (pre.drop) {
      await upsertScore({ lead_id: lead.id, total: 0, breakdown: {}, disqualified: true, reason: pre.reason });
      await setStatus(lead.id, "disqualified");
      await logEvent(lead.id, "scored", { total: 0, disqualified: true, prefilter: true });
      disqualified++;
      continue;
    }
    try {
      // Stage 2a — profile (already paid for at source) + company ($0.004), then the full rubric.
      // No posting history yet.
      let enriched = await enrichWithRetry(lead);
      let score = await scoreLead(lead, enriched);
      // Stage 2b — only a lead the rubric did NOT disqualify is worth the posts call ($0.010). The
      // second pass re-scores with the posting data so social_presence (the heaviest weight) is
      // judged on real numbers; the FIRST pass decides nothing except "not obviously dead".
      //
      // MEASURED (n=30 previously-qualified leads, replayed): pass 1 without posts disqualified 10%
      // of them. The CONTROL — the same leads re-scored with their full posting data — disqualified
      // 13%. So the flips are the rubric's own non-determinism on borderline SECTOR calls, not a
      // consequence of withholding posts; deferring adds no measurable risk over the status quo.
      // (That ~13% rubric variance is a separate, pre-existing issue worth addressing on its own.)
      if (!score.disqualified) {
        enriched = await attachPosts(enriched, lead.profile_url);
        score = await scoreLead(lead, enriched);
      } else {
        postsSaved++;
      }
      await updateLead(lead.id, { raw_profile: enriched as unknown as Record<string, unknown> });
      await upsertScore({
        lead_id: lead.id, total: score.total, breakdown: score.breakdown,
        disqualified: score.disqualified, reason: score.reason,
      });
      await setStatus(lead.id, score.disqualified ? "disqualified" : "scored", {
        // Recomputed from the profile we just enriched — same rule the kit uses (dmLanguageFor).
        // Never `?? "en"`: that default is what put 22 Swedes on an English DM. Adam's manual flip
        // (language_locked) wins over the recompute.
        ...(lead.language_locked ? {} : { language: dmLanguageFor(enriched) }),
      });
      await logEvent(lead.id, "scored", { total: score.total, disqualified: score.disqualified });
      if (score.disqualified) disqualified++; else scored++;
    } catch (e) {
      // Apify credit wall / Claude session limit / upstream 5xx: nothing is wrong with this lead and
      // nothing is wrong with the next 200 either. Leave it `sourced` (it re-queues itself) and stop
      // the run — grinding on would just mark the whole queue dead for a reason that expires.
      if (e instanceof InfraOutage) {
        stalled = pool.length - scored - disqualified - errored;
        console.error(`[scoreBatch] halting run — infrastructure limit hit: ${e.message.slice(0, 160)}`);
        return {
          processed: batch.length, remaining: pool.length - batch.length,
          detail: { scored, disqualified, errored, stalled, postsSaved, outage: 1 },
        };
      }
      // Hard failure even after a retry (profile actor down, deleted profile, LLM error). Drop this
      // ONE lead so the run progresses and terminates cleanly — never stall or crash on it. Distinct
      // reason so it's clearly a data error, not a real disqualification (Adam can re-source it).
      const msg = e instanceof Error ? e.message : String(e);
      console.error(`[scoreBatch] ${lead.full_name} (${lead.id}) enrich/score failed: ${msg}`);
      await upsertScore({ lead_id: lead.id, total: 0, breakdown: {}, disqualified: true,
        reason: "Enrichment failed (data/network error) — safe to re-source & retry" });
      await setStatus(lead.id, "disqualified");
      await logEvent(lead.id, "scored", { total: 0, disqualified: true, enrichError: msg.slice(0, 200) });
      errored++;
    }
  }
  // postsSaved = leads disqualified before their posting history was ever purchased (~$0.010 each).
  return { processed: batch.length, remaining: pool.length - batch.length, detail: { scored, disqualified, errored, postsSaved } };
}

// GENERATE (post-accept): build the banner + DM kit once Adam marks someone accepted, reusing the
// enrichment captured during qualify. Self-sufficient — if a lead was accepted without ever being
// qualified (e.g. a connection Adam made outside the shortlist), it enriches on the fly.
/**
 * True when any LinkedIn image URL on this bundle has passed its signed expiry.
 *
 * `media.licdn.com` links look like `...?e=1788393600&v=beta&t=<sig>`, where `e` is a unix
 * timestamp. After it, the CDN returns 403 with a 22-byte text body — so a download does not fail
 * loudly, it just yields nothing, and everything downstream quietly proceeds without the asset.
 */
function hasExpiredMedia(e: EnrichedLead): boolean {
  const now = Math.floor(Date.now() / 1000);
  return [e.coverUrl, e.photoUrl, e.companyLogoUrl].some((u) => {
    if (!u || !/media\.licdn\.com/.test(u)) return false;
    const exp = Number(/[?&]e=(\d+)/.exec(u)?.[1]);
    return Number.isFinite(exp) && exp <= now;
  });
}

export async function generateBatch(leadIds?: string[]): Promise<BatchResult> {
  // Explicit per-lead Regenerate (leadIds given) rebuilds the kit regardless of the lead's current
  // send-stage status — that's exactly when Adam wants a fresh banner (a queued/sent lead). Filtering
  // to only `accepted` made Regenerate a silent no-op. The BULK path (no leadIds) still only
  // auto-generates freshly accepted leads.
  const explicit = !!leadIds?.length;
  const rawPool = explicit
    ? (((await Promise.all(leadIds.map((id) => getLead(id)))).filter(Boolean) as Lead[])
        .filter((l) => ["accepted", "message_queued", "message_sent"].includes(l.status)))
    // full: the ONLY list read that consumes raw_profile — the loop below builds the kit from the
    // cached bundle and re-enriches when it's missing. A slim stub would read as "already enriched"
    // and the banner would be designed from two fields.
    : await listLeads({ status: ["accepted"], full: true });
  // A lead with no readable profile URL is NOT buildable: enrichment has nothing to fetch, so the
  // company gets guessed from the name and the banner lands in the wrong brand's colours. Skipping
  // them here means "Prepare kits" works on the leads that ARE ready instead of being blocked by the
  // ones that aren't — and no Apify credit is spent discovering a URL doesn't exist. Adam pastes the
  // URL on the card and they become buildable on the next run.
  const pool = rawPool.filter(hasUsableProfileUrl);
  const skippedNoLink = rawPool.length - pool.length;
  if (skippedNoLink) {
    console.warn(`[generate] skipping ${skippedNoLink} lead(s) with no profile URL — paste their LinkedIn URL to build a kit`);
  }
  const batch = pool.slice(0, GENERATE_BATCH);
  const scores = await getScores(batch.map((l) => l.id));
  let generated = 0;
  for (const lead of batch) {
    let enriched = lead.raw_profile as unknown as EnrichedLead | null;
    if (!enriched) {
      enriched = await enrichLead(lead.profile_url, lead.company, { profile: cachedProfile(lead) });
      await updateLead(lead.id, { raw_profile: enriched as unknown as Record<string, unknown> });
    } else if (explicit || enriched.companyResolvedBy !== "url") {
      // Re-resolve the employer by its exact LinkedIn URL (one ~$0.004 call, no profile scrape) so
      // the banner is painted from the right brand.
      //
      // Two triggers. An explicit Regenerate is Adam saying "this kit came out wrong", and the most
      // common way it comes out wrong is the palette. The second is the important one: any cached
      // bundle NOT stamped `companyResolvedBy: "url"` had its employer picked by a directory name
      // search, whose first hit is a guess — that is how Impulso (Stockholm) got a Brazilian ad
      // agency's website and Transparent got a US salary-database's, and the banner is painted from
      // exactly those. Bulk runs used to skip this, so the wrong colors survived every retry and
      // Adam only ever saw them after the banner was rendered. Bundles predating the stamp have no
      // field at all → they self-heal on their next build, once each.
      const refreshed = await refreshCompany(enriched, cachedProfile(lead), lead.profile_url ?? undefined);
      // No exact company URL exists for this person (no current job on the profile), so the name
      // search is the best we will ever do. Stamp it "name" anyway — otherwise the unstamped bundle
      // re-triggers this branch on every single build and buys a fresh profile scrape each time.
      enriched = refreshed !== enriched ? refreshed : { ...enriched, companyResolvedBy: enriched.companyResolvedBy ?? "name" };
      await updateLead(lead.id, { raw_profile: enriched as unknown as Record<string, unknown> });
    }
    // ⚠ EVERY IMAGE WE HOLD EXPIRES. media.licdn.com URLs are signed and carry their deadline in the
    // `e=` parameter; past it they return 403. Blake Shaw was enriched on 17 Aug, so by the time
    // his banner was built his cover, photo and company logo were all dead — and the brand study,
    // unable to see the dark warm banner he actually has, read his brand off a bone-coloured website
    // and produced a light banner. Adam's "why did you change all the colors" was that, exactly.
    //
    // So: if the imagery has expired, buy a fresh profile before painting anything. This is the one
    // input where a stale cache silently produces a WRONG result rather than an incomplete one.
    if (hasExpiredMedia(enriched)) {
      console.log(`[generate] ${lead.full_name}: cached LinkedIn imagery has expired — re-enriching for a fresh cover/logo.`);
      try {
        const fresh = await enrichLead(lead.profile_url, lead.company, { profile: cachedProfile(lead) });
        enriched = { ...fresh, companyResolvedBy: fresh.companyResolvedBy ?? enriched.companyResolvedBy };
        await updateLead(lead.id, { raw_profile: enriched as unknown as Record<string, unknown> });
      } catch (err) {
        console.error(`[generate] ${lead.full_name}: re-enrich failed (${err instanceof Error ? err.message : err}) — designing from what we have.`);
      }
    }
    const reason = scores[lead.id]?.reason ?? "";
    const a = await generateAssets(lead, enriched, reason);
    // Lock their true brand palette first (faithful light/dark), then let the AI design a bespoke,
    // varied layout within it. NO house-template fallback: the old generic centered-statement +
    // corner-squares banner was modelled on Adam's OWN LinkedIn banner, so prospects got a clone of
    // his brand — worse than none. If the bespoke design fails, leave the banner empty (Adam hits
    // Regenerate); we DON'T touch the asset on failure, so an existing banner from a prior run is
    // preserved rather than blanked.
    const palette = await deriveBrandPalette(enriched);
    // The banner is written in the language they PUBLISH in (a.banner_language) — it lives on their
    // profile in front of their own audience. The DM below uses a.language (their location).
    const designed = await designBannerHtml(lead, enriched, reason, a.banner_language, palette);
    if (designed) {
      await updateAssetContent(lead.id, "banner", await renderBannerFromHtml(lead.id, designed));
    } else {
      console.error(`[generate] no bespoke banner for ${lead.full_name} — left empty (no template fallback); Regenerate to retry.`);
    }
    await updateAssetContent(
      lead.id,
      "profile_copy",
      // banner_language rides along so the Send card can show which language the banner + profile
      // rewrite came out in without re-running detection in the browser.
      JSON.stringify({ headline: a.profile_headline, about: a.profile_about, banner_language: a.banner_language })
    );
    // The DM is in a.language — their LOCATION, not their posting language. A Swede who posts in
    // English gets an English banner and a Swedish DM; that split is deliberate.
    await updateAssetContent(lead.id, "message", buildMessage(lead.full_name, a.language));
    // Fresh accepted lead → advance to message_queued. A Regenerate on an already queued/sent lead
    // keeps its status (don't knock a sent lead back into the queue) and just refreshes the language.
    if (lead.status === "accepted") await setStatus(lead.id, "message_queued", { language: a.language });
    else await updateLead(lead.id, { language: a.language });
    // Generating for a DQ'd lead = Adam chose to pursue it → clear the DQ flag so it sits cleanly
    // with the other Send-DM leads (no lingering DQ badge, out of the disqualified filter/count).
    if (scores[lead.id]?.disqualified) await clearDisqualified(lead.id);
    generated++;
  }
  return { processed: batch.length, remaining: pool.length - batch.length, detail: { generated, skippedNoLink } };
}

// NOTE: the old automated sendBatch (headless DM + banner attach via lib/linkedin) was REMOVED in
// the manual pivot — sending is now done by hand via the Send tab's paste-image kit. Do not
// reintroduce any code path that drives the LinkedIn account.

export const BATCH_FN: Record<PipelineMode, (ids?: string[]) => Promise<BatchResult>> = {
  score: scoreBatch, generate: generateBatch,
};

export async function pendingCount(mode: PipelineMode): Promise<number> {
  const leads = await listLeads({ status: [PENDING_STATUS[mode]] });
  // Generate skips link-less leads, so the run's progress total must skip them too — otherwise a
  // "Preparing kits… 19/41" bar never reaches its target and the run looks stuck at the end.
  return mode === "generate" ? leads.filter(hasUsableProfileUrl).length : leads.length;
}
