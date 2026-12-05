import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import {
  resolveProjectDir, workManifestPath, BROLL_INDEX, BROLL_LIBRARY,
  SCAFFOLD, RERESOLVE, ENV_FILE, FULL_PATH, type ManifestEntry,
} from "@/lib/content/broll";
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import { HOME } from "@/lib/runtime";

export const runtime = "nodejs";
export const maxDuration = 300;

interface PinTrim { startFrame: number; endFrame: number; sourceStartSec: number; sourceEndSec: number }
interface SaveCue { punch_id: string; start_word_index: number; alternates?: string[]; rationale?: string; pin?: PinTrim }
interface SaveBody {
  project: string;
  timing?: { leadIn?: number; chainGap?: number; minHold?: number };
  compositions: Record<string, SaveCue[]>;
}

function run(cmd: string, args: string[]): Promise<{ code: number; out: string }> {
  return new Promise(resolve => {
    const child = spawn(cmd, args, { cwd: `${HOME}/Documents/Claude`, env: { ...process.env, ENV_FILE, PATH: FULL_PATH } });
    let out = "";
    child.stdout.on("data", d => (out += d.toString()));
    child.stderr.on("data", d => (out += d.toString()));
    child.on("close", code => resolve({ code: code ?? 0, out }));
    child.on("error", e => resolve({ code: 1, out: String(e) }));
  });
}

// Source video(s) the scaffolder re-copies idempotently on re-scaffold. MODE-AGNOSTIC:
// resolve each manifest entry's `sourceFile` to its file under edit/public/. This covers
// snippet mode (sourceFile = "source.mp4") AND clips mode (sourceFile = "<stem>/video.mp4") —
// the old "walk for video.mp4" only matched clips mode, so snippet/repurpose projects re-scaffolded
// with zero sources and scaffold.py errored ("no source file found"). Legacy walk kept as a
// fallback for any project whose manifest doesn't carry sourceFile.
function findSources(editPublic: string, manifestPath: string): string[] {
  const out = new Set<string>();
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as ManifestEntry[];
    for (const e of manifest) {
      if (typeof e.sourceFile === "string" && e.sourceFile) {
        const fp = path.join(editPublic, e.sourceFile);
        if (fs.existsSync(fp)) out.add(fp);
      }
    }
  } catch {}
  if (out.size === 0) {
    const walk = (d: string) => {
      let ents: fs.Dirent[];
      try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        const fp = path.join(d, e.name);
        if (e.isDirectory()) walk(fp);
        else if (e.name === "video.mp4") out.add(fp);
      }
    };
    walk(editPublic);
  }
  return [...out];
}

export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let body: SaveBody;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "bad json" }, { status: 400 }); }

  const dir = resolveProjectDir(body.project || "");
  if (!dir) return NextResponse.json({ error: "project not found" }, { status: 404 });
  const mp = workManifestPath(dir);
  if (!fs.existsSync(mp)) return NextResponse.json({ error: "no work manifest" }, { status: 404 });

  // 1. Persist the edited cue set (removals already excluded by the client).
  const editsPath = path.join(dir, "work", "_broll_edits.json");
  fs.writeFileSync(editsPath, JSON.stringify(body.compositions ?? {}, null, 2));

  // 2. Recompute frames + chaining (no LLM) and merge into work/manifest.json.
  const t = body.timing ?? {};
  const rr = await run("python3", [
    RERESOLVE, "--manifest", mp, "--broll-index", BROLL_INDEX, "--edits", editsPath,
    "--lead-in", String(t.leadIn ?? 0.4), "--chain-gap", String(t.chainGap ?? 1.5), "--min-hold", String(t.minHold ?? 2.0),
  ]);
  if (rr.code !== 0) return NextResponse.json({ error: "reresolve failed", detail: rr.out.split("\n").slice(-6).join("\n") }, { status: 500 });

  // 3. Recover client + delivery dir from the edit/out symlink, then re-scaffold so
  //    Studio hot-reloads with the revised cutaways (copies punches, bakes proxies).
  const editDir = path.join(dir, "edit");
  let client = "Adam Bjöörn", deliveryDir = "";
  try {
    deliveryDir = fs.readlinkSync(path.join(editDir, "out"));
    const m = /\/Clients\/([^/]+)\/out\//.exec(deliveryDir);
    if (m) client = m[1];
  } catch {}

  const sources = findSources(path.join(editDir, "public"), mp);
  const args = [SCAFFOLD, "--manifest", mp, "--out", editDir, "--client", client, "--broll-library", BROLL_LIBRARY, "--skip-install"];
  if (deliveryDir) args.push("--delivery-dir", deliveryDir);
  for (const s of sources) args.push("--source", s);
  const sc = await run("python3", args);
  if (sc.code !== 0) return NextResponse.json({ error: "scaffold failed", detail: sc.out.split("\n").slice(-8).join("\n") }, { status: 500 });

  let cueCount = 0;
  try {
    const manifest = JSON.parse(fs.readFileSync(mp, "utf8")) as ManifestEntry[];
    cueCount = manifest.reduce((s, e) => s + (e.brollCues?.length ?? 0), 0);
  } catch {}
  return NextResponse.json({ ok: true, cueCount, client });
}
