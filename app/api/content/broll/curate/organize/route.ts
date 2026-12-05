import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { BROLL_LIBRARY, NEW_RAW_DIR, loadIndexEntries, saveIndexEntries } from "@/lib/content/broll";
import fs from "fs";
import path from "path";

export const runtime = "nodejs";

// File a clip into a category folder: move its source out of _new-raw into
// <folder>/, and repoint every punch from that source (so re-cut still works).
// Creates the folder if new. Keeps _new-raw clean once a clip is done.
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({})) as { id?: string; folder?: string };
  const id = body.id;
  const folder = (body.folder ?? "").replace(/[/\\]/g, "").trim();
  if (!id || !folder || folder.startsWith(".")) return NextResponse.json({ error: "id + valid folder required" }, { status: 400 });

  const entries = loadIndexEntries();
  const e = entries.find(x => x.id === id);
  if (!e?.source_path) return NextResponse.json({ error: "not found" }, { status: 404 });

  const oldRel = e.source_path;
  const oldAbs = path.join(BROLL_LIBRARY, oldRel);
  const folderAbs = path.join(BROLL_LIBRARY, folder);

  // Already in this folder → no-op.
  if (path.dirname(oldAbs) === folderAbs) return NextResponse.json({ ok: true, folder, sourcePath: oldRel });

  let newRel = oldRel;
  const sourceExists = fs.existsSync(oldAbs);
  if (sourceExists) {
    fs.mkdirSync(folderAbs, { recursive: true });
    // Collision-safe filename.
    const base = path.basename(oldRel);
    const ext = path.extname(base);
    let name = base;
    for (let i = 2; fs.existsSync(path.join(folderAbs, name)); i++) name = `${base.slice(0, -ext.length || undefined)}-${i}${ext}`;
    const target = path.join(folderAbs, name);
    try { fs.renameSync(oldAbs, target); } catch (err) { return NextResponse.json({ error: `move failed: ${String(err)}` }, { status: 500 }); }
    newRel = `${folder}/${name}`;
  }
  // Repoint every punch from this source. When the source file is gone (old
  // punch — only the cut survives), just set the category as metadata; the punch
  // itself still plays and matches, it just can't be re-cut.
  for (const x of entries) if (x.source_path === oldRel) { x.folder = folder; if (sourceExists) x.source_path = newRel; }
  if (!saveIndexEntries(entries)) return NextResponse.json({ error: "index write failed" }, { status: 500 });

  // Drop the old _new-raw path from the processed marker (it's no longer there).
  try {
    const mk = path.join(NEW_RAW_DIR, ".processed.json");
    const arr = (JSON.parse(fs.readFileSync(mk, "utf8")) as string[]).filter(p => p !== oldRel);
    fs.writeFileSync(mk, JSON.stringify(arr, null, 2));
  } catch {}

  return NextResponse.json({ ok: true, folder, sourcePath: newRel });
}
