// Generates tailored call prep for a booked interview: real research + ego-openers + story
// questions (the podcast side) + discovery questions (the sell side) + the anchor question.
// Grounded in whatever we can pull about the prospect (their site text if reachable) so the
// questions are specific, never generic. $0 via `claude -p`.

import { runClaude, extractJson, JSON_CONTRACT } from "./claude";
import { extractAccentFromHtml } from "./email-brand";
import type { EmailProspect, CallPrep } from "./email-types";

/** Best-effort fetch of a site's homepage → visible text (for questions) + brand accent (for
 *  captions). One fetch, both outputs. Never throws. */
export async function fetchSite(url: string | null): Promise<{ text: string; accent: string | null }> {
  if (!url) return { text: "", accent: null };
  const full = /^https?:\/\//.test(url) ? url : `https://${url}`;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 12_000);
    const res = await fetch(full, { signal: ctrl.signal, headers: { "user-agent": "Mozilla/5.0 BjoornBot" } });
    clearTimeout(t);
    if (!res.ok) return { text: "", accent: null };
    const html = await res.text();
    const accent = extractAccentFromHtml(html.slice(0, 400_000));
    const text = html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&[a-z]+;/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    return { text: text.slice(0, 4000), accent };
  } catch {
    return { text: "", accent: null };
  }
}

const ANCHOR = "If you could fix one thing about the business right now, what would it be?";

export async function generateCallPrep(p: EmailProspect): Promise<CallPrep> {
  const lang = p.language === "sv" ? "Swedish" : "English";
  const { text: site, accent } = await fetchSite(p.website || p.company_domain);

  const prompt =
`Adam is about to record a 20–30 minute interview with a founder for his content series, then transition it into a sales conversation (the "Interview Method"). Prepare him for THIS specific person so nothing is generic.

# The founder
name: ${p.full_name ?? "?"}
role: ${p.title ?? "?"}
company: ${p.company ?? "?"}
industry: ${p.industry ?? "?"}
website: ${p.website ?? p.company_domain ?? "?"}
location: ${p.location ?? "?"}
${p.linkedin_url ? `linkedin: ${p.linkedin_url}` : ""}
${site ? `\n# Their website text (use it — reference real specifics)\n${site}` : ""}

Write call prep in ${lang}. Be SPECIFIC to them — reference real things from their site/company, never generic filler.

Return ONLY this JSON:
{
 "research_notes": "3–5 sentences: who they are, what they've built, the angle worth exploring, anything Adam should know.",
 "ice_breakers": ["2–3 genuine opener lines about their journey/what they built — real, not flattery"],
 "interview_questions": ["6–9 story/background/journey questions for the recorded interview — their origin, key decisions, what they've built, where the industry's heading. These make good content."],
 "discovery_questions": ["4–6 business questions to surface pain — goals, what's working/not, growth blockers, how they currently get attention/leads/clients."],
 "anchor_question": "The ONE transition question to drop ~75% through, phrased naturally for them (base it on: '${ANCHOR}')."
}${JSON_CONTRACT}`;

  try {
    const raw = await runClaude({ prompt, noMcp: true, timeoutMs: 90_000 });
    const parsed = extractJson<Partial<CallPrep>>(raw);
    return {
      research_notes: parsed.research_notes ?? "",
      ice_breakers: arr(parsed.ice_breakers),
      interview_questions: arr(parsed.interview_questions),
      discovery_questions: arr(parsed.discovery_questions),
      anchor_question: parsed.anchor_question || ANCHOR,
      accent_color: accent,
      generated_at: new Date().toISOString(),
    };
  } catch {
    return {
      research_notes: `Interview with ${p.full_name ?? p.company ?? "the founder"}${p.company ? ` of ${p.company}` : ""}. (Auto-prep unavailable — research manually.)`,
      ice_breakers: [],
      interview_questions: [
        "How did you get started — what's the origin story of the company?",
        "What was the hardest decision you've had to make building it?",
        "What's working really well in your space right now, and what's changing?",
      ],
      discovery_questions: [
        "What are you focused on growing over the next 6–12 months?",
        "How do you currently get in front of new clients?",
        "What's the biggest bottleneck to growing faster right now?",
      ],
      anchor_question: ANCHOR,
      accent_color: accent,
      generated_at: new Date().toISOString(),
    };
  }
}

function arr(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0) : [];
}
