// The Brand Blueprint questionnaire link: one token per account, resolved server-side only.
//
// Alessandro's model (6 Sep 2026 call): the link is generated per lead the moment they exist in the
// CRM, sent right after call 1, and the form does the qualifying. Here the token lives on the
// account row (migration 0048). The submission itself is written to the `submissions` table, which
// is where the generate pipeline and the Questionnaires page read. Both live in the hub's one
// Supabase project: the old second project (bjoorn-dashboard) was merged in and deleted 7 Nov 2026.
//
// Same two rules as lib/portal.ts, because a non-employee reads this surface:
//   1. WHITELIST every field that leaves this module. The account row carries call prep, scores
//      and outreach provenance; the questionnaire gets name, company, email, website, language.
//   2. The token is the whole authentication. Long, random, resolved server-side; a bad token is
//      a plain 404 that never confirms the URL shape is real.

import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { asQuestionSet, type QuestionSet } from "@/lib/onboarding/questions";

/**
 * The address a prospect opens. Always the public hub, whichever machine minted the link: a link
 * copied on the Mac must not say 127.0.0.1. Production is the last-resort fallback on purpose.
 */
export const PUBLIC_HUB_URL = (process.env.NEXT_PUBLIC_SITE_URL || process.env.HUB_URL || "https://hub.yourbrand.example")
  .replace(/\/+$/, "")
  .replace(/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/, "https://hub.yourbrand.example");

export function questionnaireUrl(token: string): string {
  return `${PUBLIC_HUB_URL}/q/${token}`;
}

export type QLang = "en" | "sv";

export interface QuestionnaireAccount {
  id: string;
  name: string;
  company: string | null;
  email: string | null;
  website: string | null;
  language: QLang;
  /** Which questions the link shows (migration 0056). */
  set: QuestionSet;
  linkCreatedAt: string | null;
  submittedAt: string | null;
  submissionId: string | null;
  /** Question id → the answer they already gave before the sale. Those questions are not shown. */
  prefill: Record<string, string>;
  /** Languages already submitted. A brand link takes one per language; a full link takes one. */
  submittedLangs: QLang[];
}

export interface QuestionnaireState extends QuestionnaireAccount {
  token: string | null;
}

const COLS =
  "id, name, company, email, website, language, onboarding_token, onboarding_link_created_at, onboarding_submission_id, onboarding_submitted_at, onboarding_set, onboarding_submitted_langs, onboarding_prefill";

type Row = {
  id: string;
  name: string;
  company: string | null;
  email: string | null;
  website: string | null;
  language: string | null;
  onboarding_token: string | null;
  onboarding_link_created_at: string | null;
  onboarding_submission_id: string | null;
  onboarding_submitted_at: string | null;
  onboarding_set: string | null;
  onboarding_submitted_langs: string[] | null;
  onboarding_prefill: Record<string, string> | null;
};

function toState(r: Row): QuestionnaireState {
  return {
    id: r.id,
    name: r.name,
    company: r.company,
    email: r.email,
    website: r.website,
    // Swedish only when the account says so; English is the fallback, never a guess.
    language: r.language === "sv" ? "sv" : "en",
    set: asQuestionSet(r.onboarding_set),
    prefill: Object.fromEntries(Object.entries(r.onboarding_prefill ?? {}).filter(([, v]) => typeof v === "string" && v.trim())),
    linkCreatedAt: r.onboarding_link_created_at,
    submittedAt: r.onboarding_submitted_at,
    submissionId: r.onboarding_submission_id,
    submittedLangs: (r.onboarding_submitted_langs ?? []).filter((l): l is QLang => l === "en" || l === "sv"),
    token: r.onboarding_token,
  };
}

/** 24 random bytes, base64url: 32 URL-safe characters. The link is the credential. */
export function newOnboardingToken(): string {
  return randomBytes(24).toString("base64url");
}

/** Anything that is not exactly token-shaped is a probe, not a typo. Checked before any query. */
export function looksLikeToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{32}$/.test(token);
}

/** Resolve a public token to the whitelisted account, or null (caller renders a plain 404). */
export async function resolveQuestionnaire(token: string): Promise<QuestionnaireAccount | null> {
  if (!looksLikeToken(token)) return null;
  const { data, error } = await db.from("accounts").select(COLS).eq("onboarding_token", token).maybeSingle();
  if (error || !data) return null;
  const state = toState(data as Row);
  // The token is never handed back to the public page; it already has it in the URL.
  const { token: _token, ...account } = state;
  void _token;
  return account;
}

/** Admin side: the account's questionnaire status, token included. */
export async function getQuestionnaireState(accountId: string): Promise<QuestionnaireState | null> {
  const { data, error } = await db.from("accounts").select(COLS).eq("id", accountId).maybeSingle();
  if (error || !data) return null;
  return toState(data as Row);
}

/**
 * Mint the account's link. Generated once and never rotated here: rotating would kill a link that
 * is already sitting in someone's inbox. The unique partial index in 0048 is the backstop.
 */
export async function mintOnboardingLink(accountId: string): Promise<{ token: string; created: boolean } | null> {
  const { data, error } = await db.from("accounts").select("id, onboarding_token").eq("id", accountId).maybeSingle();
  if (error || !data) return null;
  const existing = (data as { onboarding_token: string | null }).onboarding_token;
  if (existing) return { token: existing, created: false };
  const token = newOnboardingToken();
  const { error: upErr } = await db
    .from("accounts")
    .update({ onboarding_token: token, onboarding_link_created_at: new Date().toISOString() })
    .eq("id", accountId);
  if (upErr) throw new Error(upErr.message);
  return { token, created: true };
}

/** Whether this link still takes a submission in `lang`. */
export function canSubmit(account: QuestionnaireAccount, lang: QLang): boolean {
  if (account.set === "brand") return !account.submittedLangs.includes(lang);
  return !account.submittedAt;
}

/**
 * Record the submission back on the account, plus any contact details the form filled in. A brand
 * link's second language moves onboarding_submission_id to the newest submission; the first one
 * stays in `submissions`.
 */
export async function markSubmitted(
  account: QuestionnaireAccount,
  submissionId: string,
  lang: QLang,
  details: { email?: string | null; website?: string | null },
): Promise<void> {
  const accountId = account.id;
  const patch: Record<string, unknown> = {
    onboarding_submission_id: submissionId,
    onboarding_submitted_at: new Date().toISOString(),
    onboarding_submitted_langs: [...new Set([...account.submittedLangs, lang])],
  };
  if (details.email) patch.email = details.email;
  if (details.website) patch.website = details.website;
  const { error } = await db.from("accounts").update(patch).eq("id", accountId);
  if (error) throw new Error(error.message);
}
