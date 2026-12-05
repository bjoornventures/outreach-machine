// Client-side per-platform caption adaptation (mirrors the rules used in the Scheduler).

const PLATFORM_RULES: Record<string, { maxChars: number; sentences: number | null; hashtags: number }> = {
  instagram: { maxChars: 2000, sentences: null, hashtags: 12 },
  tiktok:    { maxChars: 130,  sentences: 2,    hashtags: 4  },
  youtube:   { maxChars: 1800, sentences: null, hashtags: 4  },
  linkedin:  { maxChars: 1500, sentences: null, hashtags: 0  },
  facebook:  { maxChars: 500,  sentences: null, hashtags: 2  },
  x:         { maxChars: 250,  sentences: 1,    hashtags: 1  },
};

function firstSentences(text: string, n: number): string {
  const parts: string[] = [];
  let buf = "";
  for (const ch of text) {
    buf += ch;
    if ((ch === "." || ch === "!" || ch === "?") && buf.trim()) {
      parts.push(buf.trim()); buf = "";
      if (parts.length >= n) break;
    }
  }
  if (parts.length < n && buf.trim()) parts.push(buf.trim());
  return parts.join(" ").trim();
}

function trimChars(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return (sp > 0 ? cut.slice(0, sp) : cut).trimEnd() + "…";
}

/**
 * Readability: every sentence on its own line with a blank line between — a caption
 * must never render as one dense block. Single line-wraps inside a paragraph are
 * unwrapped first, then sentences are split on end punctuation followed by a
 * capital/digit/quote/emoji so decimals ("3.5") and lowercase abbreviations survive.
 */
export function spaceSentences(text: string): string {
  return text
    .split(/\n{2,}/)
    .map(par => par.replace(/\s*\n\s*/g, " ").trim())
    .filter(Boolean)
    .flatMap(par => par.split(/(?<=[.!?…]["')\]]*)\s+(?=[\p{Lu}\d"'(«]|\p{Extended_Pictographic})/u))
    .map(s => s.trim())
    .filter(Boolean)
    .join("\n\n");
}

/** Extract the <caption> body, then adapt to each platform's limits. */
export function adaptCaption(rawAgentOutput: string, platforms: string[]): Record<string, string> {
  const m = rawAgentOutput.match(/<caption>([\s\S]*?)<\/caption>/i);
  const captionText = m ? m[1].trim() : rawAgentOutput.trim();

  const tags = (captionText.match(/(^|\s)(#[\p{L}\p{N}_]+)/giu) ?? []).map(t => t.trim());
  const bodyOnly = captionText.replace(/(^|\s)(#[\p{L}\p{N}_]+)/giu, "").replace(/\s+\n/g, "\n").trim();

  const out: Record<string, string> = {};
  for (const p of platforms) {
    const rule = PLATFORM_RULES[p] ?? PLATFORM_RULES.instagram;
    let body = spaceSentences(rule.sentences ? firstSentences(bodyOnly, rule.sentences) : bodyOnly);
    const pickedTags = tags.slice(0, rule.hashtags);
    const tagStr = pickedTags.length ? "\n\n" + pickedTags.join(" ") : "";
    body = trimChars(body, rule.maxChars - tagStr.length);
    if (p === "x" && (body + tagStr).length > 280) body = trimChars(body, 280 - tagStr.length);
    out[p] = (body + tagStr).trim();
  }
  return out;
}
