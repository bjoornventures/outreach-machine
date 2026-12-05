// The brand-kit process — one per account. What Adam collects, what Claude proposes, what the worker
// builds, and the rules a client sets while reviewing. See migration 0047 and the playbook in the
// vault: Business/Brand Marketing/Brand Kit Process.md.
import { supabaseAdmin as db } from "@/lib/supabase";

export type BrandKitStatus =
  | "collecting" | "proposing" | "proposed" | "building" | "built" | "reviewing" | "done" | "failed";

export interface BrandKitInputs {
  inspo_paths: string[];   // folders on the Mac (Pinterest saves, client exports)
  inspo_links: string[];   // Pinterest boards, references, their current channel
  brief: string;           // the voice note / paragraph: core, accent, formats, must keep, avoid
  must_keep: string;
  avoid: string;
  formats: string[];       // "covers" | "carousel" | "dump" | "stories" | "video-4:3" | "video-16:9" | "thumbnails" | "posters"
  photos_path: string;     // folder of the client's own photos
  handle: string;
  signature: string;       // the one line that repeats in every footer
  submission_id?: string;  // the questionnaire submission the intake pulls from
  intake?: BrandKitIntake; // what the worker pulled out of that submission
}

/** What the Mac worker pulled from the questionnaire: the client's photos, their current content and guidelines. */
export interface BrandKitIntake {
  pulled_at: string;
  submission_id: string;
  photos: number;          // files in intake/photos
  brand: number;           // files in intake/brand (current carousels, reels, guidelines, logos)
  files: { group: "photos" | "brand"; name: string; path: string }[];
  notes?: string;          // text lifted from guideline PDFs / docs, quoted to Claude when proposing
}

export interface BrandKitRule { at: string; text: string }

export interface BrandKitRow {
  id: string;
  account_id: string;
  status: BrandKitStatus;
  inputs: Partial<BrandKitInputs>;
  tokens: Record<string, unknown> | null;
  outputs: Record<string, unknown> | null;
  rules: BrandKitRule[];
  notes: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export type StageKey = "intake" | "inspo" | "brief" | "tokens" | "photos" | "build" | "review" | "handoff";

/** The process, in order. `hint` is what has to exist for the stage to count as done. */
export const STAGES: { key: StageKey; label: string; hint: string }[] = [
  { key: "intake",  label: "Questionnaire", hint: "Their answers and uploads, pulled by the worker: photos of them, current content, brand guidelines. Starts the draft kit by itself." },
  { key: "inspo",   label: "Inspo",   hint: "Two folders: brand mood, and text and feel. Two font combos. Their current assets." },
  { key: "brief",   label: "Brief",   hint: "One paragraph: light or dark core, the accent, formats, must keep, avoid." },
  { key: "tokens",  label: "Tokens",  hint: "brand.json: six colours, four type roles, signature line, handle. Claude proposes, you edit." },
  { key: "photos",  label: "Photos",  hint: "A folder of their photos. The engine trims, uprights and treats every one." },
  { key: "build",   label: "Build",   hint: "Starter renders for every template plus the kit page and PDF." },
  { key: "review",  label: "Review",  hint: "Their notes become rules. Three to five rounds is normal." },
  { key: "handoff", label: "Handoff", hint: "Paths, links, rules. From here on, content is just copy." },
];

export const FORMAT_OPTIONS = ["covers", "carousel", "dump", "stories", "video-4:3", "video-16:9", "thumbnails", "posters"] as const;

export function stageDone(kit: BrandKitRow | null): Record<StageKey, boolean> {
  const i = kit?.inputs ?? {};
  const outputs = kit?.outputs ?? null;
  return {
    intake: Boolean(i.intake?.pulled_at),
    inspo: Boolean((i.inspo_paths?.length ?? 0) + (i.inspo_links?.length ?? 0)),
    brief: Boolean(i.brief?.trim()),
    tokens: Boolean(kit?.tokens),
    photos: Boolean(i.photos_path?.trim()),
    build: Boolean(outputs && (outputs as { kit_html?: string }).kit_html),
    review: Boolean(kit && (kit.status === "reviewing" || kit.status === "done") && kit.rules.length),
    handoff: kit?.status === "done",
  };
}

const COLS = "id, account_id, status, inputs, tokens, outputs, rules, notes, last_error, created_at, updated_at";

export async function getBrandKit(accountId: string): Promise<BrandKitRow | null> {
  const { data, error } = await db.from("brand_kits").select(COLS).eq("account_id", accountId).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as BrandKitRow | null) ?? null;
}

export type BrandKitPatch = Partial<Pick<BrandKitRow, "status" | "tokens" | "outputs" | "notes" | "last_error" | "rules">> & {
  inputs?: Partial<BrandKitInputs>;
  rule?: string;           // append one rule
};

export async function upsertBrandKit(accountId: string, patch: BrandKitPatch): Promise<BrandKitRow> {
  const current = await getBrandKit(accountId);
  const inputs = { ...(current?.inputs ?? {}), ...(patch.inputs ?? {}) };
  const rules = [...(patch.rules ?? current?.rules ?? [])];
  if (patch.rule?.trim()) rules.push({ at: new Date().toISOString(), text: patch.rule.trim() });
  const row = {
    account_id: accountId,
    status: patch.status ?? current?.status ?? "collecting",
    inputs,
    tokens: patch.tokens !== undefined ? patch.tokens : current?.tokens ?? null,
    outputs: patch.outputs !== undefined ? patch.outputs : current?.outputs ?? null,
    rules,
    notes: patch.notes !== undefined ? patch.notes : current?.notes ?? null,
    last_error: patch.last_error !== undefined ? patch.last_error : current?.last_error ?? null,
    updated_at: new Date().toISOString(),
  };
  const { data, error } = await db.from("brand_kits").upsert(row, { onConflict: "account_id" }).select(COLS).single();
  if (error) throw new Error(error.message);
  return data as BrandKitRow;
}

export type BrandKitJob = "intake" | "propose" | "build";

/** Queue the heavy step for the Mac worker. Hosted hub inserts the row; the worker drains it. */
export async function enqueueBrandKitOrder(accountId: string, kind: BrandKitJob, accountName: string): Promise<{ id: string }> {
  const steps = kind === "intake"
    ? [{ label: "Pull answers and uploads from the questionnaire" }, { label: "Propose brand.json tokens" }, { label: "Build the draft kit" }]
    : kind === "propose"
    ? [{ label: "Read inspo, brief and context docs" }, { label: "Propose brand.json tokens" }]
    : [{ label: "Prepare photos (three looks)" }, { label: "Render starter templates" }, { label: "Build kit page + PDF" }, { label: "Copy to the vault" }];
  const { data, error } = await db.from("work_orders").insert({
    account_id: accountId, title: `Brand kit ${kind} for ${accountName}`, steps, needs: "worker", status: "running",
  }).select("id").single();
  if (error) throw new Error(error.message);
  await upsertBrandKit(accountId, { status: kind === "build" ? "building" : "proposing", last_error: null });
  return { id: (data as { id: string }).id };
}

// ── From the questionnaire ───────────────────────────────────────────────────
// The brand section of the Brand Blueprint questionnaire already asks for what the kit needs. These
// map those answers into the kit's inputs so the draft starts the moment the form is submitted.

type Answer = { type?: string; text?: string };

function answerText(answers: Record<string, Answer>, id: string): string {
  const a = answers[id];
  return a && typeof a.text === "string" ? a.text.trim() : "";
}

/** Inputs prefilled from the questionnaire answers: handle, brief, avoid, reference links. */
export function brandKitInputsFromAnswers(answers: Record<string, Answer>): Partial<BrandKitInputs> {
  const platforms = answerText(answers, "content_platforms");
  const handle = (platforms.match(/@[A-Za-z0-9_.]{2,30}/) ?? platforms.match(/instagram\.com\/([A-Za-z0-9_.]{2,30})/)?.slice(1).map((h) => `@${h}`) ?? [])[0] ?? "";
  const brief = [
    ["Existing brand / guidelines", answerText(answers, "brand_guidelines")],
    ["How the brand should be perceived", answerText(answers, "brand_perception")],
    ["Voice", answerText(answers, "brand_voice")],
    ["Inspiration", answerText(answers, "brand_inspiration")],
    ["Personality", answerText(answers, "story_personality")],
    ["Stands for / against", answerText(answers, "story_stand")],
  ].filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join("\n");
  const avoid = [answerText(answers, "brand_avoid"), answerText(answers, "brand_never")].filter(Boolean).join(" · ");
  const links = Array.from(new Set(
    [answerText(answers, "brand_inspiration"), platforms, answerText(answers, "q_website")].join(" ").match(/https?:\/\/[^\s)]+/g) ?? [],
  ));
  const out: Partial<BrandKitInputs> = {};
  if (handle) out.handle = handle;
  if (brief) out.brief = brief;
  if (avoid) out.avoid = avoid;
  if (links.length) out.inspo_links = links;
  return out;
}

/**
 * Called by the public submit route the moment a questionnaire lands: prefill the kit's inputs from
 * the answers and queue the intake job (pull uploads → propose → build) for the Mac worker. Never
 * throws into the submit path — the caller catches; a failed queue must not fail the submission.
 */
export async function startBrandKitFromSubmission(
  accountId: string, accountName: string, submissionId: string, answers: Record<string, Answer>,
): Promise<{ order: string }> {
  const current = await getBrandKit(accountId);
  const prefill = brandKitInputsFromAnswers(answers);
  // Never overwrite what Adam already typed; the form only fills blanks.
  const inputs: Partial<BrandKitInputs> = { submission_id: submissionId };
  for (const [k, v] of Object.entries(prefill) as [keyof BrandKitInputs, unknown][]) {
    const cur = current?.inputs?.[k];
    if (cur === undefined || cur === "" || (Array.isArray(cur) && cur.length === 0)) (inputs as Record<string, unknown>)[k] = v;
  }
  await upsertBrandKit(accountId, { inputs, last_error: null });
  const { id } = await enqueueBrandKitOrder(accountId, "intake", accountName);
  return { order: id };
}
