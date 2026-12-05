import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import { runAgent, clientContextManifest } from "@/lib/content/agent/runner";
import { parseScriptOutput, parseBrollOutput } from "@/lib/content/script-clean";
import { startRun, finishRun } from "@/lib/content/agent/runs";
import { loadRankedSavedHooks } from "@/lib/content/hooks-llm";
import { getWinningPatterns, getOwnTopHooks } from "@/lib/content/own-analysis";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

/**
 * Merge this job's keys into the card's CURRENT notes. Generation runs for minutes —
 * merging into a fresh read (instead of the `meta` snapshot taken at job start) preserves
 * any edits Adam made on the card while it was generating. `remove` keys are deleted from
 * the result. Falls back to the caller's snapshot if the fresh read fails.
 */
async function mergeCardNotes(
  cardId: string, fallback: Record<string, unknown>,
  patch: Record<string, unknown>, remove: string[],
): Promise<string> {
  let current = fallback;
  try {
    const { data } = await supabaseAdmin.from("pipeline_cards").select("notes").eq("id", cardId).single();
    const parsed = JSON.parse((data as { notes: string | null } | null)?.notes ?? "");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) current = parsed as Record<string, unknown>;
  } catch {}
  const merged: Record<string, unknown> = { ...current, ...patch };
  for (const k of remove) delete merged[k];
  return JSON.stringify(merged);
}

/**
 * Generates a script for a pipeline card ENTIRELY server-side, then moves the
 * card to "review" with the script saved. Because the DB write happens here —
 * not in the browser — it completes even if the user switches tabs/windows or
 * closes the page. The client just marks the card generating and refreshes.
 */
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { cardId, clientName, notes: notesOverride } = await req.json() as { cardId: string; clientName: string; notes?: string };

  // Load the card
  const { data: card } = await supabaseAdmin.from("pipeline_cards").select("*").eq("id", cardId).single();
  if (!card) return NextResponse.json({ error: "card not found" }, { status: 404 });

  // Prefer the notes the caller sent (the modal's current form values). This makes Generate a
  // single atomic call — it no longer depends on a separate "save notes" request landing first,
  // so a slow/hung save can never block generation. Fall back to the stored notes.
  let meta: Record<string, unknown> = {};
  try { meta = JSON.parse(notesOverride ?? (card as { notes: string | null }).notes ?? "{}"); } catch {
    // A malformed override must not fall through to meta={} — the mark write below would
    // then erase the card's type/script/shots. Refuse instead.
    if (notesOverride) return NextResponse.json({ error: "invalid notes payload" }, { status: 400 });
  }

  const accountId = (card as { account_id: string }).account_id;
  const cardTitle = (card as { title: string }).title;

  // Mark generating (persists across browser navigation). generatingAt lets the UI
  // treat a flag orphaned by a dev-server restart as stale instead of locking the
  // card in "Generating…" forever. MERGED over the row's current notes (like every
  // other write here) so keys the snapshot doesn't carry are never clobbered.
  const markedNotes = await mergeCardNotes(cardId, meta, { ...meta, generating: true, generatingAt: new Date().toISOString() }, []);
  const { error: markErr } = await supabaseAdmin.from("pipeline_cards")
    .update({ notes: markedNotes })
    .eq("id", cardId);
  if (markErr) return NextResponse.json({ error: `couldn't start generation: ${markErr.message}` }, { status: 500 });

  // ── B-ROLL branch ──────────────────────────────────────────────────────────
  // A b-roll video has no spoken script — the engine generates only the value caption.
  // The on-screen text is NOT auto-extracted: reference reels are almost always
  // login-walled Instagram/TikTok URLs that yt-dlp can't download, so vision returned
  // nothing anyway. Adam writes the on-screen text himself in Review. We still store
  // notes.brollOutput ({blocks:[], caption}); the card moves to review.
  if (meta.type === "b-roll") {
    const brollRunId = await startRun("broll", accountId, { title: cardTitle });
    try {
      const source = (meta.sourceUrl as string) || (meta.source as string) || (meta.inspirationLink as string) || cardTitle;

      // On-screen text is authored by hand — PRESERVE whatever Adam has already written so a
      // Regenerate (which only rewrites the caption) never wipes his on-screen text blocks.
      // Empty on first generation (an Ideas card has no brollOutput yet).
      const blocks = (meta.brollOutput as { blocks?: { index: number; text: string }[] } | undefined)?.blocks ?? [];

      const wp = await getWinningPatterns(accountId);

      let fullOutput = "";
      for await (const chunk of runAgent({
        skill: "broll",
        clientName,
        source,
        videoTitle: cardTitle,                         // the caption is grounded in the card title…
        brollNotes: meta.brollNotes as string | undefined, // …and the notes Adam wrote in Ideas
        cta: (meta.cta as string) ?? "Follow for more",
        winningPatterns: wp?.patterns,
        conceptBrief: meta.conceptBrief as string | undefined,
        onScreenText: [], // empty (not undefined) so runAgent skips the reel download + vision pass
      })) {
        if (chunk.type === "output") fullOutput += chunk.text;
        if (chunk.type === "error") throw new Error(chunk.text);
      }

      const caption = parseBrollOutput(fullOutput).caption;
      if (!blocks.length && !caption) throw new Error("empty b-roll output");

      // Merge into the card's CURRENT notes (not the job-start snapshot) so edits made
      // while the multi-minute generation ran aren't clobbered.
      const finalNotes = await mergeCardNotes(cardId, meta,
        { brollOutput: { blocks, caption } }, ["generating", "generatingAt", "generateError"]);

      // First generation lands the card at the bottom of Review. A Regenerate from a later
      // stage (Record / B-roll) leaves the card exactly where it is — only the caption changes.
      const currentStage = (card as { stage: string }).stage;
      const isFirstGen = currentStage === "ideas";
      const update: Record<string, unknown> = { notes: finalNotes };
      if (isFirstGen) {
        const { data: reviewCards } = await supabaseAdmin
          .from("pipeline_cards").select("position").eq("account_id", accountId).eq("stage", "review");
        const maxPos = Math.max(-1, ...(reviewCards ?? []).map(c => (c as { position: number }).position));
        update.stage = "review";
        update.position = maxPos + 1;
      }

      const { error: saveErr } = await supabaseAdmin.from("pipeline_cards").update(update).eq("id", cardId);
      // A failed save (e.g. stage CHECK constraint on an unmigrated DB) must be an
      // ERROR run — the generated output only exists in notes, so a silent "done"
      // here means the work evaporated while the feed said it succeeded.
      if (saveErr) throw new Error(`generated, but saving the card failed: ${saveErr.message} (run supabase/migration_repo_truth.sql?)`);

      await finishRun(brollRunId, "done", caption.slice(0, 500));
      return NextResponse.json({ ok: true, stage: isFirstGen ? "review" : currentStage, type: "b-roll" });
    } catch (e) {
      const errNotes = await mergeCardNotes(cardId, meta, { generateError: String(e) }, ["generating", "generatingAt"]);
      const { error: clearErr } = await supabaseAdmin.from("pipeline_cards").update({ notes: errNotes }).eq("id", cardId);
      if (clearErr) console.error("failed to clear generating flag for card", cardId, clearErr.message);
      await finishRun(brollRunId, "error", undefined, String(e));
      return NextResponse.json({ error: String(e) }, { status: 500 });
    }
  }

  // Record a run so it shows in the Activity feed + Overview Scriptwriter card
  const runId = await startRun("script", (card as { account_id: string }).account_id, {
    format: (meta.format as string) ?? "short-form", title: (card as { title: string }).title,
  });

  const format = (meta.format as string) ?? "short-form";
  const isShortForm = format === "short-form";
  const scriptSource = (meta.source as string) || (card as { title: string }).title;
  // Mode is decided from the ORIGINAL source (a URL = a reel to rewrite; text/topic = originate),
  // BEFORE runAgent transcribes a URL into plain text.
  const scriptMode: "rewrite" | "originate" = /^https?:\/\//i.test(scriptSource.trim()) ? "rewrite" : "originate";

  try {
    // The ranked hook library + own-reel winning patterns feed ONLY the non-short-form builder
    // now. Short-form deliberately dropped them — they reinforced content that isn't performing.
    // INSIDE the try: a failure here must hit the catch below and clear notes.generating,
    // otherwise the card locks in "Generating…" with no error path at all.
    const provenHooks = isShortForm ? [] : await loadRankedSavedHooks(accountId, clientName, scriptSource);
    const wp = isShortForm ? null : await getWinningPatterns(accountId);

    let fullOutput = "";
    for await (const chunk of runAgent({
      skill: "script",
      clientName,
      format,
      source: scriptSource,
      scriptMode,
      length: (meta.length as "30s"|"60s"|"90s") ?? "60s",
      cta: (meta.cta as string) ?? "Follow for more",
      provenHooks: provenHooks.length ? provenHooks : (meta.provenHooks as string[] | undefined),
      winningPatterns: wp?.patterns ? { ...wp.patterns, exampleHooks: await getOwnTopHooks(accountId, 2) } : undefined,
      sourceAnalysis: meta.sourceAnalysis as string | undefined,
      sourceTranscript: meta.sourceTranscript as string | undefined,
      conceptBrief: meta.conceptBrief as string | undefined,
      // Format-specific inputs (data-post / news-post / quote-post) — ported from the Scriptwriter.
      stat: meta.stat as string | undefined,
      angle: meta.angle as string | undefined,
      attribution: meta.attribution as string | undefined,
    })) {
      if (chunk.type === "output") fullOutput += chunk.text;
      if (chunk.type === "error") throw new Error(chunk.text);
    }

    const { script: cleanedScript, drewFrom } = parseScriptOutput(fullOutput);
    if (!cleanedScript) throw new Error("empty script output");

    // Position at the end of review
    const { data: reviewCards } = await supabaseAdmin
      .from("pipeline_cards").select("position").eq("account_id", (card as { account_id: string }).account_id).eq("stage", "review");
    const maxPos = Math.max(-1, ...(reviewCards ?? []).map(c => (c as { position: number }).position));

    // Merge into the card's CURRENT notes (not the job-start snapshot) so edits made
    // while the multi-minute generation ran aren't clobbered. Short-form also stores the
    // context manifest (which brand docs existed) + the skill's "drew from" report for Review.
    const extra: Record<string, unknown> = { generatedScript: cleanedScript };
    if (isShortForm) {
      extra.contextManifest = clientContextManifest(clientName);
      extra.contextReport = drewFrom;
    }
    const finalNotes = await mergeCardNotes(cardId, meta, extra, ["generating", "generatingAt", "generateError"]);

    const { error: saveErr } = await supabaseAdmin.from("pipeline_cards").update({
      stage: "review",
      notes: finalNotes,
      position: maxPos + 1,
    }).eq("id", cardId);
    // See b-roll branch: a failed save must surface as an error run, never a silent
    // "done" — the script lives only in notes and would otherwise be lost invisibly.
    if (saveErr) throw new Error(`script generated, but saving the card failed: ${saveErr.message} (run supabase/migration_repo_truth.sql?)`);

    await finishRun(runId, "done", cleanedScript.slice(0, 500));
    return NextResponse.json({ ok: true, stage: "review" });
  } catch (e) {
    // Always clear the generating flag so the card never gets stuck
    const errNotes = await mergeCardNotes(cardId, meta, { generateError: String(e) }, ["generating", "generatingAt"]);
    const { error: clearErr } = await supabaseAdmin.from("pipeline_cards")
      .update({ notes: errNotes })
      .eq("id", cardId);
    if (clearErr) console.error("failed to clear generating flag for card", cardId, clearErr.message);
    await finishRun(runId, "error", undefined, String(e));
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
