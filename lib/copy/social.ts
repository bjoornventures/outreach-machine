// The LinkedIn and Instagram templates.
//
// The governing constraint here is not tone, it is the account. Adam's LinkedIn has been restricted
// five times; four of those were profile PAGE LOADS, not send volume — the "unusually large amount
// of profile information" detector, not the invite limiter. So every message in this file is
// written to be sendable from the message box alone, using only what is already stored on the
// contact row: their first name, and the thing Adam made for them. Nothing in here needs a fresh
// look at their profile to stay true, which means nothing in here can ever be the reason to open
// one. That is the same rule that lib/message-template.ts states in its header, and it is the
// reason `li_dm_first` delegates to that file instead of restating its copy.
//
// House rules, identical to the email side and to lib/loom-followup.ts:
//   * never "this isn't a pitch" / "inget sälj" / "no strings" — confident, not defensive
//   * never manufactured urgency
//   * short. These are chat windows, not inboxes.

import { buildMessage, buildFollowup } from "../message-template";
import { type Renderer, lang } from "./types";

// ── li_dm_first ───────────────────────────────────────────────────────────────
// The fixed first LinkedIn DM: the banner (the gift) plus the ask. Deliberately NOT LLM-written, so
// the copy stays identical across the whole campaign and a bad generation can never reach a
// prospect. lib/message-template.ts owns it; this is a thin adapter onto the CopyContext shape.
export const li_dm_first: Renderer = (ctx) => ({
  subject: null,
  body: buildMessage(ctx.full_name ?? ctx.first_name ?? "", lang(ctx)),
});

// ── li_dm_high_value ──────────────────────────────────────────────────────────
// The high-value variant. HIGH_VALUE_PLAN calls it a "voice DM referencing the asset" — the message
// below is what gets typed when a voice note isn't possible, and doubles as the script for the one
// that is. It references only the asset Adam built, which is a fact about HIS work, not a claim
// about their profile.
//
// No link when there is no asset: the fallback drops to naming what was made rather than promising
// something with nothing behind it.
const LI_HIGH_VALUE: Record<"sv" | "en", { withAsset: string; without: string }> = {
  sv: {
    withAsset: `Hej {name}, jag gick igenom {company} och gjorde en genomgång av det jag hittade.

Den ligger här: {asset}

Säg till om du vill att jag går igenom den med dig.`,
    without: `Hej {name}, jag har gått igenom {company} och hittade ett par saker som håller tillbaka er.

Säg till om du vill att jag går igenom dem med dig.`,
  },
  en: {
    withAsset: `Hey {name}, I went through {company} and put together a walkthrough of what I found.

It's here: {asset}

Say the word if you want me to take you through it.`,
    without: `Hey {name}, I've been through {company} and found a couple of things holding you back.

Say the word if you want me to take you through them.`,
  },
};

export const li_dm_high_value: Renderer = (ctx, warn) => {
  const l = lang(ctx);
  const url = (ctx.asset_url ?? "").trim();
  if (!url) warn("no asset_url — li_dm_high_value falls back to the no-link variant");
  const t = LI_HIGH_VALUE[l];
  return { subject: null, body: url ? t.withAsset : t.without };
};

// ── ig_dm_last ────────────────────────────────────────────────────────────────
// The last door. Both plans put Instagram last precisely because it is the least likely to land —
// "a last try of luck for them to respond" — so this message asks for the smallest possible thing
// and does not restate the offer. Anything that replies to it is handled by the chat agent, not by
// this sequence, which is why there is no CTA, no link and no booking URL here: the job is to get a
// human to type one word back.
//
// It is NOT the post-Loom breakup message. That one closes a conversation they were already in;
// this one opens a channel they have never answered on, so asking for the explicit no would be
// asking them to end something that never started.
//
// LOOKED, not RECORDED (lib/email-sequence.ts): Adam HAS been through their presence, he has NOT
// recorded anything yet. Claiming a video that does not exist is a lie the reply immediately
// exposes, so the offer is always to record it.
const IG_LAST: Record<"sv" | "en", string> = {
  sv: `Hej {name}, jag har hört av mig på mejl och LinkedIn utan att nå fram.

Jag har gått igenom {company} och spelar gärna in en genomgång av vad ni kan göra.

Vill du ha den?`,
  en: `Hey {name}, I've reached out over email and LinkedIn without getting through.

I've been through {company} and I'd happily record a walkthrough of what you can do.

Want it?`,
};

export const ig_dm_last: Renderer = (ctx) => ({
  subject: null,
  body: IG_LAST[lang(ctx)],
});

// ── li_fu_1 / li_fu_2 ─────────────────────────────────────────────────────────
//
// The two LinkedIn follow-ups after the banner message. Their copy has existed in
// lib/message-template.ts since the old /track board — `buildFollowup(name, lang, 1|2)`, both
// languages — but after the unification NOTHING CALLED IT: the new plan had a single linkedin_dm
// step and then jumped to email, so anyone messaged on LinkedIn was simply never followed up.
// That is the channel that has actually produced replies, going quiet after one touch.
//
// Adapters only, exactly like li_dm_first. The prose stays in one place.
export const li_fu_1: Renderer = (ctx) => ({
  subject: null,
  body: buildFollowup(ctx.full_name ?? ctx.first_name ?? "", lang(ctx), 1),
});

export const li_fu_2: Renderer = (ctx) => ({
  subject: null,
  body: buildFollowup(ctx.full_name ?? ctx.first_name ?? "", lang(ctx), 2),
});
