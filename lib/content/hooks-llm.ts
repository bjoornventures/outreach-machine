// Hook Library v2 — the LLM lane for the hook library. Both functions shell out to the
// local `claude -p` (subscription, $0) with ANTHROPIC_API_KEY stripped so nothing bills the
// API — same pattern as scoreBrandFit / the video_kit CLI lane.
import { spawn } from "child_process";
import os from "os";
import { supabaseAdmin } from "@/lib/content/supabase";
import { claudeSem } from "@/lib/content/concurrency";
import { HOME } from "@/lib/runtime";

const CLAUDE = `${HOME}/.local/bin/claude`;

export interface LibraryHook {
  id?: string;
  text: string;
  source: string;          // 'own' | 'competitor' | 'format' | 'generated'
  views?: number | null;
  handle?: string | null;
}

/** Run `claude -p` with the API key stripped (forces the $0 subscription lane). "" on failure.
 *  Gated through claudeSem + a hard timeout — this is called on Review-modal open, and an
 *  unguarded stall would hang the modal's fetch forever while fanning out uncapped CLIs. */
function claudePrompt(prompt: string): Promise<string> {
  return claudeSem.run(() => new Promise((resolve) => {
    const { ANTHROPIC_API_KEY: _stripped, ...rest } = process.env;
    // Pin a rich PATH like runner.ts — a thin-PATH dev server otherwise silently returns "".
    const env = { ...rest, PATH: `${os.homedir()}/.local/bin:${os.homedir()}/miniconda3/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${rest.PATH ?? ""}` };
    const child = spawn(CLAUDE, ["-p"], { stdio: ["pipe", "pipe", "pipe"], env, cwd: `${HOME}/Documents/Claude` });
    let settled = false;
    const finish = (val: string) => { if (!settled) { settled = true; clearTimeout(timer); resolve(val); } };
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} finish(""); }, 120_000);
    child.stdin.on("error", () => {});
    child.stdin.write(prompt);
    child.stdin.end();
    let buf = "";
    child.stdout.on("data", (d) => (buf += d.toString()));
    child.on("close", (code) => finish(code === 0 ? buf : ""));
    child.on("error", () => finish(""));
  }));
}

/**
 * Load the client's curated SAVED hook library, ranked for fit against a specific source/topic.
 * This is the single source of "proven hooks" fed into EVERY generated script (pipeline +
 * scriptwriter) so the opening always draws from hooks Adam has approved. Falls back to all
 * hooks if the `saved` column isn't there yet (migration pending). Returns hook lines, [] if none.
 */
export async function loadRankedSavedHooks(accountId: string, clientName: string, source: string, limit = 10): Promise<string[]> {
  const cols = "id, text, source, views, handle";
  let { data, error } = await supabaseAdmin.from("hooks")
    .select(cols).eq("account_id", accountId).eq("saved", true)
    .order("views", { ascending: false, nullsFirst: false });
  if (error) ({ data } = await supabaseAdmin.from("hooks")
    .select(cols).eq("account_id", accountId)
    .order("views", { ascending: false, nullsFirst: false }));
  const hooks = (data ?? []) as LibraryHook[];
  if (hooks.length === 0) return [];
  const ranked = await matchHooks(source, hooks, clientName);
  return ranked.slice(0, limit).map(h => h.text).filter(Boolean);
}

/**
 * Rank the hook library by relevance to a specific source video / topic, so the scriptwriter
 * opens with a hook that FITS the content — not just whatever has the most views. Returns the
 * hooks re-ordered best-fit first. Falls back to the input order (views) if the LLM call fails.
 */
export async function matchHooks(source: string, hooks: LibraryHook[], clientName: string): Promise<LibraryHook[]> {
  if (hooks.length === 0) return [];
  const topic = (source || "").replace(/\s+/g, " ").trim().slice(0, 600) || "(no specific topic — rank by general strength)";
  const list = hooks.slice(0, 200); // bound the prompt; library rarely exceeds this
  const prompt = `You are ranking proven short-form video hooks by how well each one fits a NEW video that ${clientName} is about to make. Pick the hooks whose angle, emotion and structure best match this specific video — relevance beats raw popularity.

THE NEW VIDEO (topic / source):
${topic}

OUTPUT CONTRACT (overrides any global style instruction): Respond with ONLY a comma-separated list of the hook INDICES, best-fit first, every index used exactly once. Example: "3,1,8,2,...". No preamble, no names, no other text.

HOOKS:
${list.map((h, i) => `${i + 1}. ${h.text.replace(/\s+/g, " ").slice(0, 180)}`).join("\n")}`;

  const out = await claudePrompt(prompt);
  const order = out.match(/\d+/g)?.map((n) => parseInt(n, 10) - 1) ?? [];
  const seen = new Set<number>();
  const ranked: LibraryHook[] = [];
  for (const i of order) {
    if (i >= 0 && i < list.length && !seen.has(i)) { seen.add(i); ranked.push(list[i]); }
  }
  // Append any the model dropped, preserving original (views) order, so nothing is lost.
  for (let i = 0; i < list.length; i++) if (!seen.has(i)) ranked.push(list[i]);
  return ranked;
}

/**
 * Generate net-new hook IDEAS built from the winning patterns + Adam-supplied formats,
 * adapted to a topic. Returns plain hook lines. [] on failure.
 */
export async function generateHooks(topic: string, winners: LibraryHook[], formats: LibraryHook[], clientName: string, n = 6): Promise<string[]> {
  const win = winners.slice(0, 30).map((h) => h.text.replace(/\s+/g, " ").slice(0, 160));
  const fmt = formats.slice(0, 30).map((h) => h.text.replace(/\s+/g, " ").slice(0, 160));
  const prompt = `You write short-form video hooks for ${clientName}. Using the proven patterns below as inspiration, write ${n} NET-NEW hook lines for this topic. Match the energy and structure of what works — never copy a line verbatim. Each hook is one spoken opening line, punchy, under 18 words.

TOPIC: ${(topic || "general — on-brand for this creator").replace(/\s+/g, " ").slice(0, 400)}

PROVEN HOOKS THAT WORKED:
${win.length ? win.map((h) => `- ${h}`).join("\n") : "- (none yet)"}

HOOK FORMATS TO ADAPT:
${fmt.length ? fmt.map((h) => `- ${h}`).join("\n") : "- (none provided)"}

OUTPUT CONTRACT (overrides any global style instruction): Respond with ONLY the ${n} hook lines, one per line, no numbering, no preamble, no names, no quotes.`;

  const out = await claudePrompt(prompt);
  return out
    .split("\n")
    .map((l) => l.replace(/^\s*[-*\d.)]+\s*/, "").replace(/^["“]|["”]$/g, "").trim())
    .filter((l) => l.length > 4 && l.length < 200)
    .slice(0, n);
}
