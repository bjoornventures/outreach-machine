import { supabaseAdmin } from "./supabase";

// Marking a pipeline card "scheduled" is a NOTES FLAG, never a stage move. The card stays
// in its Recorded column (stage "editing") and the board shows the blue "Scheduled" badge
// (b-roll cards sort to the bottom). Advancing a card to stage "scheduled" instead makes it
// VANISH — no board column renders that stage. See app/(dash)/pipeline/page.tsx.

type CardRow = { id: string; notes: string | null };

function parseNotes(notes: string | null): Record<string, unknown> {
  try { return JSON.parse(notes ?? "{}"); } catch { return {}; }
}

// Flag card(s) as scheduled in place — keeps the stage, so the card stays visible in Recorded.
export async function markCardsScheduled(where: { id?: string; scriptId?: string }): Promise<void> {
  let sel = supabaseAdmin.from("pipeline_cards").select("id, notes");
  sel = where.id ? sel.eq("id", where.id) : sel.eq("script_id", where.scriptId as string);
  const { data } = await sel;
  for (const card of (data ?? []) as CardRow[]) {
    const meta = parseNotes(card.notes);
    if (meta.scheduled === true) continue;
    meta.scheduled = true;
    await supabaseAdmin.from("pipeline_cards").update({ notes: JSON.stringify(meta) }).eq("id", card.id);
  }
}

// Undo a schedule. A throwaway auto-created card (notes.source === "scheduled", made FROM the
// post when it had no pipeline card) is removed. A REAL Recorded card just loses its Scheduled
// badge and stays put — deleting it would destroy the user's card.
export async function unscheduleCard(cardId: string): Promise<void> {
  const { data } = await supabaseAdmin
    .from("pipeline_cards").select("id, notes").eq("id", cardId).maybeSingle();
  if (!data) return;
  const card = data as CardRow;
  const meta = parseNotes(card.notes);
  if (meta.source === "scheduled") {
    await supabaseAdmin.from("pipeline_cards").delete().eq("id", card.id);
  } else {
    delete meta.scheduled;
    await supabaseAdmin.from("pipeline_cards").update({ notes: JSON.stringify(meta) }).eq("id", card.id);
  }
}
