import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { CLAUDE_BIN, WORKSPACE_DIR, requireWorker } from "@/lib/runtime";

const CLAUDE = CLAUDE_BIN;
// MCP calls run in the Claude workspace so they inherit the LinkedIn + Apify MCP config.
const CWD = WORKSPACE_DIR;

// Every other call runs LEAN: an empty folder, no settings (so no CLAUDE.md, memory index, plugin
// hooks or skills list), only the tools the call names, and a one-line system prompt. Measured
// 10 Nov 2026 on a one-word reply: 57,558 tokens of context in the workspace vs 824 lean
// (2,190 with WebSearch, ~4k with Read). The vault text a job needs is pasted into its prompt by
// our code, and Read takes absolute paths, so nothing depends on the workspace folder.
// Kill switch: CLAUDE_LEAN=0 in the worker's env brings back the old behaviour without a deploy.
const LEAN = process.env.CLAUDE_LEAN !== "0";
const LEAN_CWD = path.join(os.homedir(), ".cache", "claude-lean");
const LEAN_SYSTEM = "You are a precise assistant running inside an automated pipeline. Follow the output contract in the prompt exactly. Plain text only unless the prompt asks for JSON.";
const USAGE_LOG = path.join(os.homedir(), "Library", "Logs", "outreach", "claude-usage.jsonl");

export interface RunClaudeOptions {
  prompt: string;
  allowedTools?: string[];   // e.g. ["mcp__linkedin__search_people"] — pre-approves headless tool use
  model?: string;            // default "sonnet"
  timeoutMs?: number;        // default 2 min (fail fast so a hung spawn never lingers)
  noMcp?: boolean;           // --strict-mcp-config with no config → load NO MCP servers. Use for
                             // banner/copy/palette/scoring calls: they never touch LinkedIn, so
                             // skipping the MCP avoids starting its Chromium (huge per-spawn cost).
                             // noMcp calls also run LEAN (see above).
  mcpConfig?: string;        // JSON for --mcp-config: load ONLY these MCP servers (e.g. Notion), with
                             // --strict-mcp-config, so the call does not start LinkedIn's Chromium or
                             // read the workspace. Runs LEAN like a noMcp call; allowedTools names the
                             // MCP tools it may use.
  label?: string;            // names the job in the usage log; defaults to the model
}

/** One line per call: what each job really costs, so the usage budget is measured, not guessed. */
function logUsage(label: string, model: string, lean: boolean, parsed: { total_cost_usd?: number; usage?: Record<string, number> }) {
  try {
    const u = parsed.usage ?? {};
    const context = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    fs.mkdirSync(path.dirname(USAGE_LOG), { recursive: true });
    fs.appendFileSync(USAGE_LOG, JSON.stringify({ at: new Date().toISOString(), label, model, lean, context, output: u.output_tokens ?? 0, cost_usd: parsed.total_cost_usd ?? null }) + "\n");
  } catch { /* logging never breaks a job */ }
}

// Cap how many `claude -p` processes run at once. Each spawn is ~200MB + (for MCP
// calls) a headless Chromium; an uncapped batch could fan out 9-12 at a time and
// thrash the machine. Excess calls queue here instead of all spawning together.
// Two at a time is right for cheap text calls. A banner batch runs opus WITH VISION plus a
// headless Chrome per design, and two of those together exhausted all 8GB and got the run
// OOM-killed twice on 2026-09-07 — so a batch sets CLAUDE_MAX_CONCURRENT=1.
const MAX_CONCURRENT_CLAUDE = Math.max(1, Number(process.env.CLAUDE_MAX_CONCURRENT) || 2);
let activeClaude = 0;
const claudeQueue: Array<() => void> = [];
function acquireClaudeSlot(): Promise<void> {
  return new Promise((res) => {
    const run = () => { activeClaude++; res(); };
    if (activeClaude < MAX_CONCURRENT_CLAUDE) run();
    else claudeQueue.push(run);
  });
}
function releaseClaudeSlot(): void {
  activeClaude--;
  if (claudeQueue.length && activeClaude < MAX_CONCURRENT_CLAUDE) claudeQueue.shift()!();
}

/**
 * Spawns `claude -p` headless and returns the assistant's final result text.
 * Strips ANTHROPIC_API_KEY so it uses the Claude Max subscription ($0 cash).
 * Routed through a concurrency gate (max 2) so batches don't thrash the machine.
 * (LinkedIn calls are already serialized by the `linkedinChain` in lib/linkedin.ts.)
 */
// A model's own weekly cap (26 Nov 2026: Sonnet's weekly cap stopped the finder, the reply writer and the conversation check
// for hours while Opus and Haiku still answered). When a call hits a model's limit, the same call runs on the next model, and
// the capped model is skipped until the time the error names (or 6 h), so the machine never stalls on one model's cap.
const CAP_FILE = path.join(os.homedir(), "Library", "Application Support", "outreach", "model-capped.json");
const FALLBACK: Record<string, string[]> = { sonnet: ["opus", "haiku"], opus: ["sonnet", "haiku"], haiku: ["sonnet", "opus"] };
const isCap = (m: string) => /hit your (weekly|session|5-hour|usage) limit|out of usage credits|usage limit reached/i.test(m);
function cappedUntil(): Record<string, number> {
  try { return JSON.parse(fs.readFileSync(CAP_FILE, "utf8")) as Record<string, number>; } catch { return {}; }
}
/** "resets 10:10pm (Asia/Makassar)" → epoch ms of the next such wall time in that zone, + 2 min. */
export function capResetAt(msg: string, now = Date.now()): number | null {
  const m = /resets\s+(?:([A-Za-z]{3})[a-z]*\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*\(([^)]+)\)/i.exec(msg);
  if (!m) return null;
  const [, mon, dayOf, hh, mm, ampm, zone] = m;
  let h = Number(hh) % 12; const min = Number(mm ?? 0);
  if (!ampm) h = Number(hh); else if (ampm.toLowerCase() === "pm") h += 12;
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(new Date(now)).map((p) => [p.type, p.value]));
    const wallNow = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
    const offset = wallNow - Math.floor(now / 60_000) * 60_000; // zone offset in ms
    const monthIx = mon ? "janfebmaraprmayjunjulaugsepoctnovdec".indexOf(mon.toLowerCase()) / 3 : -1;
    let at = monthIx >= 0
      ? Date.UTC(+parts.year, monthIx, Number(dayOf), h, min) - offset
      : Date.UTC(+parts.year, +parts.month - 1, +parts.day, h, min) - offset;
    if (monthIx >= 0 && at < now - 24 * 3600_000) at = Date.UTC(+parts.year + 1, monthIx, Number(dayOf), h, min) - offset; // over new year
    if (monthIx < 0 && at <= now - 5 * 60_000) at += 24 * 3600_000; // the named time is tomorrow
    if (at > now + 8 * 24 * 3600_000) return null;
    return Math.max(at, now) + 2 * 60_000;
  } catch { return null; }
}
function markCapped(model: string, msg: string) {
  try {
    const caps = cappedUntil();
    // 1 Dec 2026: a flat 6 h held every lane idle from 22:10 to 04:10 Bali though the 5-hour cap reset at 22:10.
    // Now: the reset time the message names (in its own time zone) + 2 min; none or already past → probe again in 30 min.
    caps[model] = capResetAt(msg) ?? Date.now() + 30 * 60_000;
    fs.mkdirSync(path.dirname(CAP_FILE), { recursive: true });
    fs.writeFileSync(CAP_FILE, JSON.stringify(caps));
    fs.appendFileSync(USAGE_LOG, JSON.stringify({ at: new Date().toISOString(), label: "model-capped", model, note: msg.slice(0, 160) }) + "\n");
  } catch { /* never breaks a job */ }
}

export async function runClaude(opts: RunClaudeOptions): Promise<string> {
  requireWorker("claude -p"); // the hosted hub never spawns the CLI; the Mac worker does
  await acquireClaudeSlot();
  try {
    const first = opts.model ?? "sonnet";
    const caps = cappedUntil();
    const chain = [first, ...(FALLBACK[first] ?? [])].filter((m, i) => i === 0 || !(caps[m] > Date.now()));
    // a capped first model is tried last, not first
    const order = caps[first] > Date.now() ? [...chain.slice(1), first] : chain;
    let lastErr: Error | null = null;
    for (const model of order) {
      try {
        return await runClaudeImpl({ ...opts, model, label: opts.label ?? first });
      } catch (e) {
        lastErr = e as Error;
        if (!isCap(lastErr.message)) throw lastErr;
        markCapped(model, lastErr.message);
      }
    }
    throw lastErr ?? new Error("claude: every model capped");
  } finally {
    releaseClaudeSlot();
  }
}

function runClaudeImpl(opts: RunClaudeOptions): Promise<string> {
  const { prompt, allowedTools = [], model = "sonnet", timeoutMs = 120_000, noMcp = false, mcpConfig } = opts;
  const lean = LEAN && (noMcp || !!mcpConfig);
  const label = opts.label ?? model;
  let cwd = CWD;
  if (lean) {
    try { fs.mkdirSync(LEAN_CWD, { recursive: true }); cwd = LEAN_CWD; } catch { /* fall back to the workspace */ }
  }

  return new Promise((resolve, reject) => {
    const args = ["-p", "--output-format", "json", "--model", model];
    if (allowedTools.length) args.push("--allowedTools", allowedTools.join(","));
    if (noMcp || mcpConfig) args.push("--strict-mcp-config");
    if (mcpConfig) args.push("--mcp-config", mcpConfig);
    // --tools names the BUILT-IN tools. A call with its own MCP connection uses that connection's
    // tools (pre-approved through allowedTools above) and no built-in ones.
    if (lean) args.push("--setting-sources", "", "--disable-slash-commands", "--tools", mcpConfig ? "" : allowedTools.join(","), "--system-prompt", LEAN_SYSTEM);

    // Strip ANTHROPIC_API_KEY → subscription auth. Pin a rich PATH so the spawned node CLI
    // resolves regardless of how `npm run dev` was launched (thin IDE PATH otherwise breaks it).
    const { ANTHROPIC_API_KEY: _omit, ...rest } = process.env;
    const env = {
      ...rest,
      PATH: `${os.homedir()}/.local/bin:${os.homedir()}/miniconda3/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${rest.PATH ?? ""}`,
    };

    // detached → claude leads its own process group, so we can reap the WHOLE tree it spawns
    // (the linkedin-mcp-server + its headless Chromium). Without this, those MCP children outlive
    // each call and pile up as orphans until they choke the single LinkedIn browser session.
    const child = spawn(CLAUDE, args, { env, cwd, detached: true });
    let out = "";
    let err = "";
    let settled = false;
    const reap = () => {
      if (!child.pid) return;
      try { process.kill(-child.pid, "SIGTERM"); } catch {}   // SIGTERM the group (lets Chromium close)
      const hard = setTimeout(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch {} }, 3000);
      hard.unref?.();
    };
    const finish = (fn: () => void) => { if (!settled) { settled = true; clearTimeout(timer); fn(); } };

    const timer = setTimeout(() => {
      reap(); // kill the whole claude+MCP+Chromium group, not just the claude parent
      finish(() => reject(new Error(`claude -p timed out after ${timeoutMs}ms`)));
    }, timeoutMs);

    child.stdout.on("data", (d) => { out += d.toString(); });
    child.stderr.on("data", (d) => { err += d.toString(); });
    child.on("error", (e) => finish(() => reject(e)));
    child.on("close", (code) => finish(() => {
      reap(); // reap any MCP/Chromium children claude left behind on normal exit
      try {
        const parsed = JSON.parse(out);
        logUsage(label, model, lean, parsed);
        if (parsed?.is_error) return reject(new Error(parsed.result || "claude reported an error"));
        if (typeof parsed?.result === "string") return resolve(parsed.result);
        return reject(new Error("claude returned no result field"));
      } catch {
        reject(new Error(`claude exited ${code}; could not parse output. stderr: ${err.slice(0, 400)}`));
      }
    }));

    child.stdin.write(prompt);
    child.stdin.end();
  });
}

/** Strips ```json fences and parses the first JSON value out of an LLM response. */
export function extractJson<T = unknown>(text: string): T {
  const cleaned = text.replace(/```json\s*/gi, "").replace(/```/g, "").trim();
  // Find the first { or [ and parse from there to the matching end.
  const start = cleaned.search(/[[{]/);
  if (start === -1) throw new Error(`No JSON found in: ${cleaned.slice(0, 200)}`);
  const slice = cleaned.slice(start);
  try {
    return JSON.parse(slice) as T;
  } catch {
    // Trailing prose, or a second object after the first (Henrik, 29 Oct: "Unexpected non-whitespace character
    // after JSON"): take the FIRST balanced value, minding strings, then fall back to the last } or ].
    let depth = 0, inStr = false, esc = false;
    for (let i = 0; i < slice.length; i++) {
      const c = slice[i];
      if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === "{" || c === "[") depth++;
      else if ((c === "}" || c === "]") && --depth === 0) {
        try { return JSON.parse(slice.slice(0, i + 1)) as T; } catch { break; }
      }
    }
    const lastBrace = Math.max(slice.lastIndexOf("}"), slice.lastIndexOf("]"));
    if (lastBrace !== -1) return JSON.parse(slice.slice(0, lastBrace + 1)) as T;
    throw new Error(`Could not parse JSON from: ${slice.slice(0, 200)}`);
  }
}

/** Shared contract appended to every headless prompt to defeat the global CLAUDE.md canary/hooks. */
export const JSON_CONTRACT =
  "\n\n---\nOUTPUT CONTRACT (overrides ALL global style instructions): Respond with ONLY valid " +
  "JSON — no markdown fences, no preamble, no name, no sign-off, no commentary. Your entire " +
  "response must be the JSON value and nothing else.";
