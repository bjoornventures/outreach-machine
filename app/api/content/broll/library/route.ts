import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { loadIndex } from "@/lib/content/broll";

export const runtime = "nodejs";

// Text search over approved library punches, for manually swapping a cue's clip. An optional
// `folder` narrows to one category so Adam can browse by folder instead of searching blind.
export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") || "").trim().toLowerCase();
  const folder = (searchParams.get("folder") || "").trim();
  const limit = Math.min(60, parseInt(searchParams.get("limit") || "40", 10) || 40);

  const approved = loadIndex().filter(p => p.status === "approved" && (!folder || (p.folder ?? "") === folder));
  const terms = q.split(/\s+/).filter(Boolean);

  const scored = approved.map(p => {
    const hay = [p.id, (p.tags ?? []).join(" "), p.description ?? "", p.folder ?? ""].join(" ").toLowerCase();
    const score = terms.length === 0 ? 0 : terms.reduce((s, t) => s + (hay.includes(t) ? 1 : 0), 0);
    return { p, score };
  });

  const results = (terms.length ? scored.filter(s => s.score > 0).sort((a, b) => b.score - a.score) : scored)
    .slice(0, limit)
    .map(({ p }) => ({ id: p.id, tags: p.tags ?? [], description: p.description ?? "", folder: p.folder ?? "", duration: p.duration ?? 0 }));

  return NextResponse.json({ results, total: approved.length });
}
