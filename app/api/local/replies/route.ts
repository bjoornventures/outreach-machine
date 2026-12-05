import { NextResponse } from "next/server";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { readInboxes } from "@/lib/who-replied";

// POST images → who answered and who accepted, read from Adam's inbox screenshots (lib/who-replied.ts). Nothing is saved here: he looks, then the
// page saves through /api/send. Worker only (proxy.ts). The hub page, hosted or on the Mac, calls http://127.0.0.1:3007 straight from the browser
// (Vercel has no Claude to read images with), so the session cookie does not come along: the door is the same narrow one as ../chrome.

export const runtime = "nodejs";
export const maxDuration = 300;

const ORIGINS = new Set(["https://hub.yourbrand.example", "http://localhost:3007", "http://127.0.0.1:3007"]);

function headers(req: Request): Record<string, string> {
  const o = req.headers.get("origin");
  return o && ORIGINS.has(o) ? {
    "Access-Control-Allow-Origin": o, "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Private-Network": "true", Vary: "Origin",
  } : {};
}

export function OPTIONS(req: Request) {
  return new NextResponse(null, { status: 204, headers: headers(req) });
}

export async function POST(req: Request) {
  const h = headers(req);
  const o = req.headers.get("origin");
  if (o && !ORIGINS.has(o)) return NextResponse.json({ error: "origin" }, { status: 403 });
  const form = await req.formData().catch(() => null);
  const files = (form?.getAll("images") ?? []).filter((f): f is File => f instanceof File && f.type.startsWith("image/"));
  if (!files.length) return NextResponse.json({ error: "Paste at least one screenshot." }, { status: 400, headers: h });
  if (files.length > 12) return NextResponse.json({ error: "12 screenshots at a time, please." }, { status: 400, headers: h });
  // turbopackIgnore: a temp dir is not a project path (the same note as /api/linkedin/screenshots)
  const dir = await mkdtemp(path.join(/*turbopackIgnore: true*/ tmpdir(), "inbox-"));
  try {
    const paths: string[] = [];
    for (const [i, f] of files.entries()) {
      const ext = (f.type.split("/")[1] ?? "png").replace(/[^a-z0-9]/gi, "") || "png";
      const p = path.join(dir, `${String(i).padStart(2, "0")}.${ext}`);
      await writeFile(p, Buffer.from(await f.arrayBuffer()));
      paths.push(p);
    }
    return NextResponse.json(await readInboxes(paths), { headers: h });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not read the screenshots." }, { status: 500, headers: h });
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
