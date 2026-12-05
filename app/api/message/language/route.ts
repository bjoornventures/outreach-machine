import { route, ok, fail } from "@/lib/api";
import { getLead, getAssets, updateLead, updateAssetContent } from "@/lib/leads";
import { buildMessage, type MessageLanguage } from "@/lib/message-template";

export const runtime = "nodejs";

// POST /api/message/language { leadId, language: "sv"|"en" }
// Manually switches a lead's DM language. If the DM is still the untouched template, it's rebuilt in
// the new language. If Adam has HAND-EDITED it, the edit is preserved (only the language flag flips) —
// previously the switch always rebuilt from template and silently destroyed the edited message.
// The banner is NOT touched — its language is fixed at generation time by the language the prospect posts in.
export const POST = route(async (req) => {
  const body = (await req.json().catch(() => ({}))) as { leadId?: string; language?: string };
  const language = (body.language === "sv" ? "sv" : body.language === "en" ? "en" : null) as MessageLanguage | null;
  if (!body.leadId || !language) return fail("leadId and language ('sv'|'en') required", 400);

  const lead = await getLead(body.leadId);
  if (!lead) return fail("lead not found", 404);

  const assets = await getAssets(lead.id);
  const current = assets.find((a) => a.type === "message")?.content ?? null;
  const currentLang: MessageLanguage = lead.language === "sv" ? "sv" : "en";
  const edited = current != null && current.trim() !== buildMessage(lead.full_name, currentLang).trim();

  if (edited) {
    // Preserve the hand-written DM; just record the language switch.
    await updateLead(lead.id, { language, language_locked: true });
    return ok({ language, message: current, preservedEdit: true });
  }

  const message = buildMessage(lead.full_name, language);
  await updateAssetContent(lead.id, "message", message);
  // language_locked: this is a deliberate human choice — the auto-recompute that runs on every
  // enrichment refresh must never quietly undo it.
  await updateLead(lead.id, { language, language_locked: true });
  return ok({ language, message });
});
