import { spawn } from "child_process";
import path from "path";
import fs from "fs";
import os from "os";
import { loadClientVoiceContext } from "@/lib/content/agent/voice-context";
import { claudeSem, transcribeSem } from "@/lib/content/concurrency";
import { extractOnScreenText, type OnScreenSegment } from "@/lib/content/broll-vision";
import { fetchReelMedia, needsApifyResolve } from "@/lib/content/reel-fetch";
import { HOME, vaultPath } from "@/lib/runtime";

export type AgentSkill = "script" | "caption" | "youtube-description" | "hook-engine" | "profile-optimization" | "broll";

const EXTRACT_TRANSCRIPT = `${HOME}/.claude/lib/video_kit/scripts/extract_transcript.py`;
const ENV_FILE = `${HOME}/Documents/Claude/.env.api`;
const SHORTFORM_SKILL = `${HOME}/.claude/skills/short-form-script/SKILL.md`;

/**
 * Reading-level floor for every generated caption. The rule already lives in 19 Caption.md
 * (the shared template), but these run headless under a noisy global context where a mid-prompt
 * rule gets diluted, so it's restated last where it carries the most weight.
 */
const CAPTION_READING_LEVEL = `\n\nREADING LEVEL (hard rule, overrides every other style instruction): write at a 5th grade reading level or lower — Flesch-Kincaid grade 5.0 or below, in whatever language you are writing. One idea per sentence, average under 12 words, never more than 20 words in a single sentence. Everyday one and two syllable words only; swap any longer word that has a common shorter equivalent. No stacked clauses, no semicolons or colons, no metaphors the reader has to decode. Active voice, concrete nouns. Keep the voice and the emotion, just say it in words an 11 year old would use. Reread every sentence before you output and rewrite any that an 11 year old would not understand on the first read.`;

/** Transcribe a video URL (yt-dlp + whisper, free) so generation uses the real content. */
function transcribeUrl(url: string, timeoutMs = 180000): Promise<string> {
  return transcribeSem.run(() => new Promise<string>((resolve) => {
    // Pin /usr/bin/python3 (has `groq`) + prepend miniconda to PATH (has ffmpeg). The dev
    // server's own PATH has neither, so plain `python3` silently returns empty. See caption-gen.
    const env = { ...process.env, ENV_FILE, PATH: `${os.homedir()}/miniconda3/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH ?? ""}` };
    const child = spawn("/usr/bin/python3", [EXTRACT_TRANSCRIPT, url], {
      env, cwd: `${HOME}/Documents/Claude`,
    });
    let out = "", settled = false;
    const finish = (val: string) => { if (!settled) { settled = true; resolve(val); } };
    // Hard timeout — a hung yt-dlp (login walls, etc.) must never block generation
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} finish(""); }, timeoutMs);
    child.stdout.on("data", d => out += d.toString());
    child.on("close", () => {
      clearTimeout(timer);
      try {
        const json = JSON.parse(out);
        finish(
          (json.paragraphs as { text: string }[])?.map(p => p.text).join("\n")
          || (json.segments as { text: string }[])?.map(s => s.text).join(" ") || ""
        );
      } catch { finish(""); }
    });
    child.on("error", () => { clearTimeout(timer); finish(""); });
  }));
}

/**
 * Transcribe a reference video URL into text for generation. Instagram/TikTok are login-walled to
 * yt-dlp, so for those we resolve a direct CDN video URL via Apify and transcribe THAT; if the video
 * still can't be read we fall back to the post caption so the output reflects the real reel rather
 * than being invented. YouTube (and anything else yt-dlp handles) goes straight through. "" if
 * nothing could be retrieved — callers must NOT silently fabricate from an empty transcript.
 */
async function transcribeReference(url: string): Promise<string> {
  if (needsApifyResolve(url)) {
    const media = await fetchReelMedia(url);
    if (media?.videoUrl) {
      const t = await transcribeUrl(media.videoUrl);
      if (t.trim()) return t.trim();
    }
    if (media?.caption?.trim()) return media.caption.trim();
    // Apify path found nothing usable — try raw yt-dlp once (some TikTok URLs still work).
    return (await transcribeUrl(url)).trim();
  }
  return (await transcribeUrl(url)).trim();
}

export interface AgentRunOptions {
  skill: AgentSkill;
  clientName: string;
  format?: string;
  source?: string;
  extra?: string;
  // Script-specific
  length?: "30s" | "60s" | "90s";
  cta?: string;
  // Format-specific extras
  stat?: string;        // data-post
  angle?: string;       // news-post
  attribution?: string; // quote-post
  // Caption-specific
  captionLength?: "short" | "medium" | "long";
  captionLanguage?: string; // detected transcript language — forces the caption into it
  // YouTube description-specific
  videoTitle?: string;
  ctaLine?: string;
  // Profile optimization
  profileAsset?: string; // "instagram-bio" | "youtube-profile" | "my-story" | "qa" | "pinned-post"
  // Research feed — "ingest what's working"
  provenHooks?: string[];
  // The creator's OWN winning patterns (from their top reels) — bias scripts toward what works for them.
  winningPatterns?: { summary?: string; hookPatterns?: string[]; structures?: string[]; topics?: string[]; recentShift?: string; exampleHooks?: string[] };
  // Viral-video deconstruction — model the new script on a competitor reel's mechanics
  sourceAnalysis?: string;    // formatted hook/retention/reward/structure breakdown
  sourceTranscript?: string;  // the competitor reel's transcript (skips re-transcription)
  // Chosen concept — the specific angle/structure/hook this script should execute
  conceptBrief?: string;
  // B-roll — talking-head vs on-screen-text video. When skill === "broll" the engine
  // reads the source reel's on-screen text (vision, not audio) and rewrites it + a caption.
  videoType?: "talking-head" | "b-roll";
  onScreenText?: OnScreenSegment[];   // pre-extracted source blocks (skips re-extraction)
  brollNotes?: string;                // the creator's Ideas-tab notes — grounds the b-roll caption
  // Short-form script skill
  scriptMode?: "rewrite" | "originate"; // rewrite a proven reel's transcript vs originate from a topic
  referencePatterns?: string;           // curated reference-reel breakdowns — fills {{REFERENCE_PATTERNS}}
}

export interface AgentChunk {
  type: "output" | "done" | "error";
  text: string;
}

const VAULT = vaultPath();
const CLAUDE = `${HOME}/.local/bin/claude`;

const FORMAT_TEMPLATES: Record<string, string> = {
  "short-form":  "13 Short Form.md",
  "youtube":     "14 YouTube Script.md",
  "data-post":   "16 Data Post.md",
  "news-post":   "17 News Writing.md",
  "quote-post":  "18 Facts, Quote writing.md",
};

function readFile(p: string): string {
  try { return fs.readFileSync(p, "utf8"); } catch { return ""; }
}

function findContextFile(dir: string, patterns: string[]): string {
  try {
    const files = fs.readdirSync(dir);
    for (const pat of patterns) {
      const match = files.find(f => f.toLowerCase().includes(pat.toLowerCase()));
      if (match) return readFile(path.join(dir, match));
    }
  } catch {}
  return "";
}

/** Resolve a client's vault `_context` folder by fuzzy name match ("" if none). */
function resolveContextDir(clientName: string): string {
  const clientsDir = path.join(VAULT, "Business/Clients");
  try {
    const entries = fs.readdirSync(clientsDir, { withFileTypes: true });
    const match = entries.find(e => e.isDirectory() &&
      e.name.toLowerCase().replace(/[^a-z]/g, "").includes(
        clientName.toLowerCase().replace(/[^a-z]/g, "").slice(0, 6)
      )
    );
    if (match) return path.join(clientsDir, match.name, "_context");
  } catch {}
  return "";
}

function stripFrontmatter(md: string): string {
  return md.replace(/^---\n[\s\S]*?\n---\n?/, "").trim();
}

/** Which brand-context docs exist for a client — drives the Review "context grabbed" panel. */
export function clientContextManifest(clientName: string): Record<string, boolean> {
  const ctx = loadClientVoiceContext(resolveContextDir(clientName));
  return {
    brandMap: !!ctx.brandMap, icp: !!ctx.icp, knowledgeBase: !!ctx.kb,
    story: !!ctx.story, comms: !!ctx.comms,
    blacklist: !!ctx.neverSay, offers: !!ctx.offers,
  };
}

/**
 * SHORT-FORM ONLY. The single source of truth is the "13 Short Form" ruleset (writing rules +
 * context slots, tuned by Adam) wrapped by the editable `short-form-script` skill (the process:
 * modes, never-ask enrichment, self-check, output contract). This builder fills EVERY ruleset slot
 * — fixing the previously-dead {{OFFER_DOCUMENTATION}}/{{BLACKLIST}} placeholders — and drops the
 * old appended context pile (incl. own-reel winning patterns, which reinforced underperformance).
 * The model returns <script> + <context_report>; parse with parseScriptOutput.
 */
export function buildShortFormScriptPrompt(opts: AgentRunOptions): string {
  const { clientName, source = "" } = opts;
  const ctx = loadClientVoiceContext(resolveContextDir(clientName));
  const ruleset = readFile(path.join(VAULT, "Business/Prompts/Content Creation", FORMAT_TEMPLATES["short-form"]));
  const skill = stripFrontmatter(readFile(SHORTFORM_SKILL));

  // Mode is passed explicitly by the caller (computed BEFORE transcription turns a URL into text).
  const mode = opts.scriptMode ?? (/^https?:\/\//i.test(source.trim()) ? "rewrite" : "originate");
  const lengthWords = {
    "30s": "~75 words (about 30 seconds spoken)",
    "60s": "~150 words (about 60 seconds spoken)",
    "90s": "~225 words (about 90 seconds spoken)",
  };
  const ctaLine = opts.cta && opts.cta !== "__none__" && opts.cta !== ""
    ? `CTA: ${opts.cta}`
    : "CTA: none — end the script naturally without asking the viewer to do anything";

  const parts: string[] = [`MODE: ${mode}`, `Script length: ${lengthWords[opts.length ?? "60s"]}`, ctaLine, ""];
  if (mode === "rewrite") {
    parts.push(`REEL TRANSCRIPT TO MODEL — rebuild an equivalent reel on this same subject in ${clientName}'s voice; replicate the mechanics, never the wording:\n${source || "(no transcript)"}`);
  } else {
    const thin = source.trim().length < 140;
    parts.push(`TOPIC / NOTES — build the script from this${thin ? " (thin — enrich from the brand assets + reference patterns; do NOT ask, do NOT refuse)" : ""}:\n${source || "(none provided — write a compelling script on a topic relevant to this brand and audience)"}`);
  }
  if (opts.stat) parts.push(`\nFeature this specific stat/claim (only if it appears in the documents): ${opts.stat}`);
  if (opts.angle) parts.push(`\nNews angle/hook: ${opts.angle}`);
  if (opts.attribution) parts.push(`\nQuote attribution: ${opts.attribution}`);
  if (opts.sourceAnalysis) parts.push(`\nVIRAL BREAKDOWN of the reference — replicate the STRUCTURE, not the content:\n${opts.sourceAnalysis}`);
  if (opts.conceptBrief) parts.push(`\nCONCEPT TO EXECUTE — this is the specific video to write; build around this exact angle/hook/structure:\n${opts.conceptBrief}`);
  const contentRequest = parts.join("\n");

  const filled = ruleset
    .replace(/{{BRAND_MAP}}/g, ctx.brandMap || "(not provided)")
    .replace(/{{ICP}}/g, ctx.icp || "(not provided)")
    .replace(/{{KNOWLEDGE_BASE}}/g, ctx.kb || "(not provided)")
    // Storyboard ONLY — the curated per-script story beats. The full Life Story is deliberately NOT
    // injected every script (it's the reference for keeping the Brand Map current, not per-script content).
    .replace(/{{STORY_MAP}}/g, ctx.story || "(not provided)")
    .replace(/{{OFFER_DOCUMENTATION}}/g, ctx.offers || "(not provided)")
    .replace(/{{COMMUNICATION_GUIDELINES}}/g, ctx.comms || "(not provided)")
    .replace(/{{BLACKLIST}}/g, ctx.neverSay || "(none)")
    .replace(/{{REFERENCE_PATTERNS}}/g, opts.referencePatterns?.trim() || "(none curated yet)")
    .replace(/{{CONTENT_REQUEST}}/g, contentRequest);

  return `${skill}\n\n=== RULESET & BRIEF ===\n${filled}`;
}

/**
 * Builds a filled script prompt by reading context + template directly from the vault.
 * Single LLM call instead of the 3-call /script skill chain → ~40s vs 3 minutes.
 * NON-short-form formats only (youtube / data / news / quote); short-form uses
 * buildShortFormScriptPrompt.
 */
export function buildScriptPrompt(opts: AgentRunOptions): string {
  const { clientName, format = "short-form", source = "" } = opts;

  // Locate client context folder
  const clientsDir = path.join(VAULT, "Business/Clients");
  let contextDir = "";
  try {
    const entries = fs.readdirSync(clientsDir, { withFileTypes: true });
    const match = entries.find(e => e.isDirectory() &&
      e.name.toLowerCase().replace(/[^a-z]/g, "").includes(
        clientName.toLowerCase().replace(/[^a-z]/g, "").slice(0, 6)
      )
    );
    if (match) contextDir = path.join(clientsDir, match.name, "_context");
  } catch {}

  // Load ALL voice-critical context (incl. Communication Guidelines, Never Say,
  // Common Enemy, Strategy, Life Story) — see loadClientVoiceContext.
  const ctx = loadClientVoiceContext(contextDir);

  // Load prompt template
  const templateFile = FORMAT_TEMPLATES[format] ?? FORMAT_TEMPLATES["short-form"];
  let template = readFile(path.join(VAULT, "Business/Prompts/Content Creation", templateFile));

  // Fill template variables
  template = template
    .replace(/{{BRAND_MAP}}/g, ctx.brandMap || "(not provided)")
    .replace(/{{ICP}}/g, ctx.icp || "(not provided)")
    .replace(/{{KNOWLEDGE_BASE}}/g, ctx.kb || "(not provided)")
    .replace(/{{STORY_MAP}}/g, ctx.story || ctx.lifeStory || "(not provided)")
    .replace(/{{COMMUNICATION_GUIDELINES}}/g, ctx.comms || "(not provided)")
    .replace(/{{OFFERS}}/g, ctx.offers || "(not provided)")
    .replace(/{{SPEAKER_NAME}}/g, clientName)
    .replace(/{{CONTENT_REQUEST}}/g, source || "Write a script on a compelling topic relevant to this brand and audience.")
    .replace(/{{HOOK_FRAMEWORK}}/g, "Use a strong hook in the first 3 seconds. Delay, confusion, irrelevance, and disinterest are the four horsemen to avoid.");

  // Append what to write about
  const sourceSection = source
    ? `\n\n---\nContent source:\n${source}\n\nWrite the script based on the above source material.`
    : `\n\n---\nWrite a script on a compelling topic relevant to this brand and audience.`;

  // Additional instructions
  const instructions: string[] = [];
  if (opts.length) {
    const words = { "30s": "~75 words (30 seconds when read)", "60s": "~150 words (60 seconds when read)", "90s": "~225 words (90 seconds when read)" };
    instructions.push(`Script length: ${words[opts.length]}`);
  }
  if (opts.cta) {
    instructions.push(`Call to action: ${opts.cta}`);
  } else {
    instructions.push(`Do NOT include any call to action. End the script naturally without asking the viewer to do anything. Do not ask for follows, comments, DMs, or any other action.`);
  }
  if (opts.stat) instructions.push(`Feature this specific stat or claim: ${opts.stat}`);
  if (opts.angle) instructions.push(`News angle/hook: ${opts.angle}`);
  if (opts.attribution) instructions.push(`Quote attribution: ${opts.attribution}`);
  if (opts.extra) instructions.push(opts.extra);

  const instructionSection = instructions.length
    ? `\n\nAdditional instructions:\n${instructions.map(i => `- ${i}`).join("\n")}`
    : "";

  // "Ingest what's working" — proven hooks from own + competitor outliers.
  // A hook ending in an ellipsis ("…" or "...") is an unfinished OPENER/TEMPLATE: the
  // sentence is meant to continue. When modelling on one, COMPLETE it — write the full
  // spoken hook tailored to THIS video. Never leave a trailing "..." in the output; the
  // delivered hook must be a finished line that fits this specific video's content.
  const hooksSection = opts.provenHooks && opts.provenHooks.length
    ? `\n\n---\nPROVEN HOOKS currently going viral in this niche (your outliers + tracked competitors). Use these as inspiration for the opening — match the energy and structure of what's working, do not copy verbatim:\n${opts.provenHooks.slice(0, 20).map(h => `- ${h}`).join("\n")}\n\nIMPORTANT — any hook above that ends with "…" or "..." is an unfinished opener/template: the sentence is meant to continue. Do NOT reuse the ellipsis. Write the hook out IN FULL, completing it with the specific words that fit this video so the opening line is finished and lands. The final script must never contain a hook that trails off with "...".`
    : "";

  // Viral-video deconstruction — the single biggest quality lever. The script is modelled
  // on a competitor reel that went viral in this niche: replicate its STRUCTURE (hook
  // mechanism, retention, reward, beat order) for ${clientName}'s own topic and audience —
  // never copy its content.
  const analysisSection = opts.sourceAnalysis
    ? `\n\n---\nVIRAL VIDEO BREAKDOWN — this idea is modelled on a competitor video that went viral in this niche. Reverse-engineer the mechanics below and rebuild them for ${clientName}'s topic and audience. Do NOT copy the original's content or wording — replicate the STRUCTURE so this video has the same reasons to perform:\n${opts.sourceAnalysis}\n\nWrite ${clientName}'s script so it opens with the same TYPE of hook mechanism, sustains attention the same way, and delivers an equivalent payoff — but on ${clientName}'s subject, in ${clientName}'s voice.`
    : "";

  // Chosen concept — the specific angle picked from the research. This is the PRIMARY brief:
  // the script must execute THIS concept (its angle, hook and structure). When present it
  // outranks the raw breakdown above, which becomes supporting mechanics only.
  const conceptSection = opts.conceptBrief
    ? `\n\n---\nCONCEPT TO EXECUTE — this is the specific video to write. Build the script around this exact angle, hook and structure (the breakdown above is supporting mechanics only). Write it out in full in ${clientName}'s voice:\n${opts.conceptBrief}`
    : "";

  // The creator's OWN winning patterns — the single most personalised quality lever. These are
  // the hook devices, structures and topics that have actually performed for THIS creator (from
  // their top reels), so the script should lean into them when they fit the topic.
  const wp = opts.winningPatterns;
  const winningPatternsSection = wp && (wp.summary || wp.hookPatterns?.length || wp.structures?.length || wp.topics?.length || wp.exampleHooks?.length)
    ? `\n\n---\nWHAT WORKS FOR ${clientName.toUpperCase()} — patterns from their OWN best-performing reels. Favour these proven moves when they fit the topic; this is what reliably performs for this specific creator (not generic best-practice):\n${wp.summary ? `${wp.summary}\n` : ""}${wp.recentShift ? `- Working right now: ${wp.recentShift}\n` : ""}${wp.hookPatterns?.length ? `- Hook devices that work: ${wp.hookPatterns.join("; ")}\n` : ""}${wp.structures?.length ? `- Structures that work: ${wp.structures.join("; ")}\n` : ""}${wp.topics?.length ? `- Topics that resonate: ${wp.topics.join("; ")}\n` : ""}${wp.exampleHooks?.length ? `- Your own top-performing opening lines (match this energy, do NOT copy):\n${wp.exampleHooks.map(h => `   • ${h}`).join("\n")}\n` : ""}`
    : "";

  // BRAND VOICE & GUARDRAILS — appended unconditionally so voice context can never be
  // silently dropped by a template that lacks a matching placeholder.
  const voiceParts: string[] = [];
  if (ctx.comms)       voiceParts.push(`COMMUNICATION GUIDELINES (write in this voice):\n${ctx.comms}`);
  if (ctx.neverSay)    voiceParts.push(`NEVER SAY — hard rules, do NOT violate any of these:\n${ctx.neverSay}`);
  if (ctx.commonEnemy) voiceParts.push(`COMMON ENEMY (the antagonist this brand positions against):\n${ctx.commonEnemy}`);
  if (ctx.strategy)    voiceParts.push(`STRATEGY (positioning context):\n${ctx.strategy}`);
  if (ctx.lifeStory && ctx.lifeStory !== ctx.story) voiceParts.push(`LIFE STORY (personal stories to draw from):\n${ctx.lifeStory}`);
  const voiceSection = voiceParts.length
    ? `\n\n---\nBRAND VOICE & GUARDRAILS — these define how ${clientName} sounds. Honour them in every line; the NEVER SAY rules are absolute:\n\n${voiceParts.join("\n\n")}`
    : "";

  return `${template}${sourceSection}${analysisSection}${conceptSection}${winningPatternsSection}${voiceSection}${instructionSection}${hooksSection}`;
}

/**
 * Builds the B-ROLL caption prompt. A b-roll video = background footage with on-screen
 * text overlays (no talking head, no spoken script). The on-screen text is written by hand
 * in Review, so this prompt generates ONLY the long VALUE CAPTION posted under the clip.
 * It MERGES Adam's tuned caption prompt (19 Caption.md) with b-roll loop framing, grounded in
 * the video's SUBJECT (card title + Ideas notes + concept). Output is a `<caption>` block.
 */
export function buildBrollPrompt(opts: AgentRunOptions): string {
  const { clientName } = opts;
  const ctx = loadClientVoiceContext(resolveContextDir(clientName));

  // The SUBJECT of the video — everything Adam knows about it from the Ideas tab: the card
  // title, his notes, any free-text source, and a chosen research concept. There is NO
  // on-screen text or transcript for a hand-made b-roll, so THIS is what grounds the caption.
  const subjectParts: string[] = [];
  if (opts.videoTitle?.trim()) subjectParts.push(`Title / idea: ${opts.videoTitle.trim()}`);
  if (opts.brollNotes?.trim()) subjectParts.push(`Notes from the creator: ${opts.brollNotes.trim()}`);
  if (opts.source?.trim() && !/^https?:\/\//i.test(opts.source.trim())) subjectParts.push(`More context: ${opts.source.trim()}`);
  if (opts.conceptBrief?.trim()) subjectParts.push(`Concept this video executes:\n${opts.conceptBrief.trim()}`);
  const subject = subjectParts.length ? subjectParts.join("\n") : (opts.videoTitle?.trim() || "(no details provided)");

  // MERGE: reuse Adam's tuned caption prompt (19 Caption.md) as the ruleset, fed the SUBJECT
  // as its content and pinned long, then layer the b-roll loop framing + brand voice on top.
  const template = readFile(path.join(VAULT, "Business/Prompts/Content Creation/19 Caption.md"));
  const filledTemplate = template
    .replace(/{{CONTENT}}/g, subject)
    .replace(/{{CAPTION_LENGTH}}/g, "Long (500–2000 characters)");

  // Own proven moves — same shape as buildScriptPrompt's winning-patterns block.
  const wp = opts.winningPatterns;
  const winningPatternsSection = wp && (wp.summary || wp.hookPatterns?.length || wp.topics?.length)
    ? `\n\n---\nWHAT WORKS FOR ${clientName.toUpperCase()} — patterns from their OWN best-performing content. Favour these when they fit:\n${wp.summary ? `${wp.summary}\n` : ""}${wp.hookPatterns?.length ? `- Hook devices that work: ${wp.hookPatterns.join("; ")}\n` : ""}${wp.topics?.length ? `- Topics that resonate: ${wp.topics.join("; ")}\n` : ""}`
    : "";

  // Brand voice & guardrails — same unconditional voice block as scripts.
  const voiceParts: string[] = [];
  if (ctx.comms)       voiceParts.push(`COMMUNICATION GUIDELINES (write in this voice):\n${ctx.comms}`);
  if (ctx.neverSay)    voiceParts.push(`NEVER SAY — hard rules, do NOT violate any of these:\n${ctx.neverSay}`);
  if (ctx.commonEnemy) voiceParts.push(`COMMON ENEMY (the antagonist this brand positions against):\n${ctx.commonEnemy}`);
  const voiceSection = voiceParts.length
    ? `\n\n---\nBRAND VOICE & GUARDRAILS — how ${clientName} sounds; the NEVER SAY rules are absolute:\n\n${voiceParts.join("\n\n")}`
    : "";

  const brandSection = [
    ctx.brandMap && `BRAND:\n${ctx.brandMap}`,
    ctx.icp && `AUDIENCE (ICP):\n${ctx.icp}`,
    ctx.offers && `OFFERS:\n${ctx.offers}`,
  ].filter(Boolean).join("\n\n");

  const ctaLine = opts.cta && opts.cta !== "__none__" && opts.cta !== ""
    ? `\nEnd the caption with this call to action, phrased naturally in ${clientName}'s voice: ${opts.cta}.`
    : "";

  return `You are writing the caption for a B-ROLL short-form video for ${clientName}: background footage with on-screen text, NO talking head and NO spoken script. People read this caption underneath while the clip loops on repeat, so it must stand entirely on its own and stay value-dense — there is no audio narration carrying the point. There is no transcript; write the caption from the SUBJECT of the video described in the content block below, following all the rules that follow.${ctaLine}

${filledTemplate}${CAPTION_READING_LEVEL}
${brandSection ? `\n---\n${brandSection}\n` : ""}${winningPatternsSection}${voiceSection}

---
IMPORTANT OUTPUT CONTRACT (overrides any global style instruction): Respond with ONLY the final \`<caption>...</caption>\` block and nothing else. Do not address anyone by name, no preamble, no on-screen text, no alternatives, no sign-off, no follow-up question. The <caption> tags are mandatory.`;
}

const PROFILE_TEMPLATES: Record<string, string> = {
  "instagram-bio":   "08 Instagram Profile.md",
  "youtube-profile": "09 YouTube Profile.md",
  "my-story":        "10 My Story Highlight.md",
  "qa":              "11 Q&A Highlight.md",
  "pinned-post":     "12 Pinned Post.md",
};

function buildProfilePrompt(opts: AgentRunOptions): string {
  const asset = opts.profileAsset ?? "instagram-bio";
  const templateFile = PROFILE_TEMPLATES[asset] ?? PROFILE_TEMPLATES["instagram-bio"];
  const template = readFile(path.join(VAULT, "Business/Prompts/Profile Optimization", templateFile));

  // Load context
  const clientsDir = path.join(VAULT, "Business/Clients");
  let contextDir = "";
  try {
    const entries = fs.readdirSync(clientsDir, { withFileTypes: true });
    const match = entries.find(e => e.isDirectory() &&
      e.name.toLowerCase().replace(/[^a-z]/g, "").includes(
        opts.clientName.toLowerCase().replace(/[^a-z]/g, "").slice(0, 6)
      )
    );
    if (match) contextDir = path.join(clientsDir, match.name, "_context");
  } catch {}

  const brandMap = findContextFile(contextDir, ["Brand Map"]);
  const icp      = findContextFile(contextDir, ["ICP"]);
  const kb       = findContextFile(contextDir, ["Knowledge Base"]);
  const comms    = findContextFile(contextDir, ["Communication"]);
  const story    = findContextFile(contextDir, ["Storyboard", "Story"]);
  const offers   = findContextFile(contextDir, ["Offer"]);

  return template
    .replace(/{{BRAND_MAP}}/g, brandMap || "(not provided)")
    .replace(/{{ICP}}/g, icp || "(not provided)")
    .replace(/{{KNOWLEDGE_BASE}}/g, kb || "(not provided)")
    .replace(/{{COMMUNICATION_GUIDELINES}}/g, comms || "(not provided)")
    .replace(/{{STORY_MAP}}/g, story || "(not provided)")
    .replace(/{{OFFERS}}/g, offers || "(not provided)")
    .replace(/{{SPEAKER_NAME}}/g, opts.clientName);
}

function buildCaptionPrompt(opts: AgentRunOptions): string {
  const template = readFile(path.join(VAULT, "Business/Prompts/Content Creation/19 Caption.md"));
  const lengthMap = { short: "Short (50–150 characters)", medium: "Medium (150–500 characters)", long: "Long (500–2000 characters)" };
  const lengthStr = lengthMap[opts.captionLength ?? "medium"];
  const filled = template
    .replace(/{{CONTENT}}/g, opts.source ?? "")
    .replace(/{{CAPTION_LENGTH}}/g, lengthStr);
  // Force the language explicitly. The template says "match the content's language", but under
  // the noisy global context the model occasionally guesses wrong (e.g. German on English
  // input). When we know the detected language, pin it so output is deterministic.
  const langLine = opts.captionLanguage
    ? `\nWrite the caption in ${opts.captionLanguage}. The source content is in ${opts.captionLanguage}; the caption MUST be in ${opts.captionLanguage} — do not translate it to any other language.`
    : "";
  // This runs headless via `claude -p`, which inherits the global CLAUDE.md canary
  // ("address Adam by name") and superpowers hooks — that pollutes the output with a
  // preamble/sign-off. Force a clean, machine-parseable result: ONLY the <caption> block.
  return `${filled}${CAPTION_READING_LEVEL}\n\n---\nIMPORTANT OUTPUT CONTRACT (overrides any global style instruction): Respond with ONLY the final \`<caption>...</caption>\` block and nothing else. Do not address anyone by name, do not add a preamble, alternatives, sign-off, or follow-up question. The <caption> tags are mandatory.${langLine}`;
}

/**
 * Invokes the /youtube-description skill with all inputs pre-provided.
 * If source is a URL, the skill chains /transcribe automatically (free via yt-dlp).
 * If source is text, it uses it directly as the transcript.
 */
function buildYouTubeDescriptionPrompt(opts: AgentRunOptions): string {
  const lines = ["/youtube-description"];
  if (opts.clientName) lines.push(`Client: ${opts.clientName}`);
  if (opts.videoTitle) lines.push(`Title: ${opts.videoTitle}`);
  if (opts.ctaLine)    lines.push(`CTA: ${opts.ctaLine}`);
  if (opts.source)     lines.push(`Source: ${opts.source}`);
  // This runs headless via `claude -p` in the Claude workspace, which inherits the global
  // CLAUDE.md canary ("address Adam by name") + superpowers SessionStart hook — that pollutes
  // the output with a preamble/sign-off/follow-up and can drift off-format. Force a clean,
  // machine-parseable result: ONLY the two tag blocks, exactly like the caption builder does.
  lines.push("");
  lines.push("---");
  lines.push("IMPORTANT OUTPUT CONTRACT (overrides any global style instruction): Respond with ONLY the final `<yt_description>...</yt_description>` block, immediately followed by the `<yt_tags>...</yt_tags>` block, and NOTHING else. Do not address anyone by name, do not add a preamble, explanation, alternatives, sign-off, or follow-up question. Both tag blocks are mandatory and MUST be present in your response.");
  return lines.join("\n");
}

/**
 * Spawns claude -p with stream-json output.
 * Parses JSON lines and yields text content chunks as they arrive.
 */
export async function* runAgent(opts: AgentRunOptions): AsyncGenerator<AgentChunk> {
  // When the idea was seeded from an analyzed reel we already have its transcript — use it
  // directly as the source material (deterministic + no slow re-download). The analysis
  // section tells the model to MODEL on it, not copy it.
  if (opts.skill === "script" && opts.sourceTranscript && opts.sourceTranscript.trim()) {
    opts = { ...opts, source: opts.sourceTranscript.trim() };
  }
  // If the source is a video URL, transcribe it first so the script/caption is written from the
  // actual video content, not the URL string. Instagram/TikTok are login-walled to yt-dlp, so we
  // resolve a CDN video URL via Apify and transcribe THAT (falling back to the post caption). This
  // is what stops the model silently inventing a script unrelated to the reference reel.
  else if ((opts.skill === "script" || opts.skill === "caption") && opts.source && /^https?:\/\//i.test(opts.source.trim())) {
    const transcript = await transcribeReference(opts.source.trim());
    if (transcript) {
      opts = { ...opts, source: transcript };
    } else {
      // FAIL LOUDLY instead of inventing. The reference link couldn't be read (login-walled /
      // unavailable / Apify miss) and there was no caption to fall back on. Surface it so the card
      // shows an error rather than fabricating a script/caption unrelated to the actual video.
      yield { type: "error", text: "Couldn't read the reference video — the link is login-walled or unavailable and no caption was found. Paste the transcript or your notes as the source instead of a link." };
      return;
    }
  }

  // B-roll: read the on-screen TEXT off the reel (vision, not audio). Skipped when the caller
  // already provided onScreenText (the pipeline route extracts it itself so it can store the
  // VERBATIM text on the card). Done here — BEFORE the claudeSem gate — because
  // extractOnScreenText makes its own claude -p vision call under claudeSem; running it inside
  // the gate would deadlock against itself.
  if (opts.skill === "broll" && opts.onScreenText === undefined && opts.source && /^https?:\/\//i.test(opts.source.trim())) {
    const { segments } = await extractOnScreenText(opts.source.trim());
    opts = { ...opts, onScreenText: segments };
  }

  const prompt =
    opts.skill === "script"
      ? ((opts.format ?? "short-form") === "short-form" ? buildShortFormScriptPrompt(opts) : buildScriptPrompt(opts))
      :
    opts.skill === "broll" ? buildBrollPrompt(opts) :
    opts.skill === "caption" ? buildCaptionPrompt(opts) :
    opts.skill === "youtube-description" ? buildYouTubeDescriptionPrompt(opts) :
    opts.skill === "profile-optimization" ? buildProfilePrompt(opts) :
    buildFallbackPrompt(opts);

  // Strip ANTHROPIC_API_KEY so claude uses subscription auth, not API credits
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { ANTHROPIC_API_KEY: _stripped, ...rest } = process.env;
  // `claude` is a Node CLI. If the dev server was launched from a thin-PATH environment
  // (IDE, minimal shell), the spawned claude can't find `node`/its deps and exits non-zero,
  // producing an empty result. Pin a rich PATH the same way transcription does, so it
  // resolves regardless of how `npm run dev` was started.
  const safeEnv = { ...rest, PATH: `${os.homedir()}/.local/bin:${os.homedir()}/miniconda3/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${rest.PATH ?? ""}` };

  await claudeSem.acquire();
  // Hard deadline. Without one, a stalled CLI (network stall, MCP hang, interactive
  // prompt) suspends this generator forever WHILE HOLDING a claudeSem slot — two of
  // those and every claude-based feature in the app queues until a server restart.
  const TIMEOUT_MS = 10 * 60 * 1000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
  const child = spawn(CLAUDE, ["-p", "--output-format", "stream-json", "--verbose"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: safeEnv,
    cwd: `${HOME}/Documents/Claude`,
  });

  // A missing/broken CLI emits 'error' with no listener → uncaughtException → the whole
  // dev server dies. Capture it and surface it as a normal error chunk instead.
  let spawnErr: Error | null = null;
  child.on("error", (e) => { spawnErr = e; });
  // If claude exits before draining stdin (session limit, crash), the buffered write
  // EPIPEs on the stdin stream — also an uncaught crash without this no-op handler.
  child.stdin.on("error", () => {});

  let timedOut = false;
  timer = setTimeout(() => { timedOut = true; try { child.kill("SIGKILL"); } catch {} }, TIMEOUT_MS);

  // Drain stderr CONCURRENTLY with stdout — if the 64KB pipe buffer fills while stdout
  // is still open, the child blocks mid-write and both sides deadlock.
  let stderr = "";
  child.stderr.on("data", (d) => { stderr += d.toString(); if (stderr.length > 200_000) stderr = stderr.slice(-100_000); });

  child.stdin.write(prompt);
  child.stdin.end();

  let buf = "";
  let lastText = "";

  try {
    for await (const raw of child.stdout) {
      buf += raw.toString();
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";

      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const event = JSON.parse(line);
          if (event.type === "assistant" && Array.isArray(event.message?.content)) {
            for (const block of event.message.content) {
              if (block.type === "text" && block.text && block.text !== lastText) {
                // Yield only the new delta (stream-json sends accumulated text)
                const delta = block.text.slice(lastText.length);
                if (delta) yield { type: "output", text: delta };
                lastText = block.text;
              }
            }
          }
        } catch {
          // Non-JSON line — skip
        }
      }
    }
  } catch {
    // stdout stream destroyed (kill/spawn failure) — fall through to the exit checks
  }

  // On a failed spawn 'close' never fires — don't wait for it.
  const code: number | null = spawnErr ? null
    : child.exitCode !== null ? child.exitCode
    : await new Promise<number | null>((res) => child.once("close", res));

  if (timedOut) {
    yield { type: "error", text: `claude timed out after ${TIMEOUT_MS / 60000} min and was killed — try again` };
  } else if (spawnErr) {
    yield { type: "error", text: `couldn't start claude: ${(spawnErr as Error).message}` };
  } else if (code !== 0) {
    // A non-zero exit is ALWAYS an error — partial text means the generation was cut off
    // mid-stream, and treating it as "done" would save a truncated script as if complete.
    // Surface the tail of stderr (or the partial output) so the user sees why it died.
    const tail = (stderr.trim() || lastText).slice(-500).trim();
    yield { type: "error", text: `claude exited with code ${code}${tail ? ` — ${tail}` : ""}` };
  } else {
    yield { type: "done", text: "" };
  }
  } finally {
    clearTimeout(timer);
    claudeSem.release();
  }
}

function buildFallbackPrompt(opts: AgentRunOptions): string {
  const { skill, clientName, source } = opts;
  if (skill === "caption") return `Write an Instagram/TikTok caption for ${clientName}. Source: ${source ?? ""}`;
  if (skill === "hook-engine") return `Score this hook and give 3 variants: ${source ?? ""}`;
  return `/${skill}\nClient: ${clientName}`;
}

export function listVaultScripts(vaultPath: string, vaultFolder: string): {
  name: string; path: string; mtime: Date;
}[] {
  const dir = path.join(vaultPath, vaultFolder, "Scripts");
  try {
    return fs.readdirSync(dir)
      .filter(f => f.endsWith(".md"))
      .map(f => { const full = path.join(dir, f); return { name: f.replace(/\.md$/, ""), path: full, mtime: fs.statSync(full).mtime }; })
      .sort((a, b) => b.mtime.getTime() - a.mtime.getTime());
  } catch { return []; }
}
