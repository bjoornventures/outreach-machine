import { db } from "@/lib/db";
import { runClaude, extractJson, JSON_CONTRACT } from "@/lib/claude";
import { loadVaultContext, contextToPromptBlock } from "@/lib/vault-context";
import type { Account, AssetType, KbEntry, MarketingOverview, Meeting } from "@/lib/tracking-types";

/** Everything the model should know about an account, assembled once. */
export async function buildAccountBrief(account: Account): Promise<string> {
  const [{ data: kbRows }, { data: meetingRows }, { data: metricRows }] = await Promise.all([
    db.from("kb_entries").select("*").eq("account_id", account.id).order("created_at", { ascending: false }).limit(60),
    db.from("meetings").select("title, meeting_date, summary, happiness").eq("account_id", account.id)
      .eq("status", "processed").order("meeting_date", { ascending: false }).limit(8),
    db.from("metrics").select("metric, value, captured_on").eq("account_id", account.id)
      .order("captured_on", { ascending: false }).limit(30),
  ]);

  const kb = (kbRows ?? []) as KbEntry[];
  const meetings = (meetingRows ?? []) as Pick<Meeting, "title" | "meeting_date" | "summary" | "happiness">[];
  const metrics = (metricRows ?? []) as { metric: string; value: number; captured_on: string }[];
  const vaultDocs = loadVaultContext(account);

  const latestMetrics = new Map<string, { value: number; captured_on: string }>();
  for (const m of metrics) {
    if (!latestMetrics.has(m.metric)) latestMetrics.set(m.metric, m);
  }

  const parts: string[] = [
    `## Account
Name: ${account.name}${account.company ? ` (${account.company})` : ""}
Kind: ${account.kind} · Status: ${account.status}
${account.website ? `Website: ${account.website}` : ""} ${account.instagram_handle ? `Instagram: @${account.instagram_handle}` : ""} ${account.telegram_channel ? `Telegram: ${account.telegram_channel}` : ""}
${account.notes ? `Notes: ${account.notes}` : ""}`,
  ];

  if (latestMetrics.size) {
    parts.push(
      "## Latest numbers\n" +
        [...latestMetrics.entries()].map(([k, v]) => `- ${k}: ${v.value} (${v.captured_on})`).join("\n")
    );
  }
  if (kb.length) {
    parts.push(
      "## Knowledge base (extracted from calls & research)\n" +
        kb.map((e) => `- [${e.category}] ${e.content}`).join("\n")
    );
  }
  if (meetings.length) {
    parts.push(
      "## Recent meetings\n" +
        meetings
          .map((m) => `- ${m.meeting_date?.slice(0, 10)} "${m.title}" (happiness ${m.happiness}/10): ${m.summary}`)
          .join("\n")
    );
  }
  const vaultBlock = contextToPromptBlock(vaultDocs);
  if (vaultBlock) parts.push(`## Brand & strategy context (from vault)\n${vaultBlock}`);

  return parts.join("\n\n").slice(0, 90000);
}

const ASSET_PROMPTS: Record<AssetType, { instructions: string; format: "html" | "markdown" }> = {
  landing_page: {
    format: "html",
    instructions: `Create a COMPLETE, self-contained landing page (single HTML file, inline CSS, no external assets except Google Fonts) for this account's business. Design it to convert THEIR audience: hero with their core promise, pain-point section, offer/what-you-get, social proof (use real testimonials/facts from the knowledge base only — never invent), and a clear CTA. Match their brand voice and (if colors are known) their palette. Modern, mobile-responsive, distinctive — this must look like a $2,000 page, because it's being given as upfront value.`,
  },
  script: {
    format: "markdown",
    instructions: `Write ONE high-performing short-form talking-head video script (30-60s) for this account, on the topic that best serves their current goal. Use their voice, audience, and pain points from the context. Structure: hook (first 2 lines, scroll-stopping), body (concrete value), CTA. Then add 2 alternative hooks.`,
  },
  offer_doc: {
    format: "markdown",
    instructions: `Write a concise offer/proposal document for this account: their situation (from the knowledge base), the gap/opportunity you see in their numbers and funnel, the proposed engagement (use Adam's brand-marketing service model), expected outcomes, and next step. Direct, confident, numbers-driven — no fluff.`,
  },
  analysis: {
    format: "markdown",
    instructions: `Write a sharp account analysis: what their numbers say (growth, reach, conversion signals), the single biggest leak or missed opportunity in their funnel, what to fix first and why it makes money. Alessandro-style: "if you can tell somebody the landing page is under-converting and you have the data, you make more money fixing that than posting 30 more times."`,
  },
  other: {
    format: "markdown",
    instructions: `Produce the requested deliverable using the account context.`,
  },
};

interface AssetOut {
  title: string;
  content: string;
}

/** Generate a value asset for an account. Returns the created asset id. */
export async function generateAsset(
  account: Account,
  type: AssetType,
  extraInstructions?: string
): Promise<{ id: string; title: string }> {
  const brief = await buildAccountBrief(account);
  const spec = ASSET_PROMPTS[type] ?? ASSET_PROMPTS.other;

  const prompt = `You are creating a high-value deliverable for Adam's brand-marketing business.

${brief}

## Task
${spec.instructions}
${extraInstructions ? `\nADDITIONAL DIRECTION FROM ADAM: ${extraInstructions}` : ""}

Return JSON: {"title": "short deliverable title", "content": "the full ${spec.format === "html" ? "HTML document" : "markdown"} as a string"}${JSON_CONTRACT}`;

  const out = await runClaude({ prompt, noMcp: true, timeoutMs: 420_000 });
  const parsed = extractJson<AssetOut>(out);
  if (!parsed?.content) throw new Error("model returned no content");

  const { data, error } = await db
    .from("deliverables")
    .insert({
      account_id: account.id,
      type,
      title: String(parsed.title ?? `${type} for ${account.name}`).slice(0, 200),
      content: String(parsed.content),
      format: spec.format,
    })
    .select("id, title")
    .single();
  if (error || !data) throw new Error(error?.message ?? "failed to save asset");
  return data as { id: string; title: string };
}

/** Generate / refresh the marketing_overview jsonb on the account. */
export async function generateMarketingOverview(account: Account): Promise<MarketingOverview> {
  const brief = await buildAccountBrief(account);
  const prompt = `${brief}

## Task
Distill a marketing overview of this account for a CRM card. Return JSON:
{"who": "1 sentence — who they are", "what_they_sell": "1 sentence", "goal": "1 sentence — their goal in working with Adam (or what Adam could do for them)", "channels": ["their marketing channels"]}${JSON_CONTRACT}`;

  const out = await runClaude({ prompt, noMcp: true });
  const overview = extractJson<MarketingOverview>(out);
  await db.from("accounts").update({ marketing_overview: overview }).eq("id", account.id);
  return overview;
}

/** Re-rank a prospect's potential using the full relationship context (richer than outreach's cold score). */
export async function rankProspect(account: Account): Promise<{ score: number; tier: string }> {
  const brief = await buildAccountBrief(account);
  const prompt = `${brief}

## Task
Score this ${account.kind}'s revenue potential for Adam's brand-marketing business (0-100) considering: buying power, how warm the relationship is (meetings, happiness), fit with the service, urgency of their pain, and size of the opportunity. Return JSON:
{"score": <0-100 integer>, "tier": "A"|"B"|"C", "breakdown": {"buying_power": <0-10>, "warmth": <0-10>, "fit": <0-10>, "urgency": <0-10>, "opportunity_size": <0-10>, "reason": "1-2 sentences"}}${JSON_CONTRACT}`;

  const out = await runClaude({ prompt, noMcp: true });
  const parsed = extractJson<{ score: number; tier: string; breakdown: Record<string, unknown> }>(out);
  const score = Math.min(100, Math.max(0, Math.round(Number(parsed.score) || 0)));
  const tier = ["A", "B", "C"].includes(parsed.tier) ? parsed.tier : score >= 70 ? "A" : score >= 45 ? "B" : "C";
  await db
    .from("accounts")
    .update({ potential_score: score, potential_tier: tier, potential_breakdown: parsed.breakdown ?? null })
    .eq("id", account.id);
  return { score, tier };
}
