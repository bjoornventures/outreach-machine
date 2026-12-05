import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { resolveProjectDir, workManifestPath, punchesById, FPS, type ManifestEntry, type BrollCue } from "@/lib/content/broll";
import fs from "fs";

export const runtime = "nodejs";

// Full review payload for one project: each composition's words + its b-roll cues,
// enriched with the trigger word, tags, and alternate-clip metadata for the swap UI.
export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const name = searchParams.get("project") || "";
  const dir = resolveProjectDir(name);
  if (!dir) return NextResponse.json({ error: "project not found" }, { status: 404 });

  const mp = workManifestPath(dir);
  if (!fs.existsSync(mp)) return NextResponse.json({ error: "no work manifest" }, { status: 404 });
  let manifest: ManifestEntry[];
  try { manifest = JSON.parse(fs.readFileSync(mp, "utf8")); } catch { return NextResponse.json({ error: "bad manifest" }, { status: 500 }); }

  const byId = punchesById();
  const punchMeta = (id: string) => {
    const p = byId[id];
    return p ? { id, tags: p.tags ?? [], description: p.description ?? "", folder: p.folder ?? "", duration: p.duration ?? 0 } : { id, tags: [], description: "", folder: "", duration: 0 };
  };

  const compositions = manifest.map(entry => {
    const words = (entry.words ?? []).map(w => ({ word: w.word, frame: w.frame, endFrame: w.endFrame }));
    const lastWord = entry.words?.[entry.words.length - 1];
    const compEndFrame = lastWord ? (lastWord.endFrame || Math.round(lastWord.end * FPS)) : 0;
    const cues = (entry.brollCues ?? []).filter((c: BrollCue) => !c.removed).map((c: BrollCue) => {
      const ti = c._debug?.trigger_word_index ?? null;
      return {
        id: c.id,
        punchId: c.punchId,
        startFrame: c.startFrame,
        endFrame: c.endFrame,
        sourceStartSec: c.sourceStartSec ?? 0,
        sourceEndSec: c.sourceEndSec ?? ((c.endFrame - c.startFrame) / FPS),
        punchDur: c._debug?.punch_dur ?? byId[c.punchId]?.duration ?? ((c.endFrame - c.startFrame) / FPS),
        pinned: !!c.pinned,
        rotation: c.rotation ?? 0,
        holdSec: +(((c.endFrame - c.startFrame) / FPS).toFixed(2)),
        rationale: c.rationale ?? "",
        triggerWordIndex: ti,
        triggerWord: c._debug?.trigger_word ?? (ti != null ? entry.words?.[ti]?.word : "") ?? "",
        tags: c._debug?.punch_tags ?? byId[c.punchId]?.tags ?? [],
        description: c._debug?.punch_description ?? byId[c.punchId]?.description ?? "",
        alternates: (c.alternates ?? []).map(punchMeta),
      };
    });
    return { id: entry.id, sourceFile: entry.sourceFile ?? "", compEndFrame, words, cues };
  });

  return NextResponse.json({ project: name, fps: FPS, compositions });
}
