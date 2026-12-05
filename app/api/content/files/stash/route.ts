import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import fs from "fs";
import os from "os";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

// Streams a raw uploaded file (sent as the request body, name in x-filename) to a local
// working file and returns its path — so the snippet-extractor can read it on disk.
// Streamed, not buffered, so multi-GB long-form videos don't blow up memory.
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const name = req.headers.get("x-filename") || `upload-${Date.now()}`;
  const safe = path.basename(name).replace(/[^\w.\-]+/g, "_");
  const dir = path.join(os.tmpdir(), "bv-stash");
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, `${Date.now()}-${safe}`);
  try {
    if (!req.body) return NextResponse.json({ error: "no body" }, { status: 400 });
    await pipeline(Readable.fromWeb(req.body as Parameters<typeof Readable.fromWeb>[0]), fs.createWriteStream(dest));
    return NextResponse.json({ path: dest });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
