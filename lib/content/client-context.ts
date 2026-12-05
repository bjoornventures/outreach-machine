import path from "path";
import fs from "fs";
import { vaultPath } from "@/lib/runtime";

const VAULT = vaultPath();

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

/** Locate a client's `_context` folder by fuzzy-matching the vault Clients dir. */
function contextDir(clientName: string): string {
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

/**
 * A condensed brand brief (Brand Map + ICP) for scoring how well a competitor video
 * fits the client's brand. Returns "" if no context folder is found.
 */
export function loadClientBrief(clientName: string, perDocChars = 1400): string {
  const dir = contextDir(clientName);
  if (!dir) return "";
  const brandMap = findContextFile(dir, ["Brand Map", "BrandMap", "Strategy"]).slice(0, perDocChars);
  const icp = findContextFile(dir, ["ICP"]).slice(0, perDocChars);
  const parts: string[] = [];
  if (brandMap) parts.push(`BRAND / POSITIONING:\n${brandMap}`);
  if (icp) parts.push(`IDEAL AUDIENCE (ICP):\n${icp}`);
  return parts.join("\n\n");
}

export interface ClientContext {
  brandMap: string; icp: string; kb: string;
  story: string; comms: string; offers: string;
}

/**
 * Full client context (Brand Map, ICP, Knowledge Base, Story, Comms, Offers) from the
 * vault. Shared by the concept engine; the script builder reads the same files. Blanks
 * for anything missing.
 */
export function loadClientContext(clientName: string): ClientContext {
  const dir = contextDir(clientName);
  return {
    brandMap: findContextFile(dir, ["Brand Map", "BrandMap"]),
    icp:      findContextFile(dir, ["ICP"]),
    kb:       findContextFile(dir, ["Knowledge Base", "KnowledgeBase"]),
    story:    findContextFile(dir, ["Storyboard", "Story"]),
    comms:    findContextFile(dir, ["Communication", "Comms"]),
    offers:   findContextFile(dir, ["Offer"]),
  };
}

/** Render context as a compact prompt block. `(not provided)` for missing files. */
export function contextToPromptBlock(c: ClientContext, perDocChars = 2500): string {
  const row = (label: string, v: string) => `## ${label}\n${(v || "").trim().slice(0, perDocChars) || "(not provided)"}`;
  return [
    row("Brand Map", c.brandMap),
    row("ICP (audience)", c.icp),
    row("Knowledge Base", c.kb),
    row("Story", c.story),
    row("Communication guidelines", c.comms),
    row("Offers", c.offers),
  ].join("\n\n");
}
