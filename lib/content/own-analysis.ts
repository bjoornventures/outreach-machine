import { spawn } from "child_process";
import { supabaseAdmin } from "@/lib/content/supabase";
import { transcribeFull, analyzeVideo, firstSentence, type VideoAnalysis } from "@/lib/content/research-analysis";
import { selectSynthesisSet } from "@/lib/content/own-metrics";
import { claudeSem } from "@/lib/content/concurrency";
import { HOME } from "@/lib/runtime";

const CLAUDE = `${HOME}/.local/bin/claude`;

// How many of the client's top reels we deconstruct in one pass. Bounds the
// transcription budget (each reel = one yt-dlp + Whisper + claude -p call).
const ANALYZE_TOP_N = 12;

// Minimal progress sink so this works with or without a durable emitter.
type Progress = { phase?: (t: string) => void; output?: (t: string) => void };

export interface WinningPatterns {
  summary: string;          // 2-3 sentences: what makes YOUR content perform
  hookPatterns: string[];   // recurring hook devices that work for you
  topics: string[];         // recurring winning topics/themes
  structures: string[];     // recurring formats / script structures / lengths
  doMore: string[];         // concrete, grounded "make more of this" suggestions
  recentShift?: string;     // one line: how recent winners differ from older ones
}

interface OwnAnalysisRow {
  id: string; views: number; caption: string | null;
  url: string | null; video_url: string | null;
  hook: string | null; analysis: VideoAnalysis | null;
}

/**
 * Deconstruct the client's top reels (by views) that aren't analyzed yet — same
 * engine used on competitors. Stores hook + transcript + analysis back on own_posts.
 * Sequential (Instagram throttles the CDN; transcription is heavy). Returns count analyzed.
 */
export async function analyzeOwnTopPosts(accountId: string, emit?: Progress): Promise<number> {
  const { data } = await supabaseAdmin
    .from("own_posts")
    .select("id, views, caption, url, video_url, hook, analysis")
    .eq("account_id", accountId)
    .is("analysis", null)
    .order("views", { ascending: false })
    .limit(ANALYZE_TOP_N);

  const rows = (data as OwnAnalysisRow[] | null) ?? [];
  let analyzed = 0;
  for (const row of rows) {
    const target = row.video_url || row.url;
    if (!target) continue;
    emit?.output?.(`  analyzing your reel (${(row.views || 0).toLocaleString()} views)…`);
    const transcript = await transcribeFull(target);
    if (!transcript) { emit?.output?.("  ⚠ couldn't transcribe — skipped"); continue; }
    const analysis = await analyzeVideo(transcript, row.caption || "");
    const hook = analysis?.hook || firstSentence(transcript);
    await supabaseAdmin.from("own_posts")
      .update({ hook, transcript, analysis }).eq("id", row.id);
    analyzed++;
    emit?.output?.(`  ✓ "${hook.slice(0, 50)}…"`);
  }
  return analyzed;
}

/**
 * One $0 claude -p pass over the analyzed winners → a "what works for ME" doc,
 * grounded only in the client's own data. Upserts the single winning_patterns row.
 */
export async function synthesizeWinningPatterns(accountId: string, clientName: string, emit?: Progress): Promise<WinningPatterns | null> {
  const { data } = await supabaseAdmin
    .from("own_posts")
    .select("id, views, likes, posted_at, outlier_score, caption, hook, analysis")
    .eq("account_id", accountId)
    .not("analysis", "is", null);

  const all = (data as Array<{
    id: string; views: number; likes: number; posted_at: string | null; outlier_score: number | null;
    caption: string | null; hook: string | null; analysis: VideoAnalysis | null;
  }> | null) ?? [];
  if (all.length < 3) { emit?.output?.("  ⚠ need at least 3 analyzed reels to find patterns"); return null; }

  // Recent overperformers first (vs the creator's own median), plus all-time
  // top by views to keep evergreen winners — so patterns track what's hot now.
  const winners = selectSynthesisSet(all, new Date());

  emit?.phase?.(`Finding what makes your top ${winners.length} reels work…`);
  const lines = winners.map((w, i) =>
    `${i + 1}. [${(w.views || 0).toLocaleString()} views · ${w.outlier.toFixed(1)}x outlier · ${w.recent ? "RECENT" : "older"}] hook: "${(w.hook || "").slice(0, 120)}" | device: ${w.analysis?.hookMechanism || "?"} | structure: ${w.analysis?.scriptStructure || "?"} | idea: ${w.analysis?.concept || "?"}`
  ).join("\n");

  const out: string = await claudeSem.run(() => new Promise<string>((resolve) => {
    const { ANTHROPIC_API_KEY: _s, ...env } = process.env;
    const prompt = `You are a short-form strategist studying ${clientName}'s OWN best-performing reels to find the repeatable patterns behind their wins. Below are their top reels (highest views first) with the hook, hook device, script structure, and core idea of each.

Find what RECURS across the winners — the patterns ${clientName} should lean into. Judge structure and angle, not surface topic.

Return ONLY a JSON object (no preamble, no markdown fence, do not address anyone) with exactly these fields:
- "summary": 2-3 sentences on what makes ${clientName}'s content perform.
- "hookPatterns": array of 2-4 short strings — the hook devices/openings that recur in their winners.
- "topics": array of 2-4 short strings — the themes/topics that recur in their winners.
- "structures": array of 2-4 short strings — the script structures, formats or lengths that recur.
- "doMore": array of 3-5 short, concrete next-video suggestions grounded in the patterns above (each a makeable idea, not generic advice).
- "recentShift": one sentence on how the RECENT winners differ from the older ones (what's working *right now*). If there aren't enough recent reels to tell, return "".

THEIR TOP REELS:
${lines}`;
    const child = spawn(CLAUDE, ["-p"], { stdio: ["pipe", "pipe", "pipe"], env, cwd: `${HOME}/Documents/Claude` });
    child.stdin.write(prompt); child.stdin.end();
    let buf = "";
    child.stdout.on("data", d => buf += d.toString());
    child.on("close", () => resolve(buf));
    child.on("error", () => resolve(""));
  }));

  let patterns: WinningPatterns | null = null;
  try {
    const m = out.match(/\{[\s\S]*\}/);
    if (m) {
      const j = JSON.parse(m[0]) as Partial<WinningPatterns>;
      const arr = (v: unknown): string[] => Array.isArray(v) ? v.map(x => String(x).trim()).filter(Boolean).slice(0, 6) : [];
      patterns = {
        summary: (j.summary || "").toString().trim(),
        hookPatterns: arr(j.hookPatterns),
        topics: arr(j.topics),
        structures: arr(j.structures),
        doMore: arr(j.doMore),
        recentShift: (j.recentShift || "").toString().trim(),
      };
    }
  } catch { patterns = null; }
  if (!patterns || !patterns.summary) { emit?.output?.("  ⚠ couldn't synthesize patterns this time"); return null; }

  const { data: prev } = await supabaseAdmin
    .from("winning_patterns").select("history").eq("account_id", accountId).maybeSingle();
  const prevHistory = ((prev as { history?: unknown[] } | null)?.history ?? []) as Array<Record<string, unknown>>;
  const generatedAt = new Date().toISOString();
  const history = [
    { generated_at: generatedAt, summary: patterns.summary, recentShift: patterns.recentShift ?? "" },
    ...prevHistory,
  ].slice(0, 5);

  const { error: saveErr } = await supabaseAdmin.from("winning_patterns").upsert({
    account_id: accountId,
    patterns,
    source_count: winners.length,
    generated_at: generatedAt,
    history,
  }, { onConflict: "account_id" });
  // A silent save failure (table/column missing on an unmigrated DB) used to discard
  // minutes of transcription + LLM work while the UI toasted "patterns updated".
  // Throw so the durable run reports the truth and nothing pretends to succeed.
  if (saveErr) throw new Error(`patterns synthesized but couldn't be saved: ${saveErr.message} (run supabase/migration_repo_truth.sql?)`);
  return patterns;
}

export interface StoredWinningPatterns {
  patterns: WinningPatterns;
  source_count: number;
  generated_at: string;
  history?: Array<{ generated_at: string; summary: string; recentShift: string }>;
}

export async function getWinningPatterns(accountId: string): Promise<StoredWinningPatterns | null> {
  const { data } = await supabaseAdmin
    .from("winning_patterns").select("patterns, source_count, generated_at, history")
    .eq("account_id", accountId).maybeSingle();
  return (data as StoredWinningPatterns | null) ?? null;
}

/** The verbatim hooks of this client's top-outlier reels — few-shot examples for the script prompt. */
export async function getOwnTopHooks(accountId: string, n = 2): Promise<string[]> {
  const { data } = await supabaseAdmin
    .from("own_posts")
    .select("hook, outlier_score, views")
    .eq("account_id", accountId)
    .not("hook", "is", null)
    .order("outlier_score", { ascending: false, nullsFirst: false })
    .limit(n);
  return ((data as { hook: string | null }[] | null) ?? [])
    .map(r => (r.hook || "").trim())
    .filter(Boolean);
}
