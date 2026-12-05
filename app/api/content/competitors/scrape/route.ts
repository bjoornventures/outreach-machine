import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import { fetchInstagramReels, fetchInstagramStats, fetchTikTokStats, shortcodeFromUrl, type PostStat } from "@/lib/content/research";
import { getScrapeState, upsertScrapeState } from "@/lib/content/scrape-state";
import { durableSSE } from "@/lib/content/jobs/durable-sse";
import { loadClientBrief } from "@/lib/content/client-context";
import { transcribeFull, transcribeHook, firstSentence, analyzeVideo } from "@/lib/content/research-analysis";
import { generateConcepts } from "@/lib/content/concepts";
import { outlierScoreOf } from "@/lib/content/outlier";
import { spawn } from "child_process";
import { HOME } from "@/lib/runtime";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

const CLAUDE = `${HOME}/.local/bin/claude`;
// Auto-analyze the N best-ranked reels across ALL competitors (ranked by outlier
// score = views ÷ followers). Everything else is analyzed on demand when Adam
// opens it in the research tab. Bounds the scrape's transcription budget.
const AUTO_ANALYZE_TOP_N = 8;
// Reels pulled per account on the FIRST scan (or a manual deep re-scan). Refreshes
// after that are incremental (onlyPostsNewerThan), so this depth is only paid once.
const COMP_SCAN_DEPTH = 100;
interface Competitor { id: string; platform: string; handle: string; label: string | null; }

interface FitInput { url: string; handle: string; text: string; }

/**
 * Scores how well each scraped reel's concept/angle fits the client's brand (0-100),
 * so Adam can find the on-brand videos worth recreating across the whole scraped pool —
 * not just the view outliers. One cheap batch claude -p call on captions/hooks ($0).
 * Returns a Map url → { score, reason }. Empty map if no brand context is available.
 */
async function scoreBrandFit(posts: FitInput[], brief: string, clientName: string): Promise<Map<string, { score: number; reason: string }>> {
  const result = new Map<string, { score: number; reason: string }>();
  if (!brief || posts.length === 0) return result;
  const list = posts.slice(0, 120); // bound the prompt (covers the whole shown pool)
  const out: string = await new Promise((resolve) => {
    const { ANTHROPIC_API_KEY: _s, ...env } = process.env;
    const prompt = `You are evaluating short-form videos for how well their CONCEPT and ANGLE fit a specific creator's brand, so the creator can decide which to recreate for their own audience. Score EVERY video 0-100 (100 = perfect fit for this brand's niche, audience and positioning; 50 = adjacent/adaptable; 0 = irrelevant or off-brand). Judge the underlying topic/angle, not production quality.

BRAND CONTEXT for ${clientName}:
${brief}

OUTPUT CONTRACT (overrides any global style instruction): Respond with ONLY one line per video in the form "INDEX|SCORE|REASON" and NOTHING else. Do not address anyone by name, do not add a preamble, summary, or sign-off. You MUST output exactly ${list.length} lines, one for every video. REASON = max 8 words on why it fits or doesn't.

VIDEOS:
${list.map((p, i) => `${i + 1}. @${p.handle} — ${(p.text || "(no caption)").replace(/\s+/g, " ").slice(0, 180)}`).join("\n")}`;
    const child = spawn(CLAUDE, ["-p"], { stdio: ["pipe", "pipe", "pipe"], env, cwd: `${HOME}/Documents/Claude` });
    child.stdin.write(prompt); child.stdin.end();
    let buf = "";
    child.stdout.on("data", d => buf += d.toString());
    child.on("close", () => resolve(buf));
    child.on("error", () => resolve(""));
  });
  for (const line of out.split("\n")) {
    const m = line.match(/(\d+)\s*\|\s*(\d+)\s*\|\s*(.*)/);
    if (!m) continue;
    const idx = parseInt(m[1], 10) - 1;
    const score = Math.max(0, Math.min(100, parseInt(m[2], 10)));
    if (list[idx]) result.set(list[idx].url, { score, reason: m[3].trim().slice(0, 120) });
  }
  return result;
}

async function generateTopics(captions: string[], clientName: string): Promise<string> {
  return new Promise((resolve) => {
    const { ANTHROPIC_API_KEY: _s, ...env } = process.env;
    const prompt = `You are a content strategist for ${clientName}. Below are recent high-performing posts from competitors/inspiration accounts in this niche. Identify 4 trending topics worth making content about.

For each, output EXACTLY one line: TOPIC | HOOK ANGLE | RATING(High/Medium)
No preamble, no numbering, just 4 lines.

POSTS:
${captions.slice(0, 40).map((c, i) => `${i + 1}. ${c.slice(0, 200)}`).join("\n")}`;
    const child = spawn(CLAUDE, ["-p"], { stdio: ["pipe","pipe","pipe"], env, cwd: `${HOME}/Documents/Claude` });
    child.stdin.write(prompt); child.stdin.end();
    let out = "";
    child.stdout.on("data", d => out += d.toString());
    child.on("close", () => resolve(out));
    child.on("error", () => resolve(""));
  });
}

/**
 * Upsert one competitor reel keyed by shortcode ("scrape once"). Existing reels
 * only get their volatile counts refreshed — hook/transcript/analysis/concepts/
 * brand_fit (enrichment) are NEVER overwritten. Falls back to URL matching so
 * legacy rows (scraped before shortcodes existed) don't duplicate. Returns whether
 * the reel is brand new (so callers only analyze/score new content).
 */
async function upsertCompetitorPost(
  account_id: string, handle: string, platform: string,
  post: PostStat, followers: number | null, shortcode: string | null, now: string,
): Promise<boolean> {
  // Find an existing row by shortcode, then by url (legacy rows have no shortcode).
  // Pull its views too, so a flaky scrape (Instagram returns no view count ~40% of
  // the time) never overwrites a real number with 0.
  let existing: { id: string; views: number | null } | null = null;
  if (shortcode) {
    const { data } = await supabaseAdmin.from("competitor_posts")
      .select("id, views").eq("account_id", account_id).eq("shortcode", shortcode).maybeSingle();
    existing = (data as { id: string; views: number | null } | null) ?? null;
  }
  if (!existing && post.url) {
    const { data } = await supabaseAdmin.from("competitor_posts")
      .select("id, views").eq("account_id", account_id).eq("url", post.url).maybeSingle();
    existing = (data as { id: string; views: number | null } | null) ?? null;
  }

  // Keep the best real view count we've ever seen for this reel (never downgrade to 0).
  const finalViews = post.views > 0 ? post.views : (existing?.views ?? 0);
  const outlierScore = outlierScoreOf(finalViews, post.likes, followers);
  const upd = { views: finalViews, likes: post.likes, comments: post.comments,
    outlier_score: outlierScore, thumbnail: post.thumbnail };

  if (existing) {
    // Refresh counts only; keep enrichment. Degrade ONLY when the newer columns are
    // actually absent (42703 = undefined column, migration not run) or another row
    // already owns this shortcode (23505 = a concurrent scrape's race) — any other
    // error must not silently strip fields.
    const { error } = await supabaseAdmin.from("competitor_posts")
      .update({ ...upd, shortcode, last_scraped_at: now }).eq("id", existing.id);
    if (error && (error.code === "42703" || error.code === "23505")) {
      await supabaseAdmin.from("competitor_posts").update(upd).eq("id", existing.id);
    }
    return false;
  }

  const baseRow = {
    account_id, competitor_handle: handle, platform,
    caption: post.title, hook: null,
    views: finalViews, likes: post.likes, comments: post.comments,
    url: post.url, thumbnail: post.thumbnail, posted_at: post.postedAt,
  };
  // Insert in tiers, degrading gracefully if newer columns are absent (migration not run).
  const tiers = [
    { ...baseRow, outlier_score: outlierScore, video_url: post.videoUrl ?? null, shortcode, last_scraped_at: now },
    { ...baseRow, outlier_score: outlierScore, video_url: post.videoUrl ?? null },
    { ...baseRow, outlier_score: outlierScore },
    baseRow,
  ];
  for (const row of tiers) {
    const { error: insErr } = await supabaseAdmin.from("competitor_posts").insert(row);
    if (!insErr) return true;
    if (insErr.code === "23505") {
      // Unique violation = a concurrent scrape inserted this reel between our lookup and
      // the insert. NOT a missing column — refresh the winner's counts instead of retrying
      // without the shortcode (which would create a duplicate row).
      const match = shortcode
        ? supabaseAdmin.from("competitor_posts").select("id").eq("account_id", account_id).eq("shortcode", shortcode).maybeSingle()
        : supabaseAdmin.from("competitor_posts").select("id").eq("account_id", account_id).eq("url", post.url).maybeSingle();
      const { data: dup } = await match;
      if (dup) await supabaseAdmin.from("competitor_posts").update(upd).eq("id", (dup as { id: string }).id);
      return false;
    }
    // Only an undefined-column error justifies retrying with fewer columns.
    if (insErr.code !== "42703") return false;
  }
  return false;
}

export async function POST(req: Request) {
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });
  // `deep` forces a full back-catalogue re-pull (refreshes view counts on old reels).
  // `deepHandle` scopes that deep re-pull to a SINGLE account (per-account button).
  // Default refresh is incremental — only reels we've never seen.
  const { account_id, client_name, deep, deepHandle } = await req.json() as
    { account_id: string; client_name: string; deep?: boolean; deepHandle?: string };

  // One scrape per client at a time — a concurrent run would double Apify spend and race
  // the upserts. 30-min cutoff so a stale zombie row can never block scraping forever.
  const cutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const { data: running } = await supabaseAdmin.from("agent_runs")
    .select("id").eq("skill", "scrape").eq("account_id", account_id)
    .eq("status", "running").gte("started_at", cutoff).limit(1);
  if (running && running.length > 0) {
    return Response.json({ error: "a research scrape is already running for this client" }, { status: 409 });
  }

  return durableSSE({
    skill: "scrape",
    accountId: account_id,
    args: { client_name, deep: !!deep, deepHandle: deepHandle ?? null },
    label: deepHandle ? `Deep re-scan · @${deepHandle}` : `Scrape · ${client_name}`,
    work: async (emit) => {
      const { data: competitors } = await supabaseAdmin
        .from("competitors").select("*").eq("account_id", account_id);
      const allComps = (competitors ?? []) as Competitor[];
      // A per-account deep re-scan scopes the run to that ONE handle (force-deep below).
      const comps = deepHandle ? allComps.filter(c => c.handle === deepHandle) : allComps;

      if (comps.length === 0) {
        throw new Error(deepHandle ? `@${deepHandle} isn't in your inspiration accounts.` : "No competitors added yet.");
      }

      // "Scrape once" — competitor_posts ACCUMULATES across scrapes (keyed by shortcode),
      // so the grid surfaces true all-time outliers and we never re-pull a reel we've seen.
      // First scan of an account pulls COMP_SCAN_DEPTH reels; later refreshes pull only
      // reels newer than last_scraped_at (or everything again on a manual deep re-scan).
      const fitInputs: FitInput[] = [];          // NEW reels this run, for brand-fit scoring
      // NEW reels + outlier score, so we rank globally and analyze the top N across all accounts.
      const analyzeCandidates: { post: PostStat; handle: string; platform: string; score: number }[] = [];
      const brief = loadClientBrief(client_name); // condensed brand context ("" if none)
      const total = comps.length;
      let idx = 0;
      let newTotal = 0;
      const now = new Date().toISOString();

      // ── Scrape each competitor (sequential — Apify + transcription are heavy) ──
      for (const c of comps) {
        const cstate = await getScrapeState(account_id, c.handle, "competitor");
        const firstOrDeep = !cstate?.last_scraped_at || deep || (!!deepHandle && c.handle === deepHandle);
        const onlyNewer = firstOrDeep ? null : cstate!.last_scraped_at;
        emit.phase(`${firstOrDeep ? "Scanning" : "Checking"} @${c.handle} (${c.platform})…`);
        emit.pct(Math.round((idx / (total + 1)) * 100));
        idx++;

        let stats, followers: number | null = cstate?.followers ?? null;
        if (c.platform === "tiktok") {
          stats = await fetchTikTokStats(c.handle);   // tiktok scraper has no date filter — pulls recent
          followers = stats?.followers ?? followers;
        } else {
          stats = await fetchInstagramReels(c.handle, COMP_SCAN_DEPTH, onlyNewer, COMP_SCAN_DEPTH);
          // Reel scraper doesn't return follower count — fetch the profile for it
          const profile = await fetchInstagramStats(c.handle);
          followers = profile?.followers ?? followers;
        }

        // Persist the follower count so the UI can show context (ignore if column missing)
        if (followers != null) {
          const { error: fErr } = await supabaseAdmin.from("competitors").update({ followers }).eq("id", c.id);
          if (fErr) emit.output(`  ⚠ couldn't save followers (run the migration): ${fErr.message}`);
        }

        const newPosts = stats?.recentPosts ?? [];
        if (newPosts.length === 0) {
          // Empty is NORMAL on an incremental check (no new reels) — only flag on a first scan.
          emit.output(firstOrDeep ? `  no reels found for @${c.handle}` : `  @${c.handle} — no new reels`);
          await upsertScrapeState(account_id, c.handle, "competitor", { last_scraped_at: now, followers });
          continue;
        }

        // Outlier score = (views, or likes-estimate when views missing) ÷ followers.
        const scoreOf = (p: PostStat) => outlierScoreOf(p.views, p.likes, followers) ?? 0;
        const sorted = [...newPosts].sort((a, b) => scoreOf(b) - scoreOf(a) || (b.likes - a.likes));

        let newThisAccount = 0;
        for (const post of sorted) {
          const shortcode = post.shortcode ?? shortcodeFromUrl(post.url);
          const isNew = await upsertCompetitorPost(account_id, c.handle, c.platform, post, followers, shortcode, now);
          if (!isNew) continue;
          // Only NEW reels feed analysis + brand-fit (existing ones keep their enrichment).
          newThisAccount++;
          if (post.url) fitInputs.push({ url: post.url, handle: c.handle, text: post.title || "" });
          if (post.url || post.videoUrl) analyzeCandidates.push({ post, handle: c.handle, platform: c.platform, score: scoreOf(post) });
        }
        newTotal += newThisAccount;

        const { count: storedCount } = await supabaseAdmin.from("competitor_posts")
          .select("id", { count: "exact", head: true }).eq("account_id", account_id).eq("competitor_handle", c.handle);
        await upsertScrapeState(account_id, c.handle, "competitor", {
          last_scraped_at: now,
          deep_scanned_at: firstOrDeep ? now : (cstate?.deep_scanned_at ?? null),
          reel_count: storedCount ?? 0, followers,
        });
        const topScore = sorted[0] ? scoreOf(sorted[0]) : 0;
        emit.phase(`✓ @${c.handle} — +${newThisAccount} new${followers ? `, ${(followers/1000).toFixed(0)}k followers, top ${topScore.toFixed(1)}x` : ""}`);
      }

      // ── Analyze the global top N reels (ranked by outlier score across all accounts) ──
      // Transcribe each in full and deconstruct it (hook mechanism, retention, reward,
      // script structure) so a new script can be modelled on it. Slow + sequential
      // (Instagram throttles the CDN; LLM is CPU-bound). Best-effort — posts are already
      // saved, so a failure here only loses the analysis; the rest stay manual-on-demand.
      const topToAnalyze = analyzeCandidates
        .sort((a, b) => b.score - a.score || (b.post.views - a.post.views))
        .slice(0, AUTO_ANALYZE_TOP_N);
      emit.phase(`Analyzing top ${topToAnalyze.length} reels…`);
      for (const { post, handle, platform, score } of topToAnalyze) {
        const transcribeTarget = post.videoUrl || post.url;
        if (!transcribeTarget) continue;
        emit.output(`  analyzing @${handle} · ${score > 0 ? `${score.toFixed(1)}x outlier` : "top post"} (${(post.views || post.likes).toLocaleString()} views)…`);
        const transcript = await transcribeFull(transcribeTarget);
        if (!transcript) continue;
        const analysis = await analyzeVideo(transcript, post.title || "");
        const hook = analysis?.hook || firstSentence(transcript);

        // Pre-bake the 3 concepts off the analysis so the top reels arrive with concepts
        // already in the modal — zero interaction. Best-effort; never blocks the analysis save.
        let concepts = null;
        if (analysis) {
          try {
            const c = await generateConcepts({ accountId: account_id, clientName: client_name, analysis, transcript });
            if (c.length) concepts = c;
          } catch {}
        }

        // Persist transcript + analysis (+ concepts) on the post. Fall back progressively if the
        // newer columns don't exist yet (migration not run), so nothing breaks.
        const { error: upErr } = await supabaseAdmin.from("competitor_posts")
          .update(concepts ? { hook, transcript, analysis, concepts } : { hook, transcript, analysis })
          .eq("account_id", account_id).eq("url", post.url);
        if (upErr) {
          const { error: upErr2 } = await supabaseAdmin.from("competitor_posts")
            .update({ hook, transcript, analysis }).eq("account_id", account_id).eq("url", post.url);
          if (upErr2) await supabaseAdmin.from("competitor_posts").update({ hook }).eq("account_id", account_id).eq("url", post.url);
        }

        // Upsert (accumulate): dedup on normalized text, refresh views + last_seen.
        // Caption stored for reference only — the hook itself is always the spoken line.
        await supabaseAdmin.from("hooks").upsert({
          account_id, text: hook, source: "competitor", handle,
          views: post.views, platform, url: post.url,
          caption: post.title ?? null, last_seen: new Date().toISOString(),
        }, { onConflict: "account_id,text_norm" });
        emit.output(`  ✓ ${analysis ? "analyzed" : "hook"}: "${hook.slice(0, 50)}…"`);
      }

      // ── Pull the client's OWN outliers into the hook library too ──
      // Accumulates (no wipe). The own research_cache is built by the PROFILE scraper, which
      // returns NO direct CDN videoUrl — so transcription can't reach the audio and the hook
      // silently falls back to the caption (the original bug: caption ≠ spoken hook). Instead
      // fetch the account's REELS, which carry the .mp4, and transcribe those like competitors.
      emit.phase("Adding your own top hooks…");
      const { data: clientRow } = await supabaseAdmin
        .from("accounts").select("instagram_handle").eq("id", account_id).single();
      const ownHandle = (clientRow as { instagram_handle?: string | null } | null)?.instagram_handle ?? null;
      const ownReels = ownHandle ? await fetchInstagramReels(ownHandle) : null;
      const ownOutliers = (ownReels?.recentPosts ?? [])
        .sort((a, b) => (b.views || b.likes) - (a.views || a.likes))
        .slice(0, 5);
      if (!ownHandle) emit.output("  ⚠ no Instagram handle set for this client — skipped own hooks");
      for (const p of ownOutliers) {
        // ALWAYS transcribe from the direct CDN .mp4 — never the page URL (login wall), never
        // the caption. If transcription fails, skip rather than store a caption as a fake hook.
        const hook = p.videoUrl ? await transcribeHook(p.videoUrl) : "";
        if (!hook) {
          emit.output(`  ⚠ couldn't transcribe a top reel — skipped (no caption fallback)`);
          continue;
        }
        await supabaseAdmin.from("hooks").upsert({
          account_id, text: hook, source: "own",
          views: p.views, platform: "instagram", url: p.url,
          caption: p.title ?? null, last_seen: new Date().toISOString(),
        }, { onConflict: "account_id,text_norm" });
        emit.output(`  ✓ own hook: "${hook.slice(0, 50)}…"`);
      }

      // ── Brand-fit: score how well each scraped reel fits this client's brand ──
      if (brief) {
        emit.phase(`Scoring brand fit across ${fitInputs.length} reels…`);
        const fit = await scoreBrandFit(fitInputs, brief, client_name);
        let scored = 0;
        for (const [url, { score, reason }] of fit) {
          const { error } = await supabaseAdmin.from("competitor_posts")
            .update({ brand_fit: score, brand_fit_reason: reason })
            .eq("account_id", account_id).eq("url", url);
          if (error) { emit.output(`  ⚠ couldn't save brand fit — run migration_research_analysis.sql (${error.message})`); break; }
          scored++;
        }
        emit.output(scored ? `  ✓ brand fit scored on ${scored} reels` : "  ⚠ brand fit returned no scores");
      } else {
        emit.output(`  ⚠ no _context brand files found for "${client_name}" — skipping brand-fit scoring`);
      }

      // ── Generate trending topics from the BEST stored captions (not just new ones,
      //    so incremental refreshes still see the full outlier pool) ──
      emit.phase("Analyzing trending topics…");
      emit.pct(Math.round((total / (total + 1)) * 100));
      const { data: topStored } = await supabaseAdmin.from("competitor_posts")
        .select("caption, outlier_score").eq("account_id", account_id)
        .order("outlier_score", { ascending: false, nullsFirst: false }).limit(40);
      const topicCaptions = ((topStored ?? []) as { caption: string | null }[])
        .map(r => r.caption || "").filter(Boolean);
      const topicsRaw = await generateTopics(topicCaptions, client_name);
      const topicLines = topicsRaw.split("\n").map(l => l.trim()).filter(l => l.includes("|"));
      if (topicLines.length > 0) {
        // Only wipe the old topics once the new ones exist — a failed LLM run must not
        // leave the table empty.
        await supabaseAdmin.from("trending_topics").delete().eq("account_id", account_id);
        for (const line of topicLines.slice(0, 6)) {
          const [topic, angle, rating] = line.split("|").map(s => s.trim());
          if (topic) {
            await supabaseAdmin.from("trending_topics").insert({
              account_id, topic, hook_angle: angle ?? null, rating: rating ?? "Medium",
            });
          }
        }
      } else {
        emit.output("  ⚠ topic generation returned nothing — keeping the previous trending topics");
      }

      return `${newTotal} new reel${newTotal === 1 ? "" : "s"} across ${comps.length} accounts`;
    },
  });
}
