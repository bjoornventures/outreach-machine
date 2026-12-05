// Brand asset generation from a submitted questionnaire: transcribe the voice answers, read the
// uploads, run the seven asset prompts + the concept on `claude -p`, write them into the vault and
// build the Google Doc blueprint. Worker-only (Whisper, the subscription, the vault).
//
// Two callers: the generate route streams the events to the button on the Mac, and the worker's
// queue (lib/worker/onboarding-jobs.ts) runs it for a press on the hosted hub.
import { getSubmission } from "@/lib/onboarding-db";
import {
  buildAccuracyPrompt, buildBrandMapPrompt, buildStoryboardPrompt, buildICPPrompt,
  buildCommsGuidelinesPrompt, buildOfferDocPrompt, buildKnowledgeBasePrompt, buildSalesReadoutPrompt,
  buildConceptPrompt, type PromptContext, type ConceptAssetBundle,
} from "@/lib/onboarding/prompts";
import { getMaterialUploads, updateSubmissionStatus, type Submission } from "@/lib/onboarding-db";
import { generateTemplatedBlueprint, getBlueprintTemplateId } from "@/lib/onboarding/blueprint";
import { startRun, finishRun } from "@/lib/onboarding-runs";
import { bjoornDb as supabaseAdmin, db } from "@/lib/db";
import { todosOnAssetsReady } from "@/lib/path-todos";
import { createDocument, updateDocument, type DocumentKind } from "@/lib/documents";
import { SECTIONS, localize, isRecordingKey, sectionsFor, asQuestionSet, RECORDING_KEY_PREFIX, type QuestionSet } from "@/lib/onboarding/questions";
import { spawn, execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { workspaceEnv } from "@/lib/workspace-secrets";
import { HOME, vaultPath } from "@/lib/runtime";

const CLAUDE = `${HOME}/.local/bin/claude`;
const EXTRACT_TRANSCRIPT = `${HOME}/.claude/lib/video_kit/scripts/extract_transcript.py`;
// LEGACY path, still passed for an older checkout that has the file. The keys themselves now
// come from the Keychain via workspaceEnv() below — see lib/workspace-secrets.ts.
const ENV_FILE = `${HOME}/Documents/Claude/.env.api`;
const VAULT = vaultPath();

type Lang = "sv" | "en";
type Answer = { type: string; text?: string; file_url?: string; transcript?: string };

// qid → question text, flattened from the question sections
function questionMap(lang: Lang): Record<string, string> {
  const m: Record<string, string> = {};
  for (const section of SECTIONS) {
    for (const q of section.questions) m[q.id] = localize(q.text, lang);
  }
  return m;
}

// Fetch a stored file into a Buffer. Handles both http(s) URLs (legacy/external)
// and private Supabase storage paths ("bucket/path…") via the service key.
async function downloadRef(ref: string): Promise<{ buf: Buffer; ext: string } | null> {
  try {
    if (/^https?:\/\//i.test(ref)) {
      const res = await fetch(ref); if (!res.ok) return null;
      return { buf: Buffer.from(await res.arrayBuffer()), ext: path.extname(new URL(ref).pathname) || ".bin" };
    }
    // Supabase storage path: "bucket/dir/file.ext"
    const clean = ref.replace(/^supabase:\/\//, "");
    const slash = clean.indexOf("/");
    const bucket = clean.slice(0, slash);
    const key = clean.slice(slash + 1);
    const { data, error } = await supabaseAdmin.storage.from(bucket).download(key);
    if (error || !data) return null;
    return { buf: Buffer.from(await data.arrayBuffer()), ext: path.extname(key) || ".bin" };
  } catch { return null; }
}

// Transcribe one audio file locally (download → Whisper). Free/near-free, no Claude credits.
// `lang` ("sv" | "en") is forwarded to Whisper so Swedish audio isn't decoded as English.
async function transcribeAudioUrl(url: string, lang: Lang): Promise<string> {
  let tmp = "";
  try {
    const dl = await downloadRef(url);
    if (!dl) return "";
    const buf = dl.buf;
    const ext = dl.ext || ".webm";
    tmp = path.join(os.tmpdir(), `onb-${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`);
    fs.writeFileSync(tmp, buf);
    const out = await new Promise<string>((resolve) => {
      const child = spawn("python3", [EXTRACT_TRANSCRIPT, tmp, "--language", lang], { env: { ...process.env, ...workspaceEnv(), ENV_FILE }, cwd: `${HOME}/Documents/Claude` });
      let o = ""; child.stdout.on("data", d => o += d.toString());
      child.on("close", () => resolve(o)); child.on("error", () => resolve(""));
    });
    try {
      const j = JSON.parse(out);
      return (j.paragraphs as { text: string }[])?.map(p => p.text).join("\n")
        || (j.segments as { text: string }[])?.map(s => s.text).join(" ") || "";
    } catch { return ""; }
  } catch { return ""; } finally { if (tmp) try { fs.unlinkSync(tmp); } catch {} }
}

// Text out of an uploaded PDF / text file, so a guideline doc feeds the prompts, not just its name.
// The whole document: a client's own guide is most of what goes into their Knowledge Base (Emil's
// 67-page Hybrid Blueprint is 83k characters; the old 30-page / 15k cut kept a fifth of it).
// pdftotext when the Mac has it (the launchd PATH may lack Homebrew); never fatal.
async function documentText(ref: string, name: string): Promise<string> {
  if (!/\.(pdf|txt|md)$/i.test(name)) return "";
  const dl = await downloadRef(ref);
  if (!dl) return "";
  if (/\.(txt|md)$/i.test(name)) return dl.buf.toString("utf8").slice(0, 40000);
  const tmp = path.join(os.tmpdir(), `onb-doc-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
  try {
    fs.writeFileSync(tmp, dl.buf);
    for (const bin of ["pdftotext", "/opt/homebrew/bin/pdftotext", "/usr/local/bin/pdftotext"]) {
      try { return execFileSync(bin, [tmp, "-"], { encoding: "utf8", timeout: 60_000, maxBuffer: 32 * 1024 * 1024 }).replace(/\n{3,}/g, "\n\n").trim().slice(0, 120000); } catch { /* next */ }
    }
    return "";
  } finally { try { fs.unlinkSync(tmp); } catch {} }
}

/** The same person's other-language submissions of the same questionnaire (same email + name). */
export async function siblingSubmissions(sub: Submission): Promise<Submission[]> {
  if (!sub.client_email) return [];
  const { data } = await supabaseAdmin.from("submissions").select("*")
    .eq("client_email", sub.client_email).eq("client_name", sub.client_name).neq("id", sub.id).neq("language", sub.language ?? "")
    .order("created_at", { ascending: false });
  // One per language, newest first.
  const byLang = new Map<string, Submission>();
  for (const s of (data ?? []) as Submission[]) if (!byLang.has(s.language ?? "")) byLang.set(s.language ?? "", s);
  return Array.from(byLang.values());
}

export const brandLabel = (lang: string) => (lang === "en" ? "English brand" : "Swedish brand");

/**
 * Where a submission's brand lives in the vault. One language: Onboarding/<name>/_context, as
 * always. One brand per language: _context/English brand and _context/Swedish brand, so the
 * convert route still moves the whole person folder into Clients.
 */
export function onboardingContextDir(sub: Pick<Submission, "id" | "client_name" | "business_name" | "language">, perLanguage: boolean): string {
  const base = path.join(VAULT, "Business", "Onboarding", (sub.client_name || sub.business_name || sub.id).trim(), "_context");
  return perLanguage ? path.join(base, brandLabel(sub.language)) : base;
}

// Vault file → document kind, so the hub's Documents tab shows the brand (the hosted hub can't read
// the vault). Sales Readout has no singleton kind: it goes in as an analysis.
const DOC_KIND_BY_FILE: Record<string, DocumentKind> = {
  "Brand Map.md": "brand_map", "Storyboard.md": "storyboard", "ICP.md": "icp",
  "Communication Guidelines.md": "communication_guidelines", "Offer Documentation.md": "offer",
  "Knowledge Base.md": "knowledge_base", "Sales Readout.md": "analysis",
};

/** The client account a language's brand lives on when a person has one brand per language. */
export const brandAccountName = (name: string, lang: string) => `${name} (${lang === "en" ? "English" : "Swedish"})`;

/**
 * Put a finished brand's assets (not the concept: the blueprint isn't an asset) into an account's
 * documents, replacing the body of the current one of each kind.
 */
export async function publishBrandDocuments(accountId: string, ctxDir: string, lang: Lang): Promise<number> {
  let n = 0;
  for (const [file, kind] of Object.entries(DOC_KIND_BY_FILE)) {
    const full = path.join(ctxDir, file);
    if (!fs.existsSync(full)) continue;
    const body = fs.readFileSync(full, "utf8");
    const title = file.replace(/\.md$/, "");
    const { data: existing } = await db.from("documents").select("id").eq("account_id", accountId).eq("kind", kind)
      .eq("status", "current").eq("title", title).limit(1);
    const id = (existing?.[0] as { id: string } | undefined)?.id;
    if (id) await updateDocument(id, { body, title });
    else await createDocument({ account_id: accountId, kind, title, body, lang, source: "agent", vault_path: path.relative(VAULT, full) });
    n += 1;
  }
  return n;
}

function extractTagged(text: string, tag: string): string {
  const m = text.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "i"));
  return (m ? m[1] : text).trim();
}

// The vault's Offer prompt asks for subheadings "enclosed in their own tags", so the client's Google
// Doc would read "<offer_ladder>". A tag on its own line becomes a heading; the text is untouched.
function tagsToHeadings(md: string): string {
  return md.split("\n").flatMap((line) => {
    const m = line.match(/^\s*<(\/?)([a-z0-9_]+)>\s*$/i);
    if (!m) return [line];
    if (m[1]) return [];
    const words = m[2].replace(/_/g, " ").trim();
    return [`## ${words.charAt(0).toUpperCase()}${words.slice(1)}`];
  }).join("\n").replace(/\n{3,}/g, "\n\n");
}

type ConceptBlock = { type: string; text?: string; items?: string[] };

// Render the <concept_blocks> JSON (h1/h2/h3/p/ul) into clean Markdown so the
// Brand Concept.md is readable + editable in Obsidian (not raw JSON).
function blocksToMarkdown(blocksJson: string, clientName: string): string {
  let blocks: ConceptBlock[];
  try { blocks = JSON.parse(blocksJson); } catch { return blocksJson.trim(); }
  if (!Array.isArray(blocks)) return blocksJson.trim();
  const out: string[] = [`# Brand Blueprint — ${clientName}`, "", "_Defines the Why, What, How, and When_", ""];
  for (const b of blocks) {
    if (b.type === "h1") out.push("", `## ${b.text ?? ""}`, "");
    else if (b.type === "h2") out.push("", `### ${b.text ?? ""}`, "");
    else if (b.type === "h3") out.push("", `#### ${b.text ?? ""}`, "");
    else if (b.type === "p") out.push(b.text ?? "", "");
    else if (b.type === "ul" && Array.isArray(b.items)) { for (const it of b.items) out.push(`- ${it}`); out.push(""); }
    else if (b.text) out.push(b.text, "");
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

// Lightweight website scrape — fetch the page, strip markup, keep readable text.
async function scrapeWebsite(url: string): Promise<string> {
  try {
    const normalized = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    const res = await fetch(normalized, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(20000) });
    if (!res.ok) return "";
    const html = await res.text();
    return html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&[a-z]+;/gi, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 12000);
  } catch { return ""; }
}

// A failed call resolves "" and a refusal prints "API Error: …" instead of a document.
const failedCall = (out: string) => !out.trim() || /^\s*API Error:|safeguards flagged this message/i.test(out);

// One local Claude call on the subscription ($0), tried a second time when it fails.
async function callClaude(prompt: string): Promise<string> {
  const out = await callClaudeOnce(prompt);
  return failedCall(out) ? callClaudeOnce(prompt) : out;
}

// API key stripped so it never bills.
function callClaudeOnce(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const { ANTHROPIC_API_KEY: _s, ...env } = process.env;
    const child = spawn(CLAUDE, ["-p"], { stdio: ["pipe", "pipe", "pipe"], env, cwd: `${HOME}/Documents/Claude` });
    child.stdin.write(prompt); child.stdin.end();
    let out = "";
    child.stdout.on("data", d => out += d.toString());
    child.on("close", () => resolve(out));
    child.on("error", reject);
  });
}

// Brand assets, in the order the admin shows them. file = the .md name in _context (matches Adam's own structure).
const ASSETS: { id: string; label: string; tag: string; file: string; build: (ctx: PromptContext) => string; key: keyof ConceptAssetBundle }[] = [
  { id: "brand_map",  label: "Brand Map",                tag: "brand_map",                file: "Brand Map.md",                build: buildBrandMapPrompt,        key: "brandMap" },
  { id: "storyboard", label: "Storyboard",               tag: "storyboard",               file: "Storyboard.md",               build: buildStoryboardPrompt,      key: "storyboard" },
  { id: "icp",        label: "ICP Research",             tag: "ICP_Analysis",             file: "ICP.md",                      build: buildICPPrompt,             key: "icp" },
  { id: "comms",      label: "Communication Guidelines", tag: "communication_guideline",  file: "Communication Guidelines.md", build: buildCommsGuidelinesPrompt, key: "commsGuidelines" },
  { id: "offer",      label: "Offer Documentation",      tag: "offer_outline",            file: "Offer Documentation.md",      build: buildOfferDocPrompt,        key: "offerDocumentation" },
  { id: "kb",         label: "Knowledge Base",           tag: "processed_knowledge_base", file: "Knowledge Base.md",           build: buildKnowledgeBasePrompt,   key: "knowledgeBase" },
  { id: "readout",    label: "Sales Readout",            tag: "sales_readout",            file: "Sales Readout.md",            build: buildSalesReadoutPrompt,     key: "salesReadout" },
];

export type GenerateEvent = { type: string; [k: string]: unknown };
export interface GenerateOptions {
  websiteUrl?: string; discoveryPath?: string;
  /** Names spelled right (handles, products, clients) for 00 Transcript Accuracy, on top of the client's own name. */
  names?: string[];
  /** Facts the answers don't state but that are confirmed (e.g. "English Instagram: @x"), given to every document. */
  facts?: string[];
  /** 00's output from an earlier run of the same answers: skips the correction, so a rerun of one document reads the same text. */
  correctedTranscript?: string;
  /** Regenerate just these assets (ids from ASSETS, e.g. ["kb"]); the rest are read from disk and the concept is left alone. */
  only?: string[];
}
export type GenerateResult = { ok: true; folder: string } | { ok: false; error: string };

/** Runs the whole generation for one submission. `emit` gets the step events the button shows. */
export async function generateOnboardingAssets(
  submission_id: string,
  { websiteUrl: websiteOverride, discoveryPath, only, names = [], facts = [], correctedTranscript }: GenerateOptions = {},
  emit: (e: GenerateEvent) => void = () => {},
): Promise<GenerateResult> {
  const step = (id: string, label: string, status: string, detail?: string) =>
    emit({ type: "step", id, label, status, detail });
  const asset = (asset_type: string, file: string) =>
    emit({ type: "asset", asset_type, file });
  let runId: string | null = null;

  try {
    step("load", "Loading submission", "running");
    const sub = await getSubmission(submission_id);
    if (!sub) { step("load", "Submission not found", "error"); emit({ type: "error", message: "not found" }); return { ok: false, error: "submission not found" }; }

    // Persist "generating" so the card shows it (and survives navigation)
    await updateSubmissionStatus(submission_id, "generating");
    runId = await startRun("onboarding-assets", null, { client: sub.client_name || sub.business_name });

    // One submission = one brand. A brand link takes one submission per language (migration 0056)
    // and each language is its own brand (his Swedish Instagram and his English one are different),
    // so a run reads only its own answers and writes everything in the language they were given in.
    const lang: Lang = sub.language === "en" ? "en" : "sv";
    const answers = (sub.answers ?? {}) as Record<string, Answer>;
    const qmap = questionMap(lang);
    step("load", "Submission loaded", "done", `${Object.keys(answers).length} answers · ${brandLabel(lang)}`);

    // The questionnaire they answered (a brand link shows 41 questions, the full one all of them).
    // The prompts show that set, numbered as they saw it, and the on-page recordings ("recording_7")
    // are answers to those questions in order.
    const siblings = await siblingSubmissions(sub);
    const { data: owner } = await db.from("accounts").select("id, name, onboarding_set, onboarding_prefill").in("onboarding_submission_id", [sub.id, ...siblings.map((x) => x.id)]).maybeSingle();
    const questionSet: QuestionSet = asQuestionSet((owner as { onboarding_set?: string } | null)?.onboarding_set);
    // Recordings are numbered against the questions they SAW: the ones answered before the sale were left out.
    const skipped = Object.keys((owner as { onboarding_prefill?: Record<string, string> } | null)?.onboarding_prefill ?? {});
    const setQuestions = sectionsFor(questionSet, skipped).flatMap((sec) => sec.questions);
    const order = new Map(setQuestions.map((q, i) => [q.id, i + 1]));
    const recordingNo = (qid: string) => Number(qid.slice(RECORDING_KEY_PREFIX.length)) || 0;
    const rank = (qid: string) => isRecordingKey(qid) ? recordingNo(qid) : order.get(qid) ?? 999;
    const questionFor = (qid: string) => {
      if (qmap[qid]) return qmap[qid];
      const q = isRecordingKey(qid) ? setQuestions[recordingNo(qid) - 1] : undefined;
      return q ? localize(q.text, lang) : isRecordingKey(qid) ? "Voice recording covering the questionnaire, answered in order" : qid;
    };

    // Transcribe voice answers locally (Whisper), then build the combined transcript
    // as question → answer pairs, in the order they were asked.
    // Voice answers needing transcription (skip any the website already transcribed)
    const voiceQids = Object.entries(answers).filter(([, a]) => a?.type === "voice" && a.file_url && !a.transcript?.trim()).map(([qid]) => qid);
    if (voiceQids.length > 0) step("transcribe", `Transcribing ${voiceQids.length} voice answer(s)`, "running");
    const parts: string[] = [];
    const fresh: Record<string, string> = {};
    for (const [qid, a] of Object.entries(answers).sort(([x], [y]) => rank(x) - rank(y))) {
      const q = questionFor(qid);
      const n = isRecordingKey(qid) ? recordingNo(qid) : order.get(qid);
      if (a?.type === "voice" && a.file_url) {
        const t = a.transcript?.trim() || (await transcribeAudioUrl(a.file_url, lang)).trim();
        if (t && !a.transcript?.trim()) fresh[qid] = t;
        if (t) parts.push(`Q${n ? ` ${n}` : ""}: ${q}\nA: ${t}`);
      } else if (a?.text?.trim()) {
        parts.push(`Q${n ? ` ${n}` : ""}: ${q}\nA: ${a.text.trim()}`);
      }
    }
    if (voiceQids.length > 0) step("transcribe", "Voice answers transcribed", "done");
    // Keep the transcripts on the submission: a rerun (one asset, or after a failure) skips Whisper.
    if (Object.keys(fresh).length) {
      const merged = { ...answers };
      for (const [qid, t] of Object.entries(fresh)) merged[qid] = { ...merged[qid], transcript: t };
      await supabaseAdmin.from("submissions").update({ answers: merged }).eq("id", submission_id);
    }

    // Material uploads (the end-of-form "drag files here" section): transcribe audio, note docs
    const materials = await getMaterialUploads(submission_id);
    const isAudio = (m: { file_type: string | null; file_name: string | null; file_url: string }) =>
      /^(audio|video)\//i.test(m.file_type ?? "") || /\.(m4a|mp3|webm|wav|mov|mp4|ogg|aac|flac)$/i.test(m.file_name ?? m.file_url);
    const audioMats = materials.filter(isAudio);
    const docMats = materials.filter(m => !isAudio(m));
    if (audioMats.length) step("materials", `Transcribing ${audioMats.length} uploaded audio file(s)`, "running");
    for (const m of audioMats) {
      const t = (await transcribeAudioUrl(m.file_url, lang)).trim();
      if (t) parts.push(`[${m.label || m.file_name || "Voice note"}]\n${t}`);
    }
    if (audioMats.length) step("materials", "Uploaded audio transcribed", "done");
    const docTexts: string[] = [];
    for (const m of docMats) {
      const t = await documentText(m.file_url, m.file_name ?? m.file_url).catch(() => "");
      docTexts.push(t ? `[Uploaded file: ${m.file_name ?? "document"}]\n${t}` : `[Uploaded file: ${m.file_name ?? "document"}]`);
    }
    const uploadedContent = docTexts.join("\n\n");

    // 00 Transcript Accuracy, before anything is built on it: Whisper mishears names ("Philippe
    // Jenedi" for Emil Ward), apps ("Lenu") and plain words, worst of all in Swedish.
    const clientName = (sub.client_name || sub.business_name || "").trim();
    const rawTranscript = parts.join("\n\n");
    let corrected = correctedTranscript?.trim() || rawTranscript;
    if (correctedTranscript?.trim()) step("accuracy", "Transcripts corrected (earlier run)", "done");
    else if (rawTranscript.trim()) {
      step("accuracy", "Correcting the transcripts", "running");
      const out = await callClaude(buildAccuracyPrompt(rawTranscript, [clientName, sub.business_name ?? "", ...names]));
      const text = /<corrected_transcript>/i.test(out) ? extractTagged(out, "corrected_transcript") : "";
      // A cut-off or refused answer would lose answers: keep the raw text then.
      if (text && text.length > rawTranscript.length * 0.6) {
        corrected = text;
        step("accuracy", "Transcripts corrected", "done", `${text.length.toLocaleString()} chars`);
      } else step("accuracy", "Transcript correction failed, using the raw transcripts", "skipped");
      emit({ type: "transcript", text: corrected });
    }

    // The documents must spell the client's name right, whatever the transcript says.
    const combinedTranscript = [
      clientName ? `NOTE: The client's name is spelled exactly "${clientName}". The answers below are automatic transcripts and may misspell it or other names; always write "${clientName}".` : "",
      facts.length ? `CONFIRMED (true, even where the answers don't say it): ${facts.join("; ")}.` : "",
      corrected,
    ].filter(Boolean).join("\n\n");

    // Website scrape (override > submission's q_website answer)
    const siteUrl = (websiteOverride || (answers["q_website"]?.text ?? "")).trim();
    let websiteContent = "";
    if (siteUrl) {
      step("website", `Scraping ${siteUrl}`, "running");
      websiteContent = await scrapeWebsite(siteUrl);
      step("website", websiteContent ? "Website scraped" : "No website content", websiteContent ? "done" : "skipped", websiteContent ? `${websiteContent.length.toLocaleString()} chars` : undefined);
    }

    // Discovery call transcript — the Fathom meeting you picked
    let discoveryTranscript = "";
    if (discoveryPath) {
      step("discovery", "Loading discovery call", "running");
      try {
        const raw = fs.readFileSync(discoveryPath, "utf8");
        const tIdx = raw.indexOf("## Transcript");
        discoveryTranscript = (tIdx >= 0 ? raw.slice(tIdx) : raw).slice(0, 40000);
        step("discovery", "Discovery call loaded", "done", `${discoveryTranscript.length.toLocaleString()} chars`);
      } catch { step("discovery", "Discovery call not found", "skipped"); }
    }

    const ctx: PromptContext = {
      clientName: sub.client_name || sub.business_name || "Client",
      combinedTranscript,
      discoveryTranscript,
      websiteContent,
      uploadedContent,
      language: lang,
      questionSet,
      skip: skipped,
      blueprintReference: "",
    };

    // Staging folder in the vault — becomes the client _context on conversion. Editable in Obsidian.
    const ctxDir = onboardingContextDir(sub, siblings.length > 0);
    fs.mkdirSync(ctxDir, { recursive: true });

    const bundle: Partial<ConceptAssetBundle> = {};

    // Generate the 6 brand assets sequentially (subscription, $0). Each streams a step + writes a .md.
    for (const a of ASSETS) {
      if (only && !only.includes(a.id)) {
        try { bundle[a.key] = fs.readFileSync(path.join(ctxDir, a.file), "utf8"); } catch { /* not generated yet */ }
        continue;
      }
      step(a.id, a.label, "running");
      const raw = await callClaude(a.build(ctx));
      const content = tagsToHeadings(extractTagged(raw, a.tag).trim());
      // Junk guard: a failed claude call resolves "" and a refusal comes back short and
      // untagged. Never write that into the brand context (or over a previous good file)
      // and never mark the step done — fail the step so the whole run errors and can be
      // retried, instead of producing a half-empty context folder.
      const hasTag = new RegExp(`<${a.tag}>`, "i").test(raw);
      // An error printed by the CLI ("API Error: … safeguards flagged …") is not a document either.
      if (failedCall(content) || (!hasTag && content.length < 400)) {
        const reason = !content
          ? "claude returned no output (auth/PATH problem on the dev server?)"
          : `output missing the <${a.tag}> block`;
        step(a.id, a.label, "error", reason);
        throw new Error(`${a.label} generation failed: ${reason}`);
      }
      fs.writeFileSync(path.join(ctxDir, a.file), content, "utf8");
      bundle[a.key] = content;
      step(a.id, a.label, "done", `${content.length.toLocaleString()} chars → ${a.file}`);
      asset(a.id, a.file);
    }

    if (!only) {
      // Brand Concept — the sales-call deliverable, built from all 6 assets
      step("concept", "Generating brand concept", "running");
      const conceptRaw = await callClaude(buildConceptPrompt(ctx, bundle as ConceptAssetBundle));
      const concept = blocksToMarkdown(extractTagged(conceptRaw, "concept_blocks"), ctx.clientName);
      if (!concept.trim()) {
        step("concept", "Generating brand concept", "error", "claude returned no output");
        throw new Error("Brand concept generation failed: claude returned no output");
      }
      fs.writeFileSync(path.join(ctxDir, "Brand Concept.md"), concept, "utf8");
      step("concept", "Brand concept ready", "done", `${concept.length.toLocaleString()} chars → Brand Concept.md`);
      asset("brand_concept", "Brand Concept.md");

      // Render the concept into the formatted Google Doc blueprint (your template) —
      // exact formatting + Google Docs editing + PDF export.
      const templateId = getBlueprintTemplateId(lang);
      if (templateId && process.env.GOOGLE_DRIVE_CLIENTS_FOLDER_ID) {
        step("blueprint", "Building Google Doc blueprint", "running");
        try {
          // Into the client's own folder (<name>/01 Brand), never loose in 00 - CLIENTS (25 Nov 2026: six sat there and
          // Adam could not find one). The account that holds THIS submission first (a brand per language), else the owner.
          const { data: mine } = await db.from("accounts").select("id").eq("onboarding_submission_id", sub.id).maybeSingle();
          const { blueprintFolderFor } = await import("@/lib/person-drive");
          const blueprintFolder = await blueprintFolderFor({
            accountId: (mine as { id?: string } | null)?.id ?? (owner as { id?: string } | null)?.id ?? null,
            name: ctx.clientName,
          });
          const outcome = await generateTemplatedBlueprint({
            templateId, clientName: ctx.clientName, lang, titleSuffix: siblings.length ? brandLabel(lang) : undefined,
            conceptResponse: conceptRaw, folderId: blueprintFolder,
          });
          fs.writeFileSync(path.join(ctxDir, "Brand Blueprint.url"), outcome.webViewLink, "utf8");
          await supabaseAdmin.from("submissions").update({ drive_folder_url: outcome.webViewLink }).eq("id", submission_id);
          step("blueprint", "Blueprint ready — open to edit + export PDF", "done");
          emit({ type: "blueprint", url: outcome.webViewLink });
        } catch (e) {
          step("blueprint", "Blueprint failed (concept .md still saved)", "error", String(e));
        }
      }
    }

    await updateSubmissionStatus(submission_id, "assets_generated");
    // Stamp the hub account (the CRM table and path strip read it) and queue the next move, once
    // every language's brand is in.
    try {
      const ids = [sub.id, ...siblings.map((x) => x.id)];
      const { data: acc } = await db.from("accounts").select("id, name").in("onboarding_submission_id", ids).maybeSingle();
      // The assets go on the account's Documents. One brand per language: each goes on its own
      // client, "<name> (English)" / "<name> (Swedish)", when that client exists.
      if (acc) {
        try {
          let target: string | null = (acc as { id: string }).id;
          if (siblings.length) {
            const { data: own } = await db.from("accounts").select("id").eq("name", brandAccountName((acc as { name: string }).name, lang)).limit(1);
            target = (own?.[0] as { id: string } | undefined)?.id ?? null;
          }
          if (target) step("documents", "Assets added to Documents", "done", `${await publishBrandDocuments(target, ctxDir, lang)} documents`);
        } catch (e) { step("documents", "Could not add the assets to Documents", "error", (e as Error).message); }
      }
      const allDone = siblings.every((x) => x.status === "assets_generated" || x.status === "converted");
      if (acc && allDone) {
        await db.from("accounts").update({ onboarding_assets_at: new Date().toISOString() }).eq("id", (acc as { id: string }).id);
        await todosOnAssetsReady((acc as { id: string }).id, (acc as { name: string }).name);
      }
    } catch (e) { console.error("assets stamp:", (e as Error).message); }
    await finishRun(runId, "done", "Brand assets + concept + blueprint generated");
    emit({ type: "done", folder: ctxDir });
    return { ok: true, folder: ctxDir };
  } catch (e) {
    // Clear the generating flag so the card isn't stuck; user can retry
    await updateSubmissionStatus(submission_id, "submitted").catch(() => {});
    await finishRun(runId, "error", undefined, String(e));
    emit({ type: "error", message: String(e) });
    return { ok: false, error: String(e) };
  }
}
