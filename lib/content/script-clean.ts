import { spaceSentences } from "@/lib/content/caption-adapt";

/** Strip the model's scaffolding from raw script output. Shared client + server. */
export function extractScript(output: string): string {
  let text = output;
  // Remove <script_development>...</script_development> thinking block
  text = text.replace(/<script_development>[\s\S]*?<\/script_development>/gi, "");
  // Remove everything after the last --- (hook variants, notes, etc.)
  const dashIdx = text.lastIndexOf("\n---");
  if (dashIdx !== -1) text = text.slice(0, dashIdx);
  // Remove any **SCRIPT** (...) metadata line (any variant)
  text = text.replace(/^\*{0,2}SCRIPT\*{0,2}\s*\(.*?\)\s*$/gim, "");
  // Remove (Input Source: ... ) summary lines
  text = text.replace(/^\(Input Source:.*?\)\s*$/gim, "");
  // Remove leading ---
  text = text.replace(/^-{3,}\s*/gm, "");
  return text.trim();
}

export interface ScriptOutput {
  script: string;    // the clean spoken script
  drewFrom: string;  // the skill's context self-report ("" if the tags weren't present)
}

/**
 * Parse the short-form skill's `<script>` / `<context_report>` output. Falls back to the legacy
 * `extractScript` scrub when the tags are absent (older prompt, or the non-short-form formats that
 * still use buildScriptPrompt), so nothing is lost.
 */
export function parseScriptOutput(output: string): ScriptOutput {
  const scriptMatch = output.match(/<script>([\s\S]*?)<\/script>/i);
  const reportMatch = output.match(/<context_report>([\s\S]*?)<\/context_report>/i);
  const script = scriptMatch ? scriptMatch[1].trim() : extractScript(output);
  let drewFrom = "";
  if (reportMatch) {
    const m = reportMatch[1].match(/drew_from:\s*([\s\S]*)/i);
    drewFrom = (m ? m[1] : reportMatch[1]).trim();
  }
  return { script, drewFrom };
}

export interface BrollOutput {
  blocks: { index: number; text: string }[];   // rewritten on-screen text, in order
  caption: string;                              // value caption
}

/**
 * Parse the b-roll engine's `=== ON-SCREEN TEXT === / === CAPTION ===` output into
 * structured blocks + caption. Tolerant of stray preamble around the markers; if the
 * markers are missing entirely, the whole output is treated as the caption so nothing
 * is silently lost.
 */
export function parseBrollOutput(output: string): BrollOutput {
  const text = output.trim();
  // Preferred format: the caption inside <caption>...</caption> tags (merged 19 Caption.md prompt).
  // The model no longer emits on-screen blocks — Adam writes those by hand — so this is caption-only.
  const tagMatch = text.match(/<caption>([\s\S]*?)<\/caption>/i);
  if (tagMatch) return { blocks: [], caption: spaceSentences(tagMatch[1]) };

  const capMatch = text.match(/={2,}\s*CAPTION\s*={2,}/i);
  const osMatch = text.match(/={2,}\s*ON[-\s]?SCREEN(?:\s*TEXT)?\s*={2,}/i);

  let blocksRaw = "";
  let caption = "";
  if (capMatch) {
    caption = text.slice(capMatch.index! + capMatch[0].length).trim();
    const start = osMatch ? osMatch.index! + osMatch[0].length : 0;
    blocksRaw = text.slice(start, capMatch.index).trim();
  } else {
    // No caption marker — treat everything after an on-screen marker (or all of it) as caption.
    caption = osMatch ? text.slice(osMatch.index! + osMatch[0].length).trim() : text;
  }

  const blocks: { index: number; text: string }[] = [];
  for (const line of blocksRaw.split("\n")) {
    const m = line.match(/^\s*\[(\d+)\]\s*(.+)$/);
    if (m && m[2].trim()) blocks.push({ index: blocks.length, text: m[2].trim() });
    else if (!m && line.trim() && !/^={2,}/.test(line)) {
      // Unnumbered non-empty line inside the on-screen section — keep it as a block.
      blocks.push({ index: blocks.length, text: line.trim() });
    }
  }
  return { blocks, caption: spaceSentences(caption) };
}
