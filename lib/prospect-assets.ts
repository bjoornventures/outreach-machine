// Brand assets for a prospect — the layer that has to exist before a concept means anything.
//
// This mirrors client onboarding, with one deliberate difference. Onboarding gets its material from
// the 40-question questionnaire the client fills in. A prospect hasn't signed, so you can't send
// them a questionnaire — you research it. Everything here is written from what can be found: the
// LinkedIn/company scrape, their website, the Call-1 transcript, and whatever is already in their
// KB. That's exactly how the Clientco set was built by hand.
//
// The onboarding questions still earn their keep: they're passed to every prompt as a COMPLETENESS
// CHECKLIST. Not questions to answer — a list of what a finished brand picture contains, so a
// researched version doesn't quietly skip the things a questionnaire would have forced.
//
// Order matters. Each document is written with the previous ones in context, and the Brand Blueprint
// is the synthesis of all of them. The blueprint is what the concept site presents — the site is a
// presentation layer, never the place the thinking happens.

import { runClaude } from "./claude";
import { buildAccountBrief } from "./asset-gen";
import { fetchSite } from "./email-callprep";
import { messageContext } from "./templates";
import { writeContextDoc, readContextDoc } from "./prospect-vault";
import { renderQuestionsForPrompt } from "./onboarding/questions";
import { findCallTranscriptFor } from "./concept";
import { researchLinksBrief } from "./research-links";
import type { Account, ProspectAssetKey } from "./tracking-types";

export type { ProspectAssetKey };

/**
 * The chain, in dependency order. `needs` names the documents fed into this one's prompt — that's
 * what makes the blueprint a synthesis rather than a sixth independent essay.
 */
export const ASSET_CHAIN: { key: ProspectAssetKey; needs: ProspectAssetKey[]; instructions: string }[] = [
  {
    key: "Research",
    needs: [],
    instructions: `Write the research file: everything factual known about this company and this person.

Sections:
- **Vad de gör** / What they do — the business in plain terms, including how they actually make money.
- **Marknaden** / The market — the state of their category right now, with the specifics that matter to them.
- **Konkurrenter** / Competitors — name real ones, and say what each is doing about visibility.
- **Vad de redan sagt publikt** / What they've already said publicly — direct quotes where you have them. This is gold: you quote it back rather than asking them to repeat it.
- **Nuvarande synlighet** / Current visibility — what they publish today, where, how often, how it performs.
- **Öppna frågor** / Open questions — what you could NOT establish and would have to ask.

Rule: never state a fact that isn't in the material. Anything you're inferring, mark as an inference.
An honest "unknown" in Open questions is worth more than a confident guess — this file is read
before a sales call and a wrong "fact" said out loud costs the deal.`,
  },
  {
    key: "Brand Map",
    needs: ["Research"],
    instructions: `Write the Brand Map: the brand knowledge base everything downstream is written from.

Sections: Business model · Founder story and why this person specifically · What they sell and to
whom · Their stated values · Positioning today (how the market currently sees them) · Proof and
credibility they already hold · Tone of voice as it currently reads · What's missing.

Ground every claim in the research. Where a questionnaire would have asked something you can't
answer from public material, say so in "What's missing" rather than filling it in.`,
  },
  {
    key: "ICP",
    needs: ["Research", "Brand Map"],
    instructions: `Write the ICP: who they should be talking to.

For each of 2–3 segments: who they are, the job title/role, what they're actually trying to achieve,
what stops them, where their attention already is, what they need to believe before buying, and the
objection they raise last. Then: who is NOT the customer, and why — an ICP without an exclusion is
just a description of everyone.`,
  },
  {
    key: "Communication Guidelines",
    needs: ["Brand Map", "ICP"],
    instructions: `Write the communication guidelines: how this brand sounds.

Sections: Voice in three adjectives with a sentence each · What they always sound like · What they
never sound like · Vocabulary they own (their words, from their own material) · Words to avoid ·
Sentence rhythm and length · How they handle the camera · Three example lines rewritten from their
current material to show the difference.

Be concrete enough that someone else could write a post in this voice from this file alone.`,
  },
  {
    key: "Offer",
    needs: ["Brand Map", "ICP"],
    instructions: `Write the offer document: what they sell, sharpened.

Sections: The offer in one sentence · What the buyer actually gets · The outcome they're really
buying (not the deliverable — the thing money can't buy) · Why them and not a competitor · Proof ·
The objections that come up and how the offer answers them.`,
  },
  {
    key: "Brand Blueprint",
    needs: ["Research", "Brand Map", "ICP", "Communication Guidelines", "Offer"],
    instructions: `Write the Brand Blueprint — the synthesis. This is the document the concept site
presents, so it carries the actual thinking. Follow this structure exactly:

# 1. Brand Foundation (Why)
## Brand Narrative — the story of this company, told the way it should be told publicly.
## Brand Purpose — why it exists beyond the revenue.
## Brand Vision — three horizons: 6 months, 12 months, 24 months. Each gets a name and a paragraph.
## Unique Selling Propositions — 3–5, each with a name and a paragraph. Real differentiators, not adjectives.

# 2. Brand Message (What)
## The roles — if there are several brands/products, what each one is FOR.
## Content pillars — 3–5, each named, with what it covers, who it's for, and what it proves.
## Current content performance — honest read of what they publish today.
## The future narrative — what the market should say about them in twelve months.
## Themes and formats — the recurring formats that carry the pillars.

# 3. Distribution
Where this goes: channels, cadence, what's native to each, what gets repurposed from what.

# 4. Process Flow (How)
Numbered phases from signing to running. Each phase: what happens, who does it, what comes out.
Be concrete about the recording day and about who writes what.

# 5. Timeline (When)
30 days / 90 days / 180 days. What is true at each point, in outcomes, not activities.

Then a short "What isn't locked yet" section: the decisions that need THEM in the room. Naming those
is a strength — it shows the plan is real and it gives the second call its agenda.`,
  },
];

/** Everything the model knows about a prospect, assembled once and reused across the chain. */
async function buildProspectContext(account: Account): Promise<string> {
  const [crmBrief, site] = await Promise.all([
    buildAccountBrief(account),
    fetchSite(account.website),
  ]);

  const parts = [crmBrief];

  const snapshot = account.profile_snapshot as Record<string, unknown> | null;
  if (snapshot) {
    parts.push(`## Their LinkedIn / company profile (scraped)\n${JSON.stringify(snapshot, null, 1).slice(0, 20000)}`);
  }
  if (site.text) parts.push(`## Their website text\n${site.text}`);

  // What the Dream 100 outreach already found and promised (audit, Loom, the thread), and any links
  // Adam added for research. 11 Nov 2026, Tage Vik: the chain was written from the website alone.
  if (account.contact_id) {
    const { dream100Brief } = await import("./call-prep");
    const d100 = await dream100Brief(account.contact_id).catch(() => "");
    if (d100) parts.push(d100);
  }
  const links = researchLinksBrief((account as unknown as { research_links?: unknown }).research_links);
  if (links) parts.push(links);

  // The Call-1 transcript is the single most valuable input when it exists: their real words about
  // their real problem, which is what stops the blueprint reading like a template.
  const call = findCallTranscriptFor({
    full_name: account.name,
    company: account.company,
  });
  if (call?.transcript) {
    parts.push(`## Call-1 transcript — their own words (${call.date})\n${call.transcript.slice(0, 30000)}`);
  }

  return parts.join("\n\n").slice(0, 120000);
}

/** Load the already-generated documents this one depends on, from the vault. */
function loadDependencies(account: Account, needs: ProspectAssetKey[]): string {
  const docs = needs
    .map((n) => ({ name: n, content: readContextDoc(account, n) }))
    .filter((d) => d.content);
  if (!docs.length) return "";
  return docs.map((d) => `### ${d.name}\n${(d.content ?? "").slice(0, 14000)}`).join("\n\n");
}

/**
 * Generate ONE document in the chain and write it to the prospect's `_context/` folder.
 * Returns the markdown. Individually callable so a single document can be regenerated without
 * re-running the whole chain.
 */
export async function generateProspectAsset(
  account: Account,
  key: ProspectAssetKey,
  context?: string
): Promise<string> {
  const step = ASSET_CHAIN.find((s) => s.key === key);
  if (!step) throw new Error(`unknown asset: ${key}`);

  const lang: "sv" | "en" = account.language === "sv" ? "sv" : "en";
  const ctx = context ?? (await buildProspectContext(account));
  const deps = loadDependencies(account, step.needs);
  const who = account.company ?? account.name;

  const prompt =
`You are writing brand strategy documents for a prospect of Adam Bjöörn (Bjoorn Ventures,
done-for-you organic social content). These are built BEFORE they sign, from research rather than
from a questionnaire — Adam brings them to the second call as the concept.

Write the entire document in ${lang === "sv" ? "SWEDISH (svenska)" : "ENGLISH"}.

# Adam's offer, positioning and voice
${messageContext().slice(0, 4000)}

# Completeness checklist
These are the questions a signed client answers during onboarding. You are NOT answering them and
you must NOT reproduce them. Use them only to check that the picture you're painting is complete,
and to notice what you genuinely cannot know from research:
${renderQuestionsForPrompt(lang).slice(0, 6000)}

# Everything known about the prospect
${ctx}

${deps ? `# Documents already written for them — build on these, don't contradict them\n${deps}\n` : ""}
# Your task: write "${key}" for ${who}
${step.instructions}

Output ONLY the markdown document. Start with a level-1 heading. No preamble, no commentary, no
code fences around the whole thing. Write in full prose — this is read by a person before a sales
call, not parsed by a machine.`;

  const raw = await runClaude({ prompt, noMcp: true, timeoutMs: 300_000 });
  const markdown = stripFence(raw).trim();

  const body = `---
type: prospect-asset
asset: ${key}
prospect: ${who}
language: ${lang}
generated: ${new Date().toISOString().slice(0, 10)}
---

${markdown}
`;
  writeContextDoc(account, key, body);
  return markdown;
}

/** The model occasionally wraps the whole document in a fence despite being told not to. */
function stripFence(s: string): string {
  const t = s.trim();
  const m = /^```(?:markdown|md)?\n([\s\S]*)\n```$/.exec(t);
  return m ? m[1] : t;
}

/**
 * Run the whole chain in order.
 *
 * Sequential on purpose — each document is written with the previous ones in context, and running
 * them in parallel would produce six documents that don't know about each other. It also keeps the
 * machine usable: `claude -p` is capped at 2 concurrent and these are long runs.
 *
 * `onStep` reports progress so the durable-job UI can show which document is being written.
 */
export async function generateAllProspectAssets(
  account: Account,
  onStep?: (key: ProspectAssetKey, index: number, total: number) => void
): Promise<{ generated: ProspectAssetKey[]; failed: { key: ProspectAssetKey; error: string }[] }> {
  const context = await buildProspectContext(account);
  const generated: ProspectAssetKey[] = [];
  const failed: { key: ProspectAssetKey; error: string }[] = [];

  for (const [i, step] of ASSET_CHAIN.entries()) {
    onStep?.(step.key, i, ASSET_CHAIN.length);
    try {
      await generateProspectAsset(account, step.key, context);
      generated.push(step.key);
    } catch (e) {
      // Keep going: a failed ICP shouldn't cost you the blueprint. The failure is reported so the
      // UI can offer a retry on that one document.
      failed.push({ key: step.key, error: e instanceof Error ? e.message : "generation failed" });
    }
  }

  return { generated, failed };
}
