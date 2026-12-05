import fs from "fs";
import path from "path";
import { vaultPath } from "@/lib/runtime";

const VAULT = vaultPath();

/**
 * The Sales Book reads straight from the vault so the page and the KB never drift.
 * Adam edits the playbook in Obsidian (or /sales-trainer updates it) and the tab follows.
 */
export const SALES_BOOK_PATH = "Adam/Knowledge Base/Sales Call Playbook.md";

export function readSalesBook(): { content: string; updated_at: string } | null {
  return readVaultDoc(SALES_BOOK_PATH);
}

/**
 * The 6-Phase call framework: Frame → 1.5 Interview → Diagnose → Amplify the pain → Their dream →
 * Offer the concept. This is the structure a discovery call actually runs on, including the
 * standing rules that don't live in the playbook (Phase 1.5 goes first, always; personal brand → 3
 * story questions, company → 2; never put the confrontation before their own numbers).
 */
export const SALES_FRAMEWORK_PATH = "Business/Brand Marketing/Outreach & Sales/Sales Structure & Questions.md";

function readVaultDoc(rel: string): { content: string; updated_at: string } | null {
  const abs = path.join(VAULT, rel);
  if (!fs.existsSync(abs)) return null;
  return {
    content: fs.readFileSync(abs, "utf8"),
    updated_at: fs.statSync(abs).mtime.toISOString(),
  };
}

/**
 * Optional override for the interview-question categories (the clip-oriented A–H list).
 *
 * If this file exists in the vault it wins over the default baked into lib/call-prep.ts — same
 * principle as everything else here: Adam's frameworks belong in Obsidian, not in TypeScript. The
 * default is only a starting point until he wants to edit it.
 */
export const INTERVIEW_CATEGORIES_PATH =
  "Business/Brand Marketing/Outreach & Sales/Interview Questions — framework.md";

/**
 * Adam's own discovery-call sheet — the compact bullet outline he actually reads on the call.
 *
 * The generated Call-1 plan is the PREPARATION; this is the DELIVERABLE. He wrote it by hand and it
 * lives in the vault, so the same rule as the framework applies: it is read live, never hardcoded.
 * Edit the template in Obsidian and every prospect generated afterwards follows it.
 *
 * Everything in square brackets is a slot to fill for the specific prospect. Everything else is
 * fixed and must come through byte-identical (translated as a whole when the prospect is English).
 */
export const DISCOVERY_TEMPLATE_PATH = "Business/Potential Clients/Discovery call template.md";

export function readDiscoveryTemplate(): { content: string; updated_at: string } | null {
  return readVaultDoc(DISCOVERY_TEMPLATE_PATH);
}

export function readInterviewCategories(): string | null {
  return readVaultDoc(INTERVIEW_CATEGORIES_PATH)?.content ?? null;
}

export interface SalesFramework {
  /** The 6-Phase call structure — the shape of the call. */
  structure: { path: string; content: string; updated_at: string } | null;
  /** The playbook — Stage 0–6, the wider process around the calls. Authoritative on conflict. */
  playbook: { path: string; content: string; updated_at: string } | null;
}

/**
 * Load Adam's sales process from the vault.
 *
 * Read live, never hardcoded: the phases, the questions and the rules are HIS, and when he edits
 * them in Obsidian the next call plan has to follow. Baking a phase structure into TypeScript is
 * how you end up generating last month's process — and worse, how one prospect's plan (Vilgot's)
 * silently becomes the template for everyone.
 */
export function loadSalesFramework(): SalesFramework {
  const structure = readVaultDoc(SALES_FRAMEWORK_PATH);
  const playbook = readVaultDoc(SALES_BOOK_PATH);
  return {
    structure: structure ? { path: SALES_FRAMEWORK_PATH, ...structure } : null,
    playbook: playbook ? { path: SALES_BOOK_PATH, ...playbook } : null,
  };
}
