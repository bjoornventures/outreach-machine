import fs from "fs";
import path from "path";

export interface VoiceContext {
  brandMap: string;
  icp: string;
  kb: string;
  story: string;       // Storyboard
  lifeStory: string;   // Life Story (distinct from Storyboard)
  comms: string;
  neverSay: string;
  commonEnemy: string;
  strategy: string;
  offers: string;
}

function readFile(p: string): string {
  try { return fs.readFileSync(p, "utf8"); } catch { return ""; }
}

/** Read the first file in `dir` whose name contains ANY pattern (case-insensitive),
 *  optionally excluding names that contain an `avoid` substring. */
function find(dir: string, patterns: string[], avoid?: string): string {
  try {
    const files = fs.readdirSync(dir);
    for (const pat of patterns) {
      const match = files.find(f => {
        const lower = f.toLowerCase();
        if (avoid && lower.includes(avoid.toLowerCase())) return false;
        return lower.includes(pat.toLowerCase());
      });
      if (match) return readFile(path.join(dir, match));
    }
  } catch {}
  return "";
}

export function loadClientVoiceContext(contextDir: string): VoiceContext {
  return {
    brandMap:    find(contextDir, ["Brand Map", "BrandMap"]),
    icp:         find(contextDir, ["ICP"]),
    kb:          find(contextDir, ["Knowledge Base", "KnowledgeBase"]),
    // "Storyboard" first, explicitly avoiding "Life Story".
    story:       find(contextDir, ["Storyboard", "Story Board"], "life"),
    lifeStory:   find(contextDir, ["Life Story", "LifeStory"]),
    comms:       find(contextDir, ["Communication", "Comms"]),
    neverSay:    find(contextDir, ["Never Say", "NeverSay", "Never"]),
    commonEnemy: find(contextDir, ["Common Enemy", "Enemy"]),
    strategy:    find(contextDir, ["Strategy"]),
    offers:      find(contextDir, ["Offer"]),
  };
}
