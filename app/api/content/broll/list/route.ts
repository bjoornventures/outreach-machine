import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { PROJECTS_DIR, workManifestPath, type ManifestEntry } from "@/lib/content/broll";
import fs from "fs";
import path from "path";

export const runtime = "nodejs";

// Projects that still have their work/ manifest (i.e. are reviewable) and carry b-roll cues.
// Optionally filter to a client by slug (project names are clips-<slug>-<date>).
export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const clientSlug = (searchParams.get("client_slug") || "").toLowerCase();

  const all: { name: string; cueCount: number; compCount: number; mtime: string }[] = [];
  let entries: string[] = [];
  try { entries = fs.readdirSync(PROJECTS_DIR); } catch { return NextResponse.json({ projects: [] }); }

  for (const name of entries) {
    if (name.startsWith(".")) continue;
    const dir = path.join(PROJECTS_DIR, name);
    let stat: fs.Stats;
    try { stat = fs.statSync(dir); } catch { continue; }
    if (!stat.isDirectory()) continue;

    const mp = workManifestPath(dir);
    if (!fs.existsSync(mp)) continue;
    let manifest: ManifestEntry[];
    try { manifest = JSON.parse(fs.readFileSync(mp, "utf8")); } catch { continue; }
    if (!Array.isArray(manifest)) continue;

    const cueCount = manifest.reduce((s, e) => s + (e.brollCues?.filter(c => !c.removed).length ?? 0), 0);
    if (cueCount === 0) continue;
    all.push({ name, cueCount, compCount: manifest.length, mtime: stat.mtime.toISOString() });
  }

  // Loose client match: project folders slugify the name differently from the client
  // record (e.g. "adam-bjorn" vs "adam-bjoorn"), so match on any name token and fall
  // back to all projects rather than ever hiding everything on a slug drift.
  let out = all;
  if (clientSlug) {
    const tokens = clientSlug.split("-").filter(t => t.length >= 3);
    const matched = all.filter(p => tokens.some(t => p.name.toLowerCase().includes(t)));
    if (matched.length) out = matched;
  }

  out.sort((a, b) => b.mtime.localeCompare(a.mtime));
  return NextResponse.json({ projects: out });
}
