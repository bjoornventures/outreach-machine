import { readFileSync, readdirSync } from "fs";
import path from "path";
import { vaultPath } from "@/lib/runtime";

const VAULT = vaultPath();
const BV_CONTEXT = path.join(VAULT, "Business/BV context");
const OUTREACH = path.join(VAULT, "Business/Brand Marketing/Outreach & Sales");

function readFirst(dir: string, patterns: string[]): string {
  try {
    const files = readdirSync(dir);
    for (const pat of patterns) {
      const match = files.find((f) => f.toLowerCase().includes(pat.toLowerCase()));
      if (match) return readFileSync(path.join(dir, match), "utf8");
    }
  } catch {}
  return "";
}

export interface OutreachContext {
  icp: string;
  positioning: string;
  offer: string;
  salesApproach: string;
  messageNuggets: string;
  linkedinOutreach: string;
}

let cached: OutreachContext | null = null;

/** Load Adam's ICP + positioning + message templates from the Obsidian vault (cached). */
export function loadOutreachContext(): OutreachContext {
  if (cached) return cached;
  cached = {
    icp: readFirst(BV_CONTEXT, ["Ideal Costumer", "Ideal Customer", "ICP"]),
    positioning: readFirst(BV_CONTEXT, ["Positioning"]),
    offer: readFirst(BV_CONTEXT, ["Offer"]),
    salesApproach: readFirst(BV_CONTEXT, ["Sales and Outreach", "Sales"]),
    messageNuggets: readFirst(OUTREACH, ["Communication - nuggets", "Communication", "nuggets"]),
    linkedinOutreach: readFirst(OUTREACH, ["LinkedIn Outreach"]),
  };
  return cached;
}

/** Compact context block for scoring prompts (ICP + positioning + offer). */
export function scoringContext(): string {
  const c = loadOutreachContext();
  return [
    c.icp && `# ICP\n${c.icp}`,
    c.positioning && `# Positioning\n${c.positioning}`,
    c.offer && `# Offer\n${c.offer}`,
  ].filter(Boolean).join("\n\n---\n\n").slice(0, 12000);
}

/** Compact context block for DM generation (templates + voice + offer). */
export function messageContext(): string {
  const c = loadOutreachContext();
  return [
    c.linkedinOutreach && `# LinkedIn Outreach playbook\n${c.linkedinOutreach}`,
    c.messageNuggets && `# Message templates & objection nuggets\n${c.messageNuggets}`,
    c.positioning && `# Positioning\n${c.positioning}`,
  ].filter(Boolean).join("\n\n---\n\n").slice(0, 12000);
}
