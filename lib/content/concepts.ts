import { spawn } from "child_process";
import os from "os";
import { loadClientContext, contextToPromptBlock } from "@/lib/content/client-context";
import { loadRankedSavedHooks } from "@/lib/content/hooks-llm";
import type { VideoAnalysis } from "@/lib/content/research-analysis";
import { HOME } from "@/lib/runtime";

const CLAUDE = `${HOME}/.local/bin/claude`;

/** A ready-to-make video idea, decoupled from any single source transcript. */
export interface Concept {
  title: string;     // short label for the idea
  angle: string;     // the specific take / what makes it worth watching
  hook: string;      // suggested spoken opening line
  structure: string; // beat-by-beat skeleton (Hook → … → Takeaway)
  why: string;       // why it should perform for this audience
}

export interface GenerateConceptsInput {
  accountId: string;
  clientName: string;
  count?: number;
  // Reel mode — model concepts on a deconstructed viral video.
  analysis?: VideoAnalysis | null;
  transcript?: string | null;
  // Topic mode — no reel, just a subject/text to spin into concepts.
  topic?: string;
}

function analysisToText(a: VideoAnalysis): string {
  const rows: [string, string | undefined][] = [
    ["Hook", a.hook],
    ["Why the hook works", a.hookMechanism],
    ["Retention mechanism", a.retention],
    ["Reward / payoff", a.reward],
    ["Script structure", a.scriptStructure],
    ["Transferable concept", a.concept],
  ];
  return rows.filter(([, v]) => v && v.trim()).map(([k, v]) => `${k}: ${v}`).join("\n");
}

/**
 * Generates N ready-to-make video concepts ($0 via the claude -p subscription bridge).
 * Reel mode: concepts replicate the source video's MECHANICS for this client's brand.
 * Topic mode: concepts are built from the topic + the client's brand context.
 * Both are strengthened by the client's proven hooks. Returns [] on any failure.
 */
export async function generateConcepts(input: GenerateConceptsInput): Promise<Concept[]> {
  const count = input.count ?? 3;
  const ctx = contextToPromptBlock(loadClientContext(input.clientName));

  // Proven hooks for fit — best-effort, never blocks generation.
  const hookSeed = input.analysis?.hook || input.topic || input.transcript?.slice(0, 200) || input.clientName;
  let provenHooks: string[] = [];
  try { provenHooks = await loadRankedSavedHooks(input.accountId, input.clientName, hookSeed); } catch {}

  const sourceBlock = input.analysis
    ? `VIRAL VIDEO BREAKDOWN — model the concepts on the MECHANICS below (not the topic). Rebuild what makes it work for ${input.clientName}'s brand and audience:\n${analysisToText(input.analysis)}${input.transcript ? `\n\nORIGINAL TRANSCRIPT (for reference only, do NOT copy):\n${input.transcript.slice(0, 4000)}` : ""}`
    : `TOPIC to turn into ${count} talking-head video concepts:\n${input.topic || "(a compelling topic relevant to this brand and audience)"}`;

  const hooksBlock = provenHooks.length
    ? `\n\nPROVEN HOOKS currently working for this brand/niche — match their energy when writing each concept's hook (do not copy verbatim):\n${provenHooks.slice(0, 12).map(h => `- ${h}`).join("\n")}`
    : "";

  const prompt = `You are a short-form video strategist for ${input.clientName}. Produce ${count} DISTINCT, ready-to-make talking-head video concepts. Each must be a different angle — not three rewrites of the same idea.

Use the client's brand context to make every concept on-brand, audience-relevant, and in their voice:
${ctx}

${sourceBlock}${hooksBlock}

Return ONLY a JSON array of exactly ${count} objects (no preamble, no markdown fence, no sign-off, do not address anyone). Each object has exactly these string fields:
- "title": a short label for the idea (max 8 words).
- "angle": the specific take — what makes THIS video worth watching, 1-2 sentences.
- "hook": a strong spoken opening line, written out in full (never trailing off with "...").
- "structure": the beat-by-beat skeleton in one line (e.g. Hook → Problem → Reframe → Proof → Takeaway).
- "why": why this should perform for ${input.clientName}'s audience, 1 sentence.`;

  return new Promise((resolve) => {
    const { ANTHROPIC_API_KEY: _s, ...rest } = process.env;
    const env = { ...rest, PATH: `${os.homedir()}/.local/bin:${os.homedir()}/miniconda3/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${rest.PATH ?? ""}` };
    const child = spawn(CLAUDE, ["-p"], { stdio: ["pipe", "pipe", "pipe"], env, cwd: `${HOME}/Documents/Claude` });
    child.stdin.write(prompt); child.stdin.end();
    let out = "";
    let done = false;
    const finish = (v: Concept[]) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} finish([]); }, 120_000);
    child.stdout.on("data", d => out += d.toString());
    child.on("close", () => {
      try {
        const match = out.match(/\[[\s\S]*\]/);
        if (!match) return finish([]);
        const arr = JSON.parse(match[0]) as Partial<Concept>[];
        finish(arr.filter(Boolean).slice(0, count).map(c => ({
          title: (c.title || "Untitled concept").trim(),
          angle: (c.angle || "").trim(),
          hook: (c.hook || "").trim(),
          structure: (c.structure || "").trim(),
          why: (c.why || "").trim(),
        })));
      } catch { finish([]); }
    });
    child.on("error", () => finish([]));
  });
}
