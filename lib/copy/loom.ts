// loom_fu_1 .. loom_fu_8 — adapters, not copy.
//
// There is deliberately NO prose in this file. The eight post-Loom messages live in
// lib/loom-followup.ts in both languages and that file stays the single source, exactly as
// POST_LOOM_PLAN in lib/sequence-plan.ts says it does. Copy that lives in two places drifts within
// a week: the LinkedIn and email sides of the post-Loom sequence were already merged onto that one
// module once for precisely that reason, and re-typing the messages here to make the registry look
// tidy would undo it.
//
// What this file DOES own is the bridge: template_key -> step number, and what happens when a key
// asks for a step the sequence does not have. buildLoomFollowup() returns null past the end rather
// than inventing a ninth message, so the adapter turns that into a warning and an empty body — the
// caller sees "mark the no", never a fabricated follow-up.

import { buildLoomFollowup, loomTotalSteps } from "../loom-followup";
import { type Renderer, lang } from "./types";

export const LOOM_STEP_COUNT = loomTotalSteps(); // 9, incl. the GIF at step 4

/** Build the renderer for post-Loom follow-up `step` (1-based). */
export function loomRenderer(step: number): Renderer {
  return (ctx, warn) => {
    // buildLoomFollowup takes the FULL name and does its own firstName() extraction, so the whole
    // string goes in — passing an already-trimmed first name would still work, but only by accident.
    const body = buildLoomFollowup(ctx.full_name ?? ctx.first_name ?? "", lang(ctx), step);
    if (body == null) {
      warn(`loom_fu_${step} is past the end of the post-Loom sequence (${LOOM_STEP_COUNT} steps)`);
      return { subject: null, body: "" };
    }
    // Threads under the Loom itself via inReplyTo — a new subject would fork the conversation.
    return { subject: null, body };
  };
}
