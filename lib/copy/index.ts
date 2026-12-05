// The copy registry — one dispatch from template_key to the exact string that gets sent.
//
// WHY THIS MODULE EXISTS
//
// lib/sequence-plan.ts unified five cadence engines onto one contacts + touches model, and in doing
// so it made a decision that only works if this file exists: a touch stores a `template_key`, never
// a message. Only the SHAPE lives in the database; the words live in git where they can be
// reviewed, diffed and blamed. Before that, message text was written at queue time and frozen onto
// the row, so a copy fix reached only prospects added AFTER it — and there was no way to answer
// "what does touch 2 actually say right now?" without querying rows.
//
// It also exists because the copy was scattered across five files with five different callers, and
// twice that scattering shipped: the LinkedIn follow-ups sent the same "have you seen this?" nudge
// twice against a visible read receipt (rewritten 2026-08-05), and the post-Loom messages had to be
// merged onto one module after the LinkedIn and email sides drifted apart. Every renderer below is
// therefore an ADAPTER onto the file that already owns its prose. Nothing here restates copy that
// exists somewhere else:
//
//   email_observation / email_proof / email_close  -> fallbackSteps() in lib/email-sequence.ts
//   li_dm_first                                    -> buildMessage() in lib/message-template.ts
//   loom_fu_1..8                                   -> buildLoomFollowup() in lib/loom-followup.ts
//
// Only three keys carry copy written here, because the tier they belong to did not exist before the
// unified model: email_high_value_first, li_dm_high_value, ig_dm_last.
//
// WHAT THIS MODULE IS NOT
//
// Pure. No database, no network, no `claude -p`. The LLM-generated observation is passed IN on
// CopyContext.value_snippet (from contacts.generated), never fetched here. That is what lets a
// preview pane, a test and the send loop all produce the byte-identical string, and it is what
// makes "no value_snippet" a warning the human sees rather than a silent model call at send time.
//
// ⚠ IMPORT PATH. lib/copy.ts already exists (banner + asset generation) and, under bundler
// resolution, a FILE beats a DIRECTORY: "@/lib/copy" keeps resolving to that module, exactly as it
// does today for lib/banner.ts, lib/pipeline.ts and app/api/prospects/route.ts. This registry must
// therefore be imported as "@/lib/copy/index". Nothing about the existing three imports changes.
//
// AND IT NEVER THROWS
//
// renderTemplate() on an unknown key returns an empty body and a warning. A template_key is data —
// it can be mistyped in a migration, or survive on a row after a plan is renamed — and a copy
// lookup must never be able to take down the send loop for every other contact in the batch.

import { type CopyContext, type RenderedCopy, type Renderer, contactCompany, contactFirstName, fill, unresolvedPlaceholders } from "./types";
import { email_observation, email_proof, email_close, email_high_value_first } from "./email";
import { li_dm_first, li_dm_high_value, ig_dm_last, li_fu_1, li_fu_2 } from "./social";
import { loomRenderer, LOOM_STEP_COUNT } from "./loom";

export type { CopyContext, RenderedCopy } from "./types";

/**
 * The registry. Its keys are the SAME strings PlannedStep.template_key holds in
 * lib/sequence-plan.ts. missingTemplates() at the bottom of this file is how the two lists get
 * checked against each other, so a plan step referencing copy that was never written shows up in a
 * test rather than at 09:00 on send day.
 */
const REGISTRY: Record<string, Renderer> = {
  email_observation,
  email_proof,
  email_close,
  email_high_value_first,

  li_dm_first,
  li_fu_1,
  li_fu_2,
  li_dm_high_value,

  ig_dm_last,

  // loom_fu_1 .. loom_fu_8. Generated rather than listed, for the same reason POST_LOOM_PLAN
  // generates its eight steps: a hand-written list and a loop-driven plan drift the moment
  // LOOM_STEPS changes.
  ...Object.fromEntries(
    Array.from({ length: LOOM_STEP_COUNT }, (_, i) => [`loom_fu_${i + 1}`, loomRenderer(i + 1)]),
  ),
};

/**
 * Tokens every template may use. Filled centrally rather than per-renderer so that a template
 * cannot quietly depend on a variable the others do not have — and so unresolvedPlaceholders()
 * below is checking against one known vocabulary.
 */
function varsFor(ctx: CopyContext): Record<string, string> {
  return {
    name: contactFirstName(ctx),
    company: contactCompany(ctx),
    asset: (ctx.asset_url ?? "").trim(),
    loom: (ctx.loom_url ?? "").trim(),
    website: (ctx.website ?? "").trim(),
  };
}

/**
 * Resolve a template_key to the message that will be sent.
 *
 * `subject` is non-null ONLY for the two emails that START a thread (email_observation and
 * email_high_value_first). Every follow-up returns null and threads via inReplyTo — giving a
 * follow-up its own subject forks it into a second conversation in the prospect's inbox, which is
 * the tell that a sequence is running rather than a person writing.
 *
 * Never throws. Warnings are advisory: the caller decides whether an unpersonalised send is
 * acceptable, and the Do-now queue surfaces them next to the message.
 */
export function renderTemplate(key: string, ctx: CopyContext): RenderedCopy {
  const warnings: string[] = [];
  const warn = (w: string) => { warnings.push(w); };

  const renderer = REGISTRY[key];
  if (!renderer) {
    // Deliberately not an exception. See the header: a bad key is data, and one bad row must not
    // be able to abort a batch of thirty good ones.
    return { subject: null, body: "", warnings: [`unknown template_key "${key}" — nothing to send`] };
  }

  let out: { subject?: string | null; body: string };
  try {
    out = renderer(ctx, warn);
  } catch (e) {
    // A renderer throwing is a bug, not a data problem — but it still must not stop the loop, so it
    // degrades to the same empty-body-plus-warning shape as an unknown key.
    return {
      subject: null,
      body: "",
      warnings: [...warnings, `template "${key}" failed to render: ${e instanceof Error ? e.message : String(e)}`],
    };
  }

  const vars = varsFor(ctx);
  const body = fill(out.body, vars).trim();
  const subject = out.subject == null ? null : fill(out.subject, vars).trim() || null;

  // The one class of bug that is invisible in review and obvious in the prospect's inbox.
  for (const p of unresolvedPlaceholders(`${subject ?? ""}\n${body}`)) {
    warn(`unresolved placeholder ${p} in "${key}"`);
  }
  if (!body) warn(`template "${key}" rendered an empty body`);

  return { subject, body, warnings };
}

/** Every key this module can render, in registry order. */
export function templateKeys(): string[] {
  return Object.keys(REGISTRY);
}

export function hasTemplate(key: string | null | undefined): boolean {
  return !!key && key in REGISTRY;
}

/**
 * Which keys a plan references that this module cannot render.
 *
 * Called with the plans from lib/sequence-plan.ts, this turns "the copy for step 4 was never
 * written" from a runtime surprise at 09:00 on send day into something a test or a health check can
 * assert. It takes the steps as an argument rather than importing the plans so that this module
 * stays a leaf — sequence-plan.ts already points AT lib/copy, and importing it back would close the
 * cycle.
 */
export function missingTemplates(steps: { template_key: string | null }[]): string[] {
  const missing = new Set<string>();
  for (const s of steps) {
    if (s.template_key && !hasTemplate(s.template_key)) missing.add(s.template_key);
  }
  return Array.from(missing);
}
